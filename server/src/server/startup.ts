/**
 * What the server runs: the app, or, as long as no library folder was ever chosen, only the
 * questions of the first start. Until those are answered there is no database and no data folder,
 * and nothing is written anywhere.
 */
import path from 'node:path';
import { Hono } from 'hono';
import { ForeignDbError, NewerDbError } from '../db/db.js';
import {
  type FirstStart,
  FOLDER_TYPES,
  type FolderType,
  firstStart,
  type LibraryFolder,
} from '../fs/config.js';
import { writeFirstConfig } from '../fs/config-file.js';
import { checkFirstData, type FirstDataCheck } from '../fs/data-move.js';
import { checkFolder, checkSkips, listFolders, newSkip, sameDrive } from '../fs/folders.js';
import { InvalidSettingError } from '../fs/settings.js';
import type { StaticDir } from '../fs/static-dir.js';
import { body, localOnly, reportError, servePages } from './app.js';
import { JobBusyError } from './jobs.js';
import { Runtime, type RuntimeOptions } from './runtime.js';

export type SetupState =
  | { needed: false }
  | {
      needed: true;
      /** Suggested data folder. */
      dataDir: string;
      /** It is set by JAVVR_DATA_DIR and can't be changed here. */
      dataDirFixed: boolean;
    };

export interface SetupDataCheck extends FirstDataCheck {
  /** On the drive of the title folder: allowed, but the user has to agree. */
  sameDrive: boolean;
  /** The program, and so its settings file, is on that drive. Needs the same agreement. */
  appOnDrive: boolean;
}

export interface StartupOptions extends RuntimeOptions {
  web?: StaticDir;
}

/** The first folder: its shelves are stored without a name in front. */
const NEW_FOLDER: Omit<LibraryFolder, 'path'> = {
  name: '',
  type: 'auto',
  skip: [],
  sameDrive: false,
};

const notWritable = (err: unknown) =>
  /^(EPERM|EACCES|EROFS|SQLITE_CANTOPEN|SQLITE_READONLY)/.test(
    (err as NodeJS.ErrnoException).code ?? '',
  );

export class Startup {
  readonly app = new Hono();
  readonly port: number;
  private started: Runtime | null = null;
  private busy = false;

  constructor(private readonly opts: StartupOptions) {
    const first = firstStart(opts.configFile);
    if (!first) this.started = new Runtime(opts);
    this.port = first?.port ?? this.started?.parts.cfg.port ?? 8737;
    this.routes();
  }

  /** Null until the folders are chosen. */
  get runtime(): Runtime | null {
    return this.started;
  }

  async close(): Promise<void> {
    await this.started?.close();
  }

  private routes(): void {
    const { app } = this;
    app.use('*', localOnly);
    app.onError(reportError);

    app.get('/api/setup', (c) => {
      if (this.started) return c.json({ needed: false } satisfies SetupState);
      const { dataDir, dataDirFixed } = this.first();
      return c.json({ needed: true, dataDir, dataDirFixed } satisfies SetupState);
    });
    app.post('/api/setup/folder', async (c) => {
      const { folders, videoExtensions } = this.first();
      const b = await body(c);
      return c.json(await checkFolder(b.path, { folders, videoExtensions }, this.opts.appDir));
    });
    /** { path, folder }: the title folder decides where the data can go. */
    app.post('/api/setup/data', async (c) => {
      const b = await body(c);
      return c.json(this.checkData(this.first(), b.path, b.folder));
    });
    app.post('/api/setup', async (c) => {
      await this.finish(await body(c));
      return c.json({ ok: true });
    });

    app.all('*', async (c, next) => {
      if (this.started) return this.started.app.fetch(c.req.raw, c.env);
      await next();
      return undefined;
    });

    // From here on: only while the folders are being chosen.
    app.post('/api/folders/skip', async (c) => {
      const b = await body(c);
      return c.json(await newSkip(b.folder, b.path));
    });
    app.post('/api/folders/list', async (c) => {
      const b = await body(c);
      return c.json(await listFolders(b.path, b.nearest === true));
    });
    const notYet = 'Choose your folders first.';
    app.all('/api/*', (c) => c.json({ error: notYet }, 503));
    app.all('/img/*', (c) => c.json({ error: notYet }, 503));
    servePages(app, this.opts.web);
  }

  private first(): FirstStart {
    const first = this.started ? null : firstStart(this.opts.configFile);
    if (!first) {
      throw new JobBusyError(
        this.started
          ? 'The folders were already chosen. Reload this page.'
          : 'jav-vr.config.json was changed. Close JavVault and open it again.',
      );
    }
    return first;
  }

  private checkData(first: FirstStart, input: unknown, folder: unknown): SetupDataCheck {
    // Whether it may share the drive of the titles is the user's choice, so that isn't refused.
    const titles =
      typeof folder === 'string' && folder
        ? [{ ...NEW_FOLDER, path: folder, sameDrive: true }]
        : [];
    const check = checkFirstData(
      first.dataDirFixed ? first.dataDir : input,
      [...first.folders, ...titles],
      this.opts.appDir,
    );
    const shares = (p: string) => titles.some((t) => sameDrive(p, t.path));
    return {
      ...check,
      sameDrive: shares(check.path),
      appOnDrive: shares(path.dirname(this.opts.configFile)),
    };
  }

  /** { folder, type, onlyIds, skip, dataDir, sameDrive }: checks everything again, saves it and starts the app. */
  private async finish(b: Record<string, unknown>): Promise<void> {
    if (this.busy) throw new JobBusyError('JavVault is already starting. Wait a moment.');
    this.busy = true;
    let existing: boolean;
    try {
      const first = this.first();
      if (!FOLDER_TYPES.includes(b.type as FolderType)) {
        throw new InvalidSettingError('Choose what is in the folder.');
      }
      const { path: dir } = await checkFolder(
        b.folder,
        { folders: first.folders, videoExtensions: first.videoExtensions },
        this.opts.appDir,
        { videos: 0, ms: 0 }, // they were counted before
      );
      const skip = checkSkips(dir, b.skip);
      const data = this.checkData(first, b.dataDir, dir);
      existing = data.existing;
      if ((data.sameDrive || data.appOnDrive) && b.sameDrive !== true) {
        throw new InvalidSettingError(
          'JavVault would write on the drive of your titles. Tick the box to allow that first.',
        );
      }
      let undo: () => void;
      try {
        undo = writeFirstConfig(
          this.opts.configFile,
          {
            ...NEW_FOLDER,
            path: dir,
            type: b.type as FolderType,
            onlyIds: b.onlyIds === true,
            skip,
            sameDrive: data.sameDrive,
          },
          first.dataDirFixed ? null : data.path,
          first.folders,
        );
      } catch (err) {
        if (!notWritable(err)) throw err;
        throw new InvalidSettingError(
          `JavVault can’t save your choice in ${this.opts.appDir}. Put JavVault in a folder where you can make files.`,
        );
      }
      try {
        this.started = new Runtime(this.opts);
      } catch (err) {
        undo();
        if (err instanceof ForeignDbError || err instanceof NewerDbError) {
          throw new InvalidSettingError(`${err.message} Pick another folder.`);
        }
        if (notWritable(err)) {
          throw new InvalidSettingError(
            `JavVault can’t write in ${data.path}. Pick another folder.`,
          );
        }
        throw err;
      }
    } finally {
      this.busy = false;
    }
    const { headset, jobs, subtitles } = this.started.parts;
    // The data of an earlier JavVault can have it turned on.
    void headset.apply().catch(() => undefined);
    // Earlier data can hold titles of a second folder, which has to be added again first.
    jobs.startSync({ prune: !existing });
    subtitles.resume();
  }
}
