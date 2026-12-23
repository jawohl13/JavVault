import type { DB } from '../db/db.js';
import {
  type FramesQuery,
  type FramesTarget,
  filesNeedingFrames,
  hasFrames,
  markFramesFailed,
  saveFrames,
} from '../db/frames-repo.js';
import { type Grabber, generateFrames } from '../frames/generator.js';
import type { AppStorage } from '../fs/app-storage.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { grabFrame } from '../media/ffmpeg-frame.js';

export type FramesEvent =
  | {
      type: 'done';
      index: number;
      total: number;
      file: FramesTarget;
      ms: number;
      layout: string;
      usedCuda: boolean;
    }
  | { type: 'failed'; index: number; total: number; file: FramesTarget; error: string };

export interface FramesRunOptions extends FramesQuery {
  count?: number;
  cuda?: boolean;
  grab?: Grabber;
  /** Used to tell a broken video from a drive that went away. */
  src?: Pick<ReadonlySource, 'stat' | 'roots'>;
  shouldStop?: () => boolean;
  onEvent?: (e: FramesEvent) => void;
  /** Next title key that should jump the queue (e.g. the title the user just opened). */
  takePriority?: () => string | undefined;
}

export interface FramesRunResult {
  done: number;
  failed: number;
  total: number;
  /** Why the run stopped early; the remaining parts stay pending. */
  aborted?: string;
}

/** Null = the video itself is the problem. */
async function outage(
  err: unknown,
  file: FramesTarget,
  src: FramesRunOptions['src'],
): Promise<{ reason: string; all: boolean } | null> {
  if ((err as NodeJS.ErrnoException | undefined)?.syscall?.startsWith('spawn')) {
    return { reason: 'ffmpeg could not be started. Is it installed?', all: true };
  }
  // Only saving the pictures gives an error with a code: ffmpeg just says what it says.
  const { code } = (err ?? {}) as NodeJS.ErrnoException;
  if (code === 'ENOSPC') {
    return { reason: 'the drive with JavVault’s own data is full', all: true };
  }
  if (code) return { reason: `the pictures couldn’t be saved (${code})`, all: false };
  if (!src) return null;
  const reachable = (p: string) =>
    src.stat(p).then(
      () => true,
      () => false,
    );
  if (await reachable(file.path)) return null;
  for (const root of src.roots) {
    if (!(await reachable(root))) return { reason: `${root} is not available`, all: true };
  }
  return { reason: 'the file is not there any more', all: false };
}

/** Generates preview frames for every part that needs them. Resumable; stops between parts. */
export async function generateMissingFrames(
  db: DB,
  storage: AppStorage,
  opts: FramesRunOptions = {},
): Promise<FramesRunResult> {
  const targets = filesNeedingFrames(db, opts);
  let done = 0;
  let failed = 0;
  let aborted: string | undefined;
  let unsaved = 0;
  const stopped = () => aborted !== undefined || !!opts.shouldStop?.();
  const makeOne = async (file: FramesTarget, index: number): Promise<void> => {
    const t0 = Date.now();
    try {
      const r = await generateFrames(storage, file, opts.grab ?? grabFrame, {
        count: opts.count ?? 12,
        cuda: opts.cuda ?? true,
      });
      saveFrames(db, file, r);
      done++;
      unsaved = 0;
      opts.onEvent?.({
        type: 'done',
        index,
        total: targets.length,
        file,
        ms: Date.now() - t0,
        layout: r.layout,
        usedCuda: r.usedCuda,
      });
    } catch (err) {
      // Ctrl+C also kills the ffmpeg child: not a real failure, leave the part pending.
      if (opts.shouldStop?.()) return;
      const out = await outage(err, file, opts.src);
      // A virus scanner can be in the way once; three times is the folder itself.
      unsaved = out && (err as NodeJS.ErrnoException).code ? unsaved + 1 : 0;
      if (out && (out.all || unsaved >= 3)) {
        aborted = out.reason;
        return;
      }
      failed++;
      const error = out?.reason ?? String(err instanceof Error ? err.message : err);
      try {
        if (!out) markFramesFailed(db, file, error);
      } catch {
        // DB busy/closed: the part simply stays pending
      }
      opts.onEvent?.({ type: 'failed', index, total: targets.length, file, error });
    }
  };
  const drainPriority = async () => {
    for (let key = opts.takePriority?.(); key; key = opts.takePriority?.()) {
      for (const f of filesNeedingFrames(db, { only: [key], pendingOnly: true })) {
        if (stopped()) return;
        await makeOne(f, done + failed);
      }
    }
  };
  for (const [index, file] of targets.entries()) {
    await drainPriority();
    if (stopped()) break;
    if (!opts.only?.length && hasFrames(db, file.path)) continue; // made on demand meanwhile
    await makeOne(file, index);
  }
  if (!stopped()) await drainPriority();
  return { done, failed, total: targets.length, ...(aborted === undefined ? {} : { aborted }) };
}

/** Makes previews for titles the user just opened, while another step is still running. */
export async function makePriorityFrames(
  db: DB,
  storage: AppStorage,
  opts: FramesRunOptions,
): Promise<void> {
  for (let key = opts.takePriority?.(); key; key = opts.takePriority?.()) {
    const { takePriority: _, ...rest } = opts;
    await generateMissingFrames(db, storage, { ...rest, only: [key], pendingOnly: true });
  }
}
