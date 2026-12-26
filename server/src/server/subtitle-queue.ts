/**
 * Makes English subtitles for the videos in the queue, one after another. The queue is in the
 * database, so it goes on after a restart. It shares the graphics card and the lock with the other
 * jobs: an update that is asked for goes between two videos.
 */
import type { DB } from '../db/db.js';
import { titleId } from '../db/library-repo.js';
import {
  dequeue,
  englishMade,
  enqueue,
  measured,
  nextQueued,
  type QueuedState,
  type QueuedVideo,
  queueCounts,
  queued,
  settle,
  subtitleSpeed,
} from '../db/subtitle-repo.js';
import { type AppStorage, LockedError } from '../fs/app-storage.js';
import { type AppConfig, folderOf, takesSubtitles } from '../fs/config.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { type SubtitleSettings, saveSettings } from '../fs/settings.js';
import type { KeepAwake } from '../media/keep-awake.js';
import {
  makeSubtitles,
  type SubtitleStep,
  type SubtitleTools,
  setupOf,
} from '../pipeline/subtitles.js';
import { ToolError, WaitError } from '../subtitles/wait-error.js';
import type { JobManager } from './jobs.js';

interface VideoRef {
  id: number;
  /** For its page; null when its title left the library. */
  title: string | null;
  name: string;
  part: number;
  parts: number;
  seconds: number;
}

export interface SubtitleItem extends VideoRef {
  state: QueuedState;
  reason: string | null;
}

export interface SubtitleWork extends VideoRef {
  step: SubtitleStep;
  /** Lines translated. */
  done: number;
  total: number;
  /** Seconds since it began. */
  elapsed: number;
}

export interface SubtitleStatus {
  enabled: boolean;
  /** Stopped by the user, or because it keeps failing. */
  stopped: boolean;
  /** What all videos wait for right now. */
  problem: string | null;
  now: SubtitleWork | null;
  counts: Record<QueuedState, number>;
  /** Length of the videos that are waiting. */
  secondsLeft: number;
  /** Seconds of work per second of video; null until that was measured on this PC. */
  speed: number | null;
}

export interface SubtitleList extends SubtitleStatus {
  items: SubtitleItem[];
}

export interface SubtitleQueueDeps {
  cfg: AppConfig;
  db: DB;
  src: ReadonlySource;
  storage: AppStorage;
  jobs: JobManager;
  awake?: Pick<KeepAwake, 'hold'>;
  /** Replaced in tests. */
  tools?: SubtitleTools;
  /** How soon to try again when something is missing. */
  retryMs?: number;
}

/** WhisperJAV or the drive failing on this many videos in a row isn't about the videos. */
const MAX_FAILURES = 3;
/** Ollama gone away this often in the middle of the same video is because of that video. */
const MAX_WAITS = 3;

const ref = (v: QueuedVideo): VideoRef => ({
  id: v.id,
  title: v.key && titleId(v.key),
  name: v.dvdId ?? v.path.split(/[\\/]/).pop() ?? v.path,
  part: v.part,
  parts: v.parts,
  seconds: v.seconds,
});

type Working = Omit<SubtitleWork, 'elapsed'> & { started: number };
const working = ({ started, ...now }: Working): SubtitleWork => ({
  ...now,
  elapsed: secondsSince(started),
});
const secondsSince = (ms: number) => (Date.now() - ms) / 1000;

/** undefined takes a setting away. */
type SettingsPatch = { [K in keyof SubtitleSettings]?: SubtitleSettings[K] | undefined };

export class SubtitleQueue {
  private loop: Promise<void> | null = null;
  /** The video being worked on: until the lock is free again. */
  private turn: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private now: Working | null = null;
  private problem: string | null = null;
  private failures = 0;
  private waits = { id: 0, n: 0 };
  /** Not started yet, or everything is about to be closed. */
  private halted = true;
  private wake: () => void = () => undefined;
  private tidied = false;

  constructor(private readonly d: SubtitleQueueDeps) {
    d.jobs.waitFor = () => this.turn;
  }

  private get settings(): SubtitleSettings {
    return this.d.cfg.subtitles ?? { enabled: false, stopped: false };
  }

  /** How they are made, from the next video on. Without a value: as JavVault does it by itself. */
  async change(how: SettingsPatch | ((now: SubtitleSettings) => SettingsPatch)): Promise<void> {
    await this.save(how);
    this.wake();
  }

  status(): SubtitleStatus {
    const { db } = this.d;
    const waiting = queued(db).filter((v) => v.state === 'waiting');
    const { enabled, stopped } = this.settings;
    return {
      enabled,
      stopped,
      problem: this.problem,
      now: this.now && working(this.now),
      counts: queueCounts(db),
      secondsLeft: waiting.reduce((s, v) => s + v.seconds, 0),
      speed: subtitleSpeed(db, setupOf(this.settings)),
    };
  }

  list(): SubtitleList {
    const items = queued(this.d.db).map((v) => ({ ...ref(v), state: v.state, reason: v.reason }));
    return { ...this.status(), items };
  }

  /**
   * Queues the videos of these titles that have no English subtitles. A title where all of them
   * have was chosen to get new ones. Returns how many videos that are.
   */
  add(keys: readonly string[], first = false): number {
    const { cfg, db } = this.d;
    const files = db.prepare(
      'SELECT path, english IS 1 again FROM files WHERE title_key = ? ORDER BY part, rel',
    );
    const videos = keys
      .flatMap((k) => {
        const all = files.all(k) as Pick<QueuedVideo, 'path' | 'again'>[];
        const without = all.filter((f) => !f.again);
        return without.length ? without : all;
      })
      .filter((f) => takesSubtitles(folderOf(cfg.folders, f.path)));
    enqueue(db, videos, first);
    this.start();
    return videos.length;
  }

  /** Tries videos that need a look again: these, or all of them. */
  retry(ids: readonly number[] | 'all'): void {
    const { db } = this.d;
    const again = queued(db).filter(
      (v) => v.state === 'look' && (ids === 'all' || ids.includes(v.id)),
    );
    enqueue(db, again);
    this.start();
  }

  remove(ids: readonly number[] | 'all'): void {
    dequeue(this.d.db, ids);
    if (this.now && (ids === 'all' || ids.includes(this.now.id))) this.abort?.abort();
  }

  /** Stops at once. The video that was being worked on waits again. */
  async stop(): Promise<void> {
    await this.save({ stopped: true });
    this.problem = null;
    this.interrupt();
  }

  async carryOn(): Promise<void> {
    this.failures = 0;
    this.problem = null;
    await this.save({ stopped: false });
    this.wake();
    this.start();
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.save({ enabled });
    if (enabled) this.start();
    else this.interrupt();
  }

  private save(change: SettingsPatch | ((now: SubtitleSettings) => SettingsPatch)) {
    const { storage, cfg } = this.d;
    return saveSettings(storage, cfg, () => {
      const now = this.settings;
      return { subtitles: { ...now, ...(typeof change === 'function' ? change(now) : change) } };
    });
  }

  private interrupt(): void {
    this.abort?.abort();
    this.wake();
  }

  /** Ends what is going on, until resume(). Nothing in the queue changes. */
  async halt(): Promise<void> {
    this.halted = true;
    this.interrupt();
    await this.loop;
  }

  resume(): void {
    this.halted = false;
    // The folder of a video can have been taken out, or isn't allowed any more.
    const { cfg, db } = this.d;
    const gone = queued(db).filter(
      (v) => /^(waiting|look)$/.test(v.state) && !takesSubtitles(folderOf(cfg.folders, v.path)),
    );
    dequeue(
      db,
      gone.map((v) => v.id),
    );
    this.start();
  }

  private allowed(): boolean {
    return !this.halted && this.settings.enabled && !this.settings.stopped;
  }

  private start(): void {
    if (this.loop || !this.allowed()) return;
    this.loop = this.run().finally(() => {
      this.loop = null;
      // Something can have been added after the last look at the queue.
      if (this.allowed() && nextQueued(this.d.db)) this.start();
    });
  }

  private async run(): Promise<void> {
    const { db, jobs } = this.d;
    while (this.allowed()) {
      const video = nextQueued(db);
      if (!video) break;
      if (jobs.get().running) {
        this.problem = 'Waits until the update is done.';
        await Promise.race([jobs.idle(), this.woken()]);
        this.problem = null;
        continue;
      }
      // When even the queue can't be kept up to date: later again, like any other problem.
      const turn = this.take(video).catch((err: unknown) =>
        err instanceof Error ? err.message : String(err),
      );
      this.turn = turn.then(() => undefined);
      const wait = await turn;
      this.turn = null;
      if (!this.allowed()) break;
      this.problem = wait;
      if (wait) await this.woken(this.d.retryMs ?? 30_000);
    }
    if (!this.settings.stopped) this.problem = null;
  }

  private woken(ms?: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = ms === undefined ? undefined : setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /** Clears the working files (the sound of a whole video) of a run that JavVault didn't survive. */
  private async tidy(): Promise<void> {
    if (this.tidied) return;
    this.tidied = true;
    const { storage } = this.d;
    for (const id of storage.list('subtitles')) {
      await storage.removeCacheEntry(`subtitles/${id}/work`).catch(() => undefined);
    }
  }

  /** Works on one video. Returns what every video has to wait for, if anything. */
  private async take(video: QueuedVideo): Promise<string | null> {
    let release: () => void;
    try {
      release = this.d.storage.acquireLock();
    } catch (err) {
      if (err instanceof LockedError) return 'Waits until the update in the other window is done.';
      return err instanceof Error ? err.message : String(err);
    }
    await this.tidy();
    const sleepy = this.d.awake?.hold();
    this.abort = new AbortController();
    this.now = { ...ref(video), step: 'transcribing', done: 0, total: 0, started: Date.now() };
    try {
      return await this.make(video, this.now, this.abort.signal);
    } finally {
      this.now = null;
      this.abort = null;
      sleepy?.();
      release();
    }
  }

  private async make(
    video: QueuedVideo,
    now: Working,
    signal: AbortSignal,
  ): Promise<string | null> {
    const { cfg, db, src, storage, tools } = this.d;
    const setup = setupOf(cfg.subtitles);
    // From Japanese that was kept it only translates: that says nothing about a whole video.
    let whole = false;
    try {
      const r = await makeSubtitles(
        {
          cfg,
          src,
          storage,
          signal,
          again: video.again === 1,
          onStep: (step) => {
            now.step = step;
            if (step === 'transcribing') whole = true;
          },
          onProgress: (done, total) => Object.assign(now, { done, total }),
          ...(tools ? { tools } : {}),
        },
        video.path,
      );
      if (r.status === 'skipped') {
        db.prepare('UPDATE files SET english = 1 WHERE path = ?').run(video.path);
        settle(db, video.id, { state: 'skipped', reason: r.reason });
      } else {
        const st = await src.stat(r.file);
        englishMade(db, video.path, {
          path: r.file,
          rel: src.relative(r.file),
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
        const reason = r.warnings.join(' ') || null;
        const tookS = secondsSince(now.started);
        settle(db, video.id, { state: 'done', reason, tookS });
        if (whole) measured(db, setup, video.seconds, tookS);
      }
      this.failures = 0;
    } catch (err) {
      if (signal.aborted) return null; // it waits again
      const reason = err instanceof Error ? err.message : String(err);
      if (err instanceof WaitError) {
        // Before it translates, everything it needs was there.
        if (now.step !== 'translating') return reason;
        this.waits = { id: video.id, n: this.waits.id === video.id ? this.waits.n + 1 : 1 };
        if (this.waits.n < MAX_WAITS) return reason;
        this.waits = { id: 0, n: 0 };
      }
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOSPC') return 'A drive is full.';
      const away = await src.awayRoot(video.path);
      if (away) return `${away} isn’t available right now.`;
      settle(db, video.id, { state: 'look', reason });
      // `code`: Windows didn't let it read or write something.
      const tool = err instanceof ToolError || err instanceof WaitError;
      this.failures = tool || code ? this.failures + 1 : 0;
      if (this.failures >= MAX_FAILURES) {
        this.problem = `Stopped, because it failed on ${MAX_FAILURES} videos in a row.`;
        await this.save({ stopped: true });
      }
    }
    return null;
  }
}
