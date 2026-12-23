import { type DB, filesNeedingProbe, probeFailed, saveProbe } from '../db/db.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { ffprobe, type ProbeInfo } from '../media/ffprobe.js';

export interface ProbeRunResult {
  done: number;
  failed: { path: string; error: string }[];
}

/** ffprobes every new/changed file (cached by size+mtime) with a few parallel workers. */
export async function probeNewFiles(
  db: DB,
  opts: {
    workers?: number;
    probe?: (path: string) => Promise<ProbeInfo>;
    onProgress?: (done: number, total: number) => void;
    shouldStop?: () => boolean;
    /** With it, videos that keep failing are remembered and left alone. */
    src?: Pick<ReadonlySource, 'stat'>;
    /** Those too. */
    all?: boolean;
  } = {},
): Promise<ProbeRunResult> {
  const todo = filesNeedingProbe(db, opts.all);
  const probe = opts.probe ?? ((p: string) => ffprobe(p));
  const queue = [...todo];
  const failed: ProbeRunResult['failed'] = [];
  let done = 0;
  const worker = async () => {
    for (let f = queue.shift(); f && !opts.shouldStop?.(); f = queue.shift()) {
      try {
        saveProbe(db, f, await probe(f.path));
      } catch (err) {
        failed.push({ path: f.path, error: String(err).slice(0, 200) });
        // A code in words: ffprobe itself couldn't start. And a drive can have gone away.
        const video = typeof (err as NodeJS.ErrnoException).code !== 'string';
        if (video && (await opts.src?.stat(f.path).catch(() => null))) probeFailed(db, f);
      }
      opts.onProgress?.(++done, todo.length);
    }
  };
  await Promise.all(Array.from({ length: opts.workers ?? 4 }, worker));
  return { done, failed };
}
