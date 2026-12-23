/**
 * Runs the app, and rebuilds it in place when the library folders or the data folder change. Those
 * two decide which folders are protected, so every guard is made anew from the saved config instead
 * of being adjusted while in use.
 */
import { Hono } from 'hono';
import type { DB } from '../db/db.js';
import { englishUnknown, lookForEnglish } from '../db/subtitle-repo.js';
import { type AppStorage, LockedError } from '../fs/app-storage.js';
import {
  type AppConfig,
  FOLDER_TYPES,
  type FolderType,
  folderName,
  folderSources,
  type LibraryFolder,
  skippedFolders,
} from '../fs/config.js';
import { type ConfigChange, restoreConfigFile, updateConfigFile } from '../fs/config-file.js';
import {
  checkDestination,
  copyData,
  deleteOldData,
  type MoveStep,
  removeCopy,
} from '../fs/data-move.js';
import {
  checkFolder,
  checkSkip,
  checkSkips,
  listFolders,
  newSkip,
  sameDrive,
} from '../fs/folders.js';
import { comparable } from '../fs/paths.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { InvalidSettingError } from '../fs/settings.js';
import { fillAddedDates } from '../pipeline/added-dates.js';
import { forgetFolder } from '../pipeline/forget-folder.js';
import { body, localOnly, reportError } from './app.js';
import type { HeadsetServer } from './headset.js';
import { JobBusyError, type JobManager } from './jobs.js';
import type { TitleScraper } from './scraper.js';
import type { SubtitleQueue } from './subtitle-queue.js';

/** Everything that depends on the config. */
export interface Parts {
  cfg: AppConfig;
  app: Hono;
  db: DB;
  storage: AppStorage;
  src: ReadonlySource;
  jobs: JobManager;
  scraper: TitleScraper;
  headset: HeadsetServer;
  subtitles: SubtitleQueue;
  /** Closes what else was opened. */
  close?: () => Promise<unknown>;
}

export interface MoveState {
  state: 'running' | 'done' | 'failed';
  from: string;
  to: string;
  step: MoveStep | 'switch';
  /** Bytes, or files while deleting. */
  done: number;
  total: number;
  error: string | null;
  /** Files of the old folder that were not deleted (at most 20). */
  left: string[];
}

type FolderChange = Partial<Record<'type' | 'skip' | 'onlyIds' | 'addSubtitles', unknown>>;

export interface RuntimeOptions {
  configFile: string;
  /** Where the program itself is: never part of a library folder. */
  appDir: string;
  load: () => AppConfig;
  build: (cfg: AppConfig) => Parts;
}

/** Needs the database or the data folder; the pages of the app themselves don't. */
const isData = (url: string) => /^\/(api|img)\//.test(new URL(url).pathname);

const whyOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const ELSEWHERE = 'This folder is set outside JavVault, in JAVVR_LIBRARY_ROOTS.';
const MOVING = 'JavVault is changing its folders. Wait a moment.';
const FETCHING = 'Details are being fetched. Wait for it, or stop it in Queue.';

/**
 * In the data folder while that is being moved: { from, to }. It is copied like everything else,
 * so when JavVault ends halfway, the folder it starts with next tells how far it was.
 */
const MOVE_FILE = 'moving.json';

export class Runtime {
  readonly app = new Hono();
  private now: Parts;
  private switching = false;
  /** Set when even going back failed: nothing works until the app is started again. */
  private broken: string | null = null;
  private down = false;
  private active = 0;
  private move: MoveState | null = null;
  private work: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: RuntimeOptions) {
    this.now = opts.build(opts.load());
    void this.cutOff().catch(() => undefined);
    this.dates();
    this.routes();
  }

  get parts(): Parts {
    return this.now;
  }

  /** Resolves when no folder change or move is going on. */
  async idle(): Promise<void> {
    await this.work.catch(() => undefined);
  }

  private routes(): void {
    const { app } = this;
    app.use('*', localOnly);
    app.onError(reportError);

    app.get('/api/data/move', (c) => c.json(this.move));
    app.use('*', async (c, next) => {
      if (this.broken && isData(c.req.url)) return c.json({ error: this.broken }, 503);
      await next();
      return undefined;
    });
    app.post('/api/data/check', async (c) =>
      c.json(checkDestination((await body(c)).path, this.now.cfg, this.opts.appDir)),
    );
    app.post('/api/data/move', async (c) => {
      const { path } = await body(c);
      this.ready();
      checkDestination(path, this.now.cfg, this.opts.appDir);
      await this.now.subtitles.halt();
      try {
        this.startMove(path);
      } catch (err) {
        this.carryOn();
        throw err;
      }
      return c.json(this.move, 202);
    });

    app.post('/api/folders/list', async (c) => {
      const b = await body(c);
      return c.json(await listFolders(b.path, b.nearest === true));
    });
    app.post('/api/folders/check', async (c) =>
      c.json(await checkFolder((await body(c)).path, this.now.cfg, this.opts.appDir)),
    );
    app.post('/api/folders/skip', async (c) => {
      const b = await body(c);
      return c.json(await newSkip(b.folder, b.path));
    });
    app.post('/api/folders/add', async (c) => {
      const b = await body(c);
      await this.addFolder(b.path, b.type, {
        sameDrive: b.sameDrive === true,
        onlyIds: b.onlyIds === true,
        skip: b.skip,
      });
      return c.json({ ok: true });
    });
    app.post('/api/folders/change', async (c) => {
      const b = await body(c);
      await this.changeFolder(b.path, b);
      return c.json({ ok: true });
    });
    app.post('/api/folders/remove', async (c) => {
      await this.removeFolder((await body(c)).path);
      return c.json({ ok: true });
    });

    app.all('*', async (c) => {
      if (this.switching && isData(c.req.url)) return c.json({ error: MOVING }, 503);
      this.active++;
      try {
        return await this.now.app.fetch(c.req.raw, c.env);
      } finally {
        this.active--;
      }
    });
  }

  private free(): void {
    if (this.switching || this.move?.state === 'running') throw new JobBusyError(MOVING);
  }

  /** The subtitles that were being made when something changed go on. */
  private carryOn(): void {
    if (!this.switching && !this.down) this.now.subtitles.resume();
  }

  /** Says no when something is going on, before anything is stopped for a change. */
  private ready(): void {
    if (this.broken) throw new JobBusyError(this.broken);
    this.free();
    const job = this.now.jobs.get();
    if (job.running || job.external) {
      throw new JobBusyError('An update is running. Wait for it, or stop it in Queue.');
    }
    if (this.now.scraper.state().queue.length) throw new JobBusyError(FETCHING);
  }

  /** Nothing else may run from here on. Returns the function that ends it. */
  private begin(): () => void {
    this.ready();
    let release: () => void;
    try {
      release = this.now.storage.acquireLock();
    } catch (err) {
      if (err instanceof LockedError) {
        throw new JobBusyError('An update is running in another window. Wait for it to finish.');
      }
      throw err;
    }
    this.switching = true;
    return () => {
      release();
      this.switching = false;
    };
  }

  /** Requests that were already being answered finish first; then everything is closed. */
  private async shutDown(last: (db: DB) => void = () => undefined): Promise<void> {
    for (let i = 0; this.active > 0 && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
    const { db, headset, jobs, scraper, storage, subtitles, close } = this.now;
    await subtitles.halt();
    // Actress photos can still be coming in after the last title.
    scraper.stop();
    await Promise.allSettled([jobs.idle(), scraper.idle()]);
    await Promise.allSettled([headset.close(), close?.()]);
    // A request that is still going (a slow download) can't put anything in the data folder now.
    await storage.close();
    this.down = true;
    try {
      last(db);
      db.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
  }

  private open(cfg = this.opts.load()): void {
    this.now = this.opts.build(cfg);
    this.down = false;
    void this.now.headset.apply().catch(() => undefined);
  }

  /** Looks up when older entries were put on the drive. Not needed again after a scan. */
  private dates(): void {
    const { db, src } = this.now;
    void fillAddedDates(db, src).catch(() => undefined);
    if (englishUnknown(db)) void lookForEnglish(db, src).catch(() => undefined);
  }

  /** Back to how it was, after a change that didn't work out. */
  private reopen(cfg?: AppConfig): void {
    try {
      this.open(cfg);
    } catch (err) {
      this.broken = `JavVault has to be started again. Close its window and open it once more. (${whyOf(err)})`;
    }
  }

  /**
   * Puts the config file back and goes on with the old config. Also when the file can't be put
   * back (it is locked, say): the app must not stay closed. Returns what the user should know.
   */
  private goBack(old: AppConfig): string {
    let note = '';
    try {
      restoreConfigFile(this.opts.configFile, old);
    } catch (err) {
      note =
        ' The change is still in jav-vr.config.json, because that file couldn’t be put back ' +
        `(${whyOf(err)}). Before you start JavVault again, replace it with jav-vr.config.json.bak.`;
    }
    if (this.down) this.reopen(note ? old : undefined);
    return note;
  }

  /** Saves the change and starts again with it; if that fails, goes back to how it was. */
  private async restart(change: ConfigChange): Promise<void> {
    const { configFile } = this.opts;
    updateConfigFile(configFile, this.now.cfg, change);
    const { cfg } = this.now;
    try {
      this.opts.load(); // still readable? Better to know while the app is running.
      await this.shutDown();
      this.open();
    } catch (err) {
      const note = this.goBack(cfg);
      throw note ? new Error(`${whyOf(err)}${note}`) : err;
    }
  }

  /** `next`: what goes before the subtitles that are waiting. */
  private async exclusive(run: () => Promise<void>, next?: () => void): Promise<void> {
    this.ready();
    await this.now.subtitles.halt();
    try {
      const end = this.begin();
      const work = run().finally(end);
      this.work = work.catch(() => undefined);
      await work;
      next?.();
    } finally {
      this.carryOn();
    }
  }

  private known(input: unknown): LibraryFolder {
    const found = this.now.cfg.folders.find(
      (f) => typeof input === 'string' && comparable(f.path) === comparable(input),
    );
    if (!found) throw new InvalidSettingError('That folder isn’t in the list.');
    return found;
  }

  private async addFolder(
    input: unknown,
    type: unknown,
    /** `sameDrive`: the user agreed to that. */
    chosen: { sameDrive: boolean; onlyIds: boolean; skip: unknown },
  ): Promise<void> {
    const parts = this.now;
    const { cfg, db } = parts;
    if (!FOLDER_TYPES.includes(type as FolderType)) {
      throw new InvalidSettingError('Choose what is in the folder.');
    }
    const check = await checkFolder(input, cfg, this.opts.appDir);
    // Checking a big folder takes a while: the list it was compared with may be out of date.
    if (this.now !== parts || this.switching) throw new JobBusyError(MOVING);
    if ((check.sameDrive || check.appOnDrive) && !chosen.sameDrive) {
      const what = check.sameDrive ? 'JavVault’s own data' : 'JavVault itself';
      throw new InvalidSettingError(
        `This folder is on the drive of ${what}. Tick “I understand” first.`,
      );
    }
    const shelves = (db.prepare('SELECT DISTINCT shelf FROM titles').all() as { shelf: string }[])
      .map((r) => r.shelf.split('/')[0] ?? '')
      .filter(Boolean);
    const folder: LibraryFolder = {
      path: check.path,
      name: folderName(check.path, ['sett', ...cfg.folders.map((f) => f.name), ...shelves]),
      type: type as FolderType,
      skip: checkSkips(check.path, chosen.skip),
      onlyIds: chosen.onlyIds,
      sameDrive: check.sameDrive,
    };
    await this.exclusive(
      () => this.restart({ folders: [...cfg.folders, folder] }),
      () => this.now.jobs.startSync(),
    );
  }

  private async changeFolder(input: unknown, change: FolderChange): Promise<void> {
    const plan = () => {
      const old = this.known(input);
      return { old, next: this.changed(old, change) };
    };
    plan(); // nothing is stopped for a change that isn't possible
    // The update this folder started would have to be done first, and that can take hours.
    const { jobs, scraper } = this.now;
    if (scraper.state().queue.length) throw new JobBusyError(FETCHING);
    const stopped = jobs.get().running === 'sync';
    if (stopped) {
      jobs.stop();
      await jobs.idle();
    }
    try {
      const { old, next } = plan(); // the list may be another one by now
      const { folders } = this.now.cfg;
      // Which videos are listed is decided by a scan.
      const filter = (old.type === 'nonvr') !== (next.type === 'nonvr');
      const scan = stopped || filter || change.skip !== undefined || change.onlyIds !== undefined;
      await this.exclusive(
        () => this.restart({ folders: folders.map((f) => (f === old ? next : f)) }),
        () => {
          if (scan) this.now.jobs.startSync();
        },
      );
    } catch (err) {
      // Nothing changed, so the update that was stopped for it goes on.
      if (stopped) this.updateAgain();
      throw err;
    }
  }

  private updateAgain(): void {
    try {
      if (!this.down && !this.switching) this.now.jobs.startSync();
    } catch {
      // Another one is running by now.
    }
  }

  private changed(old: LibraryFolder, change: FolderChange): LibraryFolder {
    if (!folderSources(old, this.opts.configFile).file) {
      throw new InvalidSettingError(`${ELSEWHERE} It can’t be changed here.`);
    }
    const next = { ...old };
    if (change.type !== undefined) {
      if (!FOLDER_TYPES.includes(change.type as FolderType)) {
        throw new InvalidSettingError('Choose what is in the folder.');
      }
      next.type = change.type as FolderType;
    }
    if (change.skip !== undefined) {
      if (!Array.isArray(change.skip)) throw new InvalidSettingError('Which folders?');
      next.skip = [...new Set(change.skip.map((s) => checkSkip(old, s)))];
    }
    if (change.onlyIds !== undefined) next.onlyIds = change.onlyIds === true;
    if (change.addSubtitles !== undefined) next.addSubtitles = change.addSubtitles === true;
    return next;
  }

  private async removeFolder(input: unknown): Promise<void> {
    const old = this.known(input);
    const rest = this.now.cfg.folders.filter((f) => f !== old);
    if (!rest.length) {
      throw new InvalidSettingError('This is the only folder. Add another one first.');
    }
    // It would stay in the list, but without its details, covers and previews.
    if (folderSources(old, this.opts.configFile).environment) {
      throw new InvalidSettingError(`${ELSEWHERE} Take it out there.`);
    }
    await this.exclusive(async () => {
      await this.restart({ folders: rest });
      const { db, storage, cfg } = this.now;
      await forgetFolder(db, storage, old, skippedFolders(cfg));
    });
  }

  private startMove(input: unknown): void {
    this.free();
    const check = checkDestination(input, this.now.cfg, this.opts.appDir);
    const end = this.begin();
    const from = this.now.storage.dataDir;
    const move: MoveState = {
      state: 'running',
      from,
      to: check.path,
      step: 'copy',
      done: 0,
      total: check.bytes,
      error: null,
      left: [],
    };
    this.move = move;
    this.work = this.moveData(move, end)
      .catch((err: unknown) => {
        move.state = 'failed';
        move.error = err instanceof Error ? err.message : String(err);
      })
      .finally(() => this.carryOn());
  }

  /** Tells about a move that JavVault didn't get to finish. Once: it changes nothing by itself. */
  private async cutOff(): Promise<void> {
    const { storage } = this.now;
    const move = JSON.parse((await storage.readText(MOVE_FILE)) ?? 'null') as {
      from: string;
      to: string;
    } | null;
    if (!move || this.move) return;
    const moved = comparable(storage.dataDir) === comparable(move.to);
    this.move = {
      state: moved ? 'done' : 'failed',
      from: move.from,
      to: move.to,
      step: moved ? 'delete' : 'copy',
      done: 0,
      total: 0,
      error: moved
        ? null
        : `JavVault was closed before it was done. What was copied to ${move.to} can be deleted.`,
      left: moved ? ['JavVault was closed before everything was deleted.'] : [],
    };
    await storage.writeFile(MOVE_FILE, 'null');
  }

  private async moveData(move: MoveState, end: () => void): Promise<void> {
    await this.now.storage
      .writeFile(MOVE_FILE, JSON.stringify({ from: move.from, to: move.to }), { flush: true })
      .catch(() => undefined);
    try {
      await this.moveIt(move, end);
    } finally {
      if (!this.down) {
        await this.now.storage.writeFile(MOVE_FILE, 'null').catch(() => undefined);
      }
    }
  }

  private async moveIt(move: MoveState, end: () => void): Promise<void> {
    const { configFile } = this.opts;
    const progress = (step: MoveStep, done: number, total: number) =>
      Object.assign(move, { step, done, total });
    let files: Awaited<ReturnType<typeof copyData>>;
    try {
      let before = '';
      const old = this.now.cfg;
      try {
        await this.shutDown((db) => {
          before = contents(db);
        });
        files = await copyData(move.from, move.to, old.folders, progress);
        move.step = 'switch';
        try {
          updateConfigFile(configFile, old, {
            dataDir: move.to,
            // On another drive, a folder that used to share one is fully protected again.
            folders: old.folders.map((f) => ({
              ...f,
              sameDrive: f.sameDrive && sameDrive(f.path, move.to),
            })),
          });
        } catch (err) {
          // Nothing uses the copy, and it would be in the way of the next try.
          await removeCopy(move.to, files, old.folders).catch(() => undefined);
          throw err;
        }
      } catch (err) {
        if (this.down) this.reopen(); // on the old folder, which is untouched
        throw err;
      }
      try {
        this.open();
        const { db, storage } = this.now;
        if (comparable(storage.dataDir) !== comparable(move.to)) {
          throw new Error('The new folder isn’t being used.');
        }
        if (db.pragma('integrity_check', { simple: true }) !== 'ok' || contents(db) !== before) {
          throw new Error('The copied library isn’t complete.');
        }
      } catch (err) {
        if (!this.down) await this.shutDown().catch(() => undefined);
        const note = this.goBack(old);
        throw new Error(
          note
            ? `${whyOf(err)}${note}`
            : `${whyOf(err)} The copy in ${move.to} was left there; you can delete it.`,
        );
      }
    } finally {
      end();
    }
    // The app runs on the new folder now. Trouble while tidying up is not a failed move.
    move.left = (
      await deleteOldData(move.from, move.to, files, this.now.cfg.folders, progress).catch(
        (err: unknown) => [err instanceof Error ? err.message : String(err)],
      )
    ).slice(0, 20);
    move.state = 'done';
  }

  async close(): Promise<void> {
    await this.idle();
    if (!this.down) await this.shutDown();
  }
}

/** A few numbers that tell whether two databases hold the same library. */
const contents = (db: DB): string =>
  JSON.stringify(
    ['titles', 'files', 'metadata', 'actresses', 'identities'].map((t) =>
      db.prepare(`SELECT count(*) n FROM ${t}`).get(),
    ),
  );
