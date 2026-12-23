/**
 * One-shot library update: scan → prune missing → probe → scrape new → preview frames → photos.
 * Every step is incremental (only new/changed things are processed), so a sync on an unchanged
 * library takes seconds. Reads the library READ-ONLY; writes only to the data dir.
 */
import { type DB, saveScan } from '../db/db.js';
import { matchIdentities } from '../db/identity-repo.js';
import { titlesToScrape } from '../db/scrape-repo.js';
import { lookForEnglish } from '../db/subtitle-repo.js';
import { vrLeftOut } from '../db/vr-filter.js';
import type { Grabber } from '../frames/generator.js';
import type { AppStorage } from '../fs/app-storage.js';
import { type AppConfig, needsId, skippedFolders } from '../fs/config.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import type { ProbeInfo } from '../media/ffprobe.js';
import { FolderMemory } from '../scan/folder-memory.js';
import { type ScanOptions, scanLibrary } from '../scan/scanner.js';
import { FlareSolverr } from '../scrape/flaresolverr.js';
import { Details } from '../scrape/other-sites.js';
import { R18Dev } from '../scrape/r18dev.js';
import { type ScrapeEvent, scrapeTargets } from '../scrape/runner.js';
import { downloadActressImages } from './actress-images.js';
import {
  type FramesEvent,
  type FramesRunOptions,
  type FramesRunResult,
  generateMissingFrames,
  makePriorityFrames,
} from './frames.js';
import { probeNewFiles } from './probe.js';
import { type PruneResult, pruneLibrary } from './prune.js';

export interface SyncOptions {
  dryRun?: boolean;
  scrape?: boolean;
  frames?: boolean;
  prune?: boolean;
  forcePrune?: boolean;
  cuda?: boolean;
  /** With `forcePrune`: the titles the user was asked about. Others missing by now are not in it. */
  approved?: ReadonlySet<string>;
  /** Read every folder again, also the ones that look unchanged. */
  full?: boolean;
}

export type SyncEvent =
  | { type: 'step'; step: string }
  | { type: 'info'; message: string }
  | { type: 'warn'; message: string }
  /** Missing titles were kept: too many at once, or from a folder that isn't in the list. Needs the user's say-so (forcePrune). */
  | { type: 'refused'; message: string }
  | { type: 'scrape'; event: ScrapeEvent }
  | { type: 'frames'; event: FramesEvent }
  | { type: 'probe'; done: number; total: number }
  /** Files looked at. `total` is a guess from the last scan; 0 when there is nothing to go by. */
  | { type: 'scan'; done: number; total: number; folder: string };

export interface SyncReport {
  added: string[];
  /** Files recognised at a new location; their probe/frames/scraped data was kept. */
  moved: number;
  removed: PruneResult | null;
  probed: number;
  scraped: Record<string, number> | null;
  frames: FramesRunResult | null;
  photos: number;
  aborted: string | null;
}

export interface SyncDeps {
  cfg: AppConfig;
  src: ReadonlySource;
  storage: AppStorage;
  db: DB;
  shouldStop?: () => boolean;
  /** Injected in tests. */
  flaresolverr?: Pick<FlareSolverr, 'ping' | 'get' | 'close'> &
    Partial<Pick<FlareSolverr, 'start'>>;
  fetchImpl?: typeof fetch;
  probe?: (path: string) => Promise<ProbeInfo>;
  grab?: Grabber;
  r18?: Pick<R18Dev, 'lookup'> & Partial<Pick<Details, 'pictures'>>;
  scanOptions?: Partial<ScanOptions>;
  /** Which library folders are remembered between updates; by default those on a network. */
  remembers?: (root: string) => boolean;
  /** Title keys that should get preview frames before the rest of the queue. */
  takePriority?: () => string | undefined;
}

/** False as soon as the user stops the update: the first download can take minutes. */
export async function unlessStopped(work: Promise<boolean>, stop: () => boolean): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const stopped = new Promise<false>((resolve) => {
    timer = setInterval(() => stop() && resolve(false), 300);
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    clearInterval(timer);
  }
}

/** Which folders a scan went through: only then does its number of files say something. */
const scanScope = (cfg: AppConfig): string =>
  JSON.stringify(cfg.folders.map((f) => f.path.toLowerCase()).sort());

function filesLastTime(db: DB, scope: string): number {
  const row = db.prepare('SELECT stats FROM scan_runs ORDER BY id DESC LIMIT 1').get() as
    | { stats: string }
    | undefined;
  const last = JSON.parse(row?.stats ?? '{}') as { scope?: string; filesSeen?: number };
  return last.scope === scope ? (last.filesSeen ?? 0) : 0;
}

export async function runSync(
  deps: SyncDeps,
  opts: SyncOptions = {},
  on: (e: SyncEvent) => void = () => undefined,
): Promise<SyncReport> {
  const { cfg, src, storage, db } = deps;
  const stop = deps.shouldStop ?? (() => false);
  const frameOpts: FramesRunOptions = {
    cuda: opts.cuda ?? true,
    count: cfg.framesPerPart ?? 12,
    shouldStop: stop,
    src,
    ...(deps.grab ? { grab: deps.grab } : {}),
    ...(deps.takePriority ? { takePriority: deps.takePriority } : {}),
  };
  const report: SyncReport = {
    added: [],
    moved: 0,
    removed: null,
    probed: 0,
    scraped: null,
    frames: null,
    photos: 0,
    aborted: null,
  };

  // 1. Scan (read-only)
  on({ type: 'step', step: 'Looking for changes' });
  const scope = scanScope(cfg);
  const expected = filesLastTime(db, scope);
  const before = new Set(
    (db.prepare('SELECT key FROM titles WHERE missing = 0').all() as { key: string }[]).map(
      (r) => r.key,
    ),
  );
  const memory = await FolderMemory.load(
    storage,
    [...cfg.videoExtensions, ...cfg.subtitleExtensions],
    { full: opts.full ?? false, ...(deps.remembers ? { covers: deps.remembers } : {}) },
  );
  const paths = new Set(
    db
      .prepare('SELECT path FROM files UNION SELECT path FROM identities')
      .pluck()
      .all() as string[],
  );
  const result = await scanLibrary(src, {
    memory,
    inLibrary: (file) => paths.has(file),
    videoExtensions: cfg.videoExtensions,
    subtitleExtensions: cfg.subtitleExtensions,
    otherShelves: skippedFolders(cfg),
    needsId: (file) => needsId(cfg.folders, file),
    leaveOut: vrLeftOut(db, cfg.folders),
    shouldStop: stop,
    onProgress: (done, folder) =>
      on({ type: 'scan', done, total: expected && Math.max(expected, done), folder }),
    identities: (videos) => matchIdentities(db, videos),
    ...deps.scanOptions,
  });
  const remember = (complete: boolean) =>
    memory
      .save(complete)
      .catch((err) => on({ type: 'warn', message: `The next update will be slower: ${err}` }));
  if (stop()) {
    if (!opts.dryRun) await remember(false);
    return { ...report, aborted: 'stopped by user' };
  }
  const seen = new Set(result.titles.map((t) => t.key));
  const newTitles = result.titles.filter((t) => !before.has(t.key));
  const gone = [...before].filter((k) => !seen.has(k));
  for (const e of result.errors)
    on({ type: 'warn', message: `read error: ${e.dir}: ${e.message}` });
  if (opts.dryRun) {
    on({
      type: 'info',
      message: `${result.titles.length} titles on disk · ${newTitles.length} new or moved · ${gone.length} gone or moved`,
    });
    for (const t of newTitles) on({ type: 'info', message: `  + ${t.displayName}` });
    for (const g of gone) on({ type: 'info', message: `  − ${g}` });
    return report;
  }
  // Nothing may be waited for between the scan and this: an ID fixed meanwhile would be lost.
  const saved = saveScan(db, result, {
    filesSeen: result.filesSeen,
    titles: result.titles.length,
    sync: true,
    // An unfinished scan says nothing about how many files there are.
    ...(result.errors.length ? {} : { scope }),
  });
  await remember(!result.errors.length);
  report.moved = saved.movedFiles;
  const renamedTo = new Set(saved.renamedTitles.map((r) => r.to));
  report.added = newTitles.filter((t) => !renamedTo.has(t.key)).map((t) => t.displayName);
  on({
    type: 'info',
    message:
      `${result.titles.length} titles on disk · ${report.added.length} new · ` +
      `${saved.movedFiles} files moved (data kept)`,
  });

  // 2. Prune titles that are gone (only after a scan without read errors). Before the slow steps,
  // so nothing is read or made for a title that goes.
  if (opts.prune !== false && !stop()) {
    on({ type: 'step', step: 'Removing missing entries' });
    if (result.errors.length) {
      on({
        type: 'warn',
        message: 'Skipped: the scan had read errors, so "missing" can’t be trusted.',
      });
    } else {
      report.removed = await pruneLibrary(db, storage, {
        force: opts.forcePrune ?? false,
        ...(opts.approved ? { approved: opts.approved } : {}),
        folders: cfg.folders,
      });
      const { refused, outside, cacheRefused } = report.removed;
      if (refused || outside) {
        on({ type: 'refused', message: [refused, outside].filter(Boolean).join(' ') });
      }
      if (cacheRefused) on({ type: 'warn', message: cacheRefused });
    }
  }

  if (!stop()) {
    on({ type: 'step', step: 'Reading subtitles' });
    await lookForEnglish(db, src, stop);
  }

  // 3. Probe new/changed files
  if (!stop()) {
    on({ type: 'step', step: 'Reading video info (ffprobe)' });
    const pr = await probeNewFiles(db, {
      src,
      all: opts.full ?? false,
      shouldStop: stop,
      onProgress: (done, total) => on({ type: 'probe', done, total }),
      ...(deps.probe ? { probe: deps.probe } : {}),
    });
    report.probed = pr.done;
    for (const f of pr.failed)
      on({ type: 'warn', message: `ffprobe failed: ${f.path}: ${f.error}` });
  }

  // 4. Scrape new (and previously failed) titles
  if (opts.scrape !== false && !stop()) {
    const targets = titlesToScrape(db, { retryFailed: true });
    if (targets.length) {
      const fs = deps.flaresolverr ?? new FlareSolverr(cfg.flaresolverrUrl);
      let ready = await fs.ping();
      if (!ready && fs.start) {
        on({ type: 'step', step: 'Getting ready to fetch details' });
        ready = await unlessStopped(fs.start(), stop);
      }
      if (stop()) {
        await fs.close();
      } else if (!ready) {
        on({
          type: 'warn',
          message:
            'New titles have no details yet. Settings › Details and pictures says why. The next update tries again.',
        });
      } else {
        on({ type: 'step', step: `Scraping metadata & covers (${targets.length} titles)` });
        try {
          const res = await scrapeTargets(
            {
              db,
              storage,
              r18: deps.r18 ?? new Details(new R18Dev(fs), fs),
              shouldStop: stop,
              between: () => makePriorityFrames(db, storage, frameOpts),
              ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            },
            targets,
            (event) => on({ type: 'scrape', event }),
          );
          report.scraped = res.counts;
          if (res.aborted) on({ type: 'warn', message: `Scrape stopped: ${res.aborted}` });
        } finally {
          await fs.close();
        }
      }
    }
  }

  // 5. Preview frames for new/changed parts
  if (opts.frames !== false && !stop()) {
    on({ type: 'step', step: 'Generating preview frames' });
    report.frames = await generateMissingFrames(db, storage, {
      ...frameOpts,
      onEvent: (event) => on({ type: 'frames', event }),
    });
    if (report.frames.aborted) {
      on({
        type: 'warn',
        message: `Previews stopped: ${report.frames.aborted}. The next update carries on from here.`,
      });
    }
  }

  // 6. Actress photos
  if (opts.scrape !== false && !stop()) {
    report.photos = await downloadActressImages(db, storage, stop);
  }
  if (stop()) report.aborted = 'stopped by user';
  return report;
}
