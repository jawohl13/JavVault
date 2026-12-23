/**
 * Background jobs started from the web UI: a full library update, or preview frames for one title.
 * One at a time — the same lock file as the command-line tools guards against running both.
 */
import { type FramesQuery, filesNeedingFrames } from '../db/frames-repo.js';
import { LockedError } from '../fs/app-storage.js';
import { generateMissingFrames } from '../pipeline/frames.js';
import {
  runSync,
  type SyncDeps,
  type SyncEvent,
  type SyncReport,
  unlessStopped,
} from '../pipeline/sync.js';

export interface JobState {
  running: 'sync' | 'frames' | null;
  /** Another JavVault process (e.g. "Update library.cmd") holds the lock. */
  external: boolean;
  step: string | null;
  done: number;
  total: number;
  current: string | null;
  stopping: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  /** One-line result of the last finished job. */
  summary: string | null;
  error: string | null;
  warnings: string[];
  /** The last update kept titles it didn't find: a question for the user. */
  refused: string | null;
}

export class JobBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobBusyError';
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function summarise(r: SyncReport): string {
  const removed = r.removed && !r.removed.refused ? r.removed.titles.length : 0;
  const parts = [
    r.added.length ? plural(r.added.length, 'new title') : '',
    r.moved ? `${plural(r.moved, 'file')} moved` : '',
    removed ? `${plural(removed, 'title')} removed` : '',
    r.scraped?.scraped ? `${r.scraped.scraped} scraped` : '',
    r.frames?.done ? `${plural(r.frames.done, 'preview')} made` : '',
  ].filter(Boolean);
  const text = parts.length ? parts.join(' · ') : 'Everything was already up to date';
  return r.aborted ? `Stopped. ${text}` : text;
}

const IDLE: Omit<JobState, 'external'> = {
  running: null,
  step: null,
  done: 0,
  total: 0,
  current: null,
  stopping: false,
  startedAt: null,
  finishedAt: null,
  summary: null,
  error: null,
  warnings: [],
  refused: null,
};

interface Job {
  run: () => Promise<string>;
  /** Started by opening a title: its result doesn't replace that of an update. */
  quiet: boolean;
}

export class JobManager {
  private state = { ...IDLE };
  private priority: string[] = [];
  /** How the last job the user asked for ended: opening a title doesn't replace that. */
  private report: Pick<JobState, 'summary' | 'error' | 'warnings'> | null = null;
  private current: Promise<void> = Promise.resolve();
  /** What starts when the subtitles being made are done, while it hasn't begun. */
  private next: Job | null = null;
  /** The titles the open question (`refused`) is about: a yes doesn't go for any others. */
  private asked: ReadonlySet<string> = new Set();
  /** The subtitles being made right now, if any: a job starts when that video is done. */
  waitFor: () => Promise<unknown> | null = () => null;

  constructor(private readonly deps: Omit<SyncDeps, 'shouldStop' | 'takePriority'>) {}

  get(): JobState {
    return {
      ...this.state,
      external: this.state.running === null && this.deps.storage.lockedByOther() !== null,
    };
  }

  /** Resolves when the running job (if any) has finished. */
  idle(): Promise<void> {
    return this.current;
  }

  stop(): void {
    if (this.state.running) this.state.stopping = true;
  }

  /** `prune: false` keeps titles whose files weren't found. */
  startSync(opts: { forcePrune?: boolean; prune?: boolean } = {}): void {
    this.start('sync', async () => {
      const report = await runSync(
        { ...this.deps, shouldStop: this.shouldStop, takePriority: this.takePriority },
        {
          forcePrune: opts.forcePrune ?? false,
          approved: this.asked,
          prune: opts.prune ?? true,
        },
        (e) => this.onSync(e),
      );
      if (report.removed) this.asked = new Set(report.removed.asked);
      return summarise(report);
    });
  }

  /** Carries on with every preview that is still missing. */
  startFrames(opts: { retryFailed?: boolean } = {}): void {
    this.runFrames({ retryFailed: opts.retryFailed ?? false });
  }

  /** Makes previews for one title now; jumps the queue when an update is already running. */
  requestFrames(key: string): void {
    if (this.state.running) {
      if (!this.priority.includes(key)) this.priority.push(key);
      return;
    }
    const query = { only: [key], pendingOnly: true };
    // A video that can't be read never gets previews.
    if (filesNeedingFrames(this.deps.db, query).length) this.runFrames(query, true);
  }

  private runFrames(query: FramesQuery, quiet = false): void {
    const run = async () => {
      this.state.step = 'Making previews';
      const r = await generateMissingFrames(this.deps.db, this.deps.storage, {
        ...query,
        count: this.deps.cfg.framesPerPart ?? 12,
        shouldStop: this.shouldStop,
        takePriority: this.takePriority,
        src: this.deps.src,
        onEvent: (event) => this.onSync({ type: 'frames', event }),
        ...(this.deps.grab ? { grab: this.deps.grab } : {}),
      });
      if (r.aborted) throw new Error(`Previews stopped: ${r.aborted}`);
      return `${plural(r.done, 'preview')} made${r.failed ? ` · ${r.failed} failed` : ''}`;
    };
    this.start('frames', run, quiet);
  }

  private readonly shouldStop = () => this.state.stopping;
  private readonly takePriority = () => this.priority.shift();

  private start(kind: 'sync' | 'frames', run: () => Promise<string>, quiet = false): void {
    const job: Job = { run, quiet };
    if (this.next?.quiet && !this.state.stopping && !quiet) {
      // An update makes missing previews as well, so it takes over from those of one title.
      this.next = job;
      this.state = { ...this.state, running: kind, refused: null, warnings: [] };
      return;
    }
    if (this.state.running) throw new JobBusyError('An update is already running.');
    const before = this.waitFor();
    let release = before ? null : this.lock();
    let mine = job;
    const last = () => (mine.quiet ? this.report : null);
    const inTurn = async () => {
      const goes = await unlessStopped(
        (before ?? Promise.resolve()).then(() => true),
        this.shouldStop,
      );
      mine = this.next ?? job;
      this.next = null;
      if (!goes) return 'Stopped before it began';
      release ??= this.lock();
      this.state.step = null;
      return mine.run();
    };
    // Making a preview must not hide the question the last update left open.
    const refused = kind === 'frames' ? this.state.refused : null;
    const warnings = last()?.warnings ?? [];
    this.state = { ...IDLE, refused, warnings, running: kind, startedAt: Date.now() };
    if (before) {
      this.next = job;
      this.state.step = 'Waiting for the subtitles that are being made';
    }
    this.current = (before ? inTurn() : run())
      .then((summary) => {
        const before = last();
        this.state.summary = before ? before.summary : summary;
        this.state.error = before?.error ?? null;
      })
      .catch((err: unknown) => {
        this.state.error = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        release?.();
        this.next = null;
        const waiting = this.state.stopping ? [] : this.priority;
        this.priority = [];
        this.state = {
          ...this.state,
          running: null,
          stopping: false,
          step: null,
          current: null,
          finishedAt: Date.now(),
        };
        if (!mine.quiet) {
          const { summary, error, warnings } = this.state;
          this.report = { summary, error, warnings };
        }
        // Titles opened after the job last checked its queue still get their previews.
        try {
          for (const key of waiting) this.requestFrames(key);
        } catch (err) {
          // Nobody waits for this: thrown on, it would end the whole app.
          if (!(err instanceof JobBusyError)) {
            this.state.error = err instanceof Error ? err.message : String(err);
          }
        }
      });
  }

  private lock(): () => void {
    try {
      return this.deps.storage.acquireLock();
    } catch (err) {
      if (err instanceof LockedError) {
        throw new JobBusyError('An update is already running in another window.');
      }
      throw err;
    }
  }

  private progress(done: number, total: number, current: string | null): void {
    this.state.done = done;
    this.state.total = total;
    this.state.current = current;
  }

  private warn(message: string): void {
    this.state.warnings = [...new Set([...this.state.warnings, message])].slice(-20);
  }

  private onSync(e: SyncEvent): void {
    switch (e.type) {
      case 'step':
        this.state.step = e.step;
        this.progress(0, 0, null);
        break;
      case 'warn':
        this.warn(e.message);
        break;
      case 'refused':
        this.state.refused = e.message;
        break;
      case 'scan':
        this.progress(e.done, e.total, e.folder);
        break;
      case 'probe':
        this.progress(e.done, e.total, null);
        break;
      case 'scrape':
        if (e.event.type === 'cooldown') {
          const mins = Math.round(e.event.ms / 60000);
          this.state.current = `r18.dev asked us to slow down; continuing in ${mins} min`;
        } else {
          const finished = e.event.type === 'done' ? 1 : 0;
          this.progress(e.event.index + finished, e.event.total, e.event.target.dvd_id);
        }
        break;
      case 'frames': {
        const { file, index, total } = e.event;
        const name = file.title_key;
        this.progress(Math.min(index + 1, total), total, name);
        if (e.event.type === 'failed') {
          this.warn(`No preview for ${name} part ${file.part}: ${e.event.error.slice(0, 160)}`);
        }
        break;
      }
      default:
        break;
    }
  }
}
