/** Phase 6: library folders and the data folder changed from Settings, through the real API. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db/db.js';
import type { UnlistedVideo } from '../src/db/extras-repo.js';
import type { TitleCard } from '../src/db/library-repo.js';
import { vrLeftOut } from '../src/db/vr-filter.js';
import { AppStorage, UnsafeWriteError } from '../src/fs/app-storage.js';
import { type AppConfig, folderName, folderOf, loadConfig } from '../src/fs/config.js';
import { restoreConfigFile, updateConfigFile } from '../src/fs/config-file.js';
import { checkDestination, copyData, deleteOldData } from '../src/fs/data-move.js';
import { checkFolder } from '../src/fs/folders.js';
import { ReadonlySource } from '../src/fs/readonly-source.js';
import type { SettingsInfo } from '../src/fs/settings.js';
import { createApp } from '../src/server/app.js';
import { HeadsetServer } from '../src/server/headset.js';
import { JobManager } from '../src/server/jobs.js';
import { type MoveState, type Parts, Runtime } from '../src/server/runtime.js';
import { TitleScraper } from '../src/server/scraper.js';
import { SubtitleQueue } from '../src/server/subtitle-queue.js';
import { fixtureLibrary } from './fixture-library.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** Everything in a test is on one drive. This makes a check answer as if the data is on another. */
const drives = vi.hoisted(() => ({ dataElsewhere: false }));
vi.mock('../src/fs/folders.js', async (original) => {
  const real = await original<typeof import('../src/fs/folders.js')>();
  return {
    ...real,
    checkFolder: async (...args: Parameters<typeof real.checkFolder>) => {
      const check = await real.checkFolder(...args);
      return drives.dataElsewhere ? { ...check, sameDrive: false } : check;
    },
  };
});

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let runtime: Runtime;
let configFile: string;
let second: string;
let closed = false;

/** Every file with its size, date and contents. */
const snapshot = (dir: string) =>
  (readdirSync(dir, { recursive: true }) as string[]).sort().map((p) => {
    const s = statSync(path.join(dir, p));
    return s.isFile() ? [p, s.mtimeMs, readFileSync(path.join(dir, p)).toString('base64')] : [p];
  });
let libraryBefore: unknown;

const api = (url: string, body?: unknown) =>
  runtime.app.request(
    `http://127.0.0.1${url}`,
    body === undefined
      ? undefined
      : { method: 'POST', headers: { 'x-jav-vr': '1' }, body: JSON.stringify(body) },
  );
const json = async <T>(url: string, body?: unknown): Promise<T> =>
  (await api(url, body)).json() as Promise<T>;
const titles = async () => (await json<{ titles: TitleCard[] }>('/api/titles')).titles;
const ids = async () => (await titles()).map((t) => t.id).sort();
const refusal = async (url: string, body: unknown) => {
  const res = await api(url, body);
  expect(res.status).toBe(400);
  return ((await res.json()) as { error: string }).error;
};
const saved = () => JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>;
/** Someone adds a folder in the file itself, while the app is running. */
const byHand = () => {
  const now = saved();
  (now.libraryRoots as unknown[]).push(second);
  writeFileSync(configFile, JSON.stringify(now));
};
/** The update that starts by itself. */
const updated = () => runtime.parts.jobs.idle();

const build = (cfg: AppConfig): Parts => {
  cfg.headsetPort = 0;
  const storage = new AppStorage(cfg.dataDir, cfg.folders, { requireSeparateVolume: false });
  const db = openDb(storage);
  const deps = { ...f.deps, cfg, src: new ReadonlySource(cfg.folders), storage, db };
  const jobs = new JobManager(deps);
  const scraper = new TitleScraper({ ...deps, r18: f.r18, photos: async () => undefined });
  const headset = new HeadsetServer({ cfg, db, src: deps.src, storage }, '127.0.0.1');
  const subtitles = new SubtitleQueue({ ...deps, jobs, tools: f.subtitleTools });
  const app = createApp({
    ...deps,
    jobs,
    scraper,
    r18: f.r18,
    headset,
    subtitles,
    launch: f.launch,
    defaultPlayer: async () => null,
  });
  return { cfg, app, db, storage, src: deps.src, jobs, scraper, headset, subtitles };
};

beforeEach(async () => {
  f = await fixtureLibrary();
  // From here on the app under test has the database to itself.
  f.deps.db.close();
  libraryBefore = snapshot(f.lib);
  const home = path.join(f.tmp, 'app');
  mkdirSync(home);
  configFile = path.join(home, 'jav-vr.config.json');
  writeFileSync(
    configFile,
    JSON.stringify({
      note: 'kept',
      // Everything in a test is on one drive.
      libraryRoots: [{ path: f.lib, name: '', skip: ['non'], sameDrive: true }],
      dataDir: '../data',
      videoExtensions: ['.mp4'],
    }),
  );
  second = path.join(f.tmp, 'Flat');
  mkdirSync(path.join(second, 'A/ABC-123'), { recursive: true });
  writeFileSync(path.join(second, 'A/ABC-123/ABC-123.mp4'), Buffer.alloc(6000, 1));
  writeFileSync(path.join(second, 'DSVR-150.mp4'), Buffer.alloc(6001, 1));
  runtime = new Runtime({ configFile, appDir: home, load: () => loadConfig(configFile), build });
  closed = false;
});
afterEach(async () => {
  if (!closed) await runtime.close();
  // Whatever a test did, the library is exactly as it was.
  expect(snapshot(f.lib)).toEqual(libraryBefore);
  f.dispose();
});

const reopened = () => {
  const cfg = loadConfig(configFile);
  return new AppStorage(cfg.dataDir, cfg.folders, { requireSeparateVolume: false });
};

const add = (over: object = {}) =>
  api('/api/folders/add', { path: second, type: 'auto', sameDrive: true, ...over });

describe('adding a folder', () => {
  it('checks it first, then lists its titles beside the others', async () => {
    const before = await ids();
    expect(await json('/api/folders/check', { path: ` "${second}" ` })).toMatchObject({
      path: second,
      videos: 2,
      more: false,
      sameDrive: true,
    });
    const flat = snapshot(second);
    expect((await add({ type: 'nonvr' })).status).toBe(200);
    await updated();
    // DSVR-150 is VR, so it isn't listed.
    expect(await ids()).toEqual([...before, 'ABC-123'].sort());
    const abc = (await titles()).find((t) => t.id === 'ABC-123');
    expect(abc).toMatchObject({ shelf: 'Flat/A', vr: false });
    expect(snapshot(second)).toEqual(flat);
    // Kept in the config file, and nothing else in it changed.
    expect(saved()).toMatchObject({
      note: 'kept',
      dataDir: '../data',
      libraryRoots: [
        { path: f.lib, name: '', skip: ['non'] },
        { path: second, name: 'Flat', type: 'nonvr', sameDrive: true },
      ],
    });
    const s = await json<SettingsInfo>('/api/settings');
    expect(s.folders.map((x) => [x.path, x.videos, x.titles])).toEqual([
      [f.lib, 4, 2],
      [second, 1, 1],
    ]);
  });

  it('refuses folders that overlap, do not exist or are not local', async () => {
    const check = (p: unknown) => refusal('/api/folders/check', { path: p });
    expect(await check(f.lib)).toBe('This folder is already in the list.');
    const isWin = process.platform === 'win32';
    if (isWin) {
      expect(await check(f.lib.toUpperCase())).toBe('This folder is already in the list.');
    }
    expect(await check(path.join(f.lib, 'sett'))).toMatch(/^This folder is inside .*lib, which/);
    expect(await check(f.tmp)).toMatch(/lib is inside this folder/);
    expect(await check(path.join(f.tmp, 'data'))).toMatch(/inside JavVault’s own data/);
    expect(await check(path.join(f.tmp, 'data', 'covers'))).toMatch(/inside JavVault’s own data/);
    expect(await check(path.join(f.tmp, 'app'))).toMatch(/installed in this folder/);
    expect(await check(path.join(f.tmp, 'nope'))).toBe('This folder doesn’t exist.');
    // Network folders are fine, but not a detour to this PC.
    for (const own of isWin ? ['localhost', '127.0.0.1', os.hostname(), '?', '.'] : []) {
      expect(await check(`\\\\${own}\\c$\\x`), own).toMatch(/on this PC/);
    }
    if (isWin) {
      expect(await check('\\\\nas')).toMatch(/shared folder as well/);
      expect(await check('\\\\no-such-nas.invalid\\data')).toMatch(/can’t reach this folder/);
    }
    expect(await check('Videos')).toMatch(/full path/);
    expect(await check('')).toMatch(/Type a folder/);
    expect(await check(null)).toMatch(/Type a folder/);
    // Another name for the library is still the library.
    const alias = path.join(f.tmp, 'alias');
    symlinkSync(f.lib, alias, 'junction');
    expect(await check(alias)).toBe('This folder is already in the list.');
    rmSync(alias);
    expect(saved().libraryRoots).toHaveLength(1);
  });

  it('asks for agreement on the drive of the data', async () => {
    expect(await refusal('/api/folders/add', { path: second, type: 'auto' })).toMatch(
      /I understand/,
    );
    expect(await refusal('/api/folders/add', { path: second, type: 'x', sameDrive: true })).toMatch(
      /Choose what/,
    );
  });

  it('asks for agreement when only the program is on that drive', async () => {
    drives.dataElsewhere = true;
    try {
      const before = readFileSync(configFile, 'utf8');
      expect(await json('/api/folders/check', { path: second })).toMatchObject({
        sameDrive: false,
        appOnDrive: true,
      });
      expect(await refusal('/api/folders/add', { path: second, type: 'auto' })).toMatch(
        /drive of JavVault itself.*I understand/,
      );
      expect(readFileSync(configFile, 'utf8')).toBe(before);
      expect((await add()).status).toBe(200);
      await updated();
    } finally {
      drives.dataElsewhere = false;
    }
  });

  it('stays open when the config file cannot be put back', async () => {
    const opts = (runtime as unknown as { opts: { build: typeof build } }).opts;
    let fail = true;
    opts.build = (cfg) => {
      if (fail) {
        fail = false;
        mkdirSync(`${configFile}.tmp`); // nothing can be saved in its place now
        throw new Error('no luck');
      }
      return build(cfg);
    };
    const res = await add();
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /^no luck The change is still in jav-vr\.config\.json/,
    );
    // It goes on with the folders it had.
    expect(await ids()).toEqual(['DSVR-101', 'SAVR-271']);
    expect(runtime.parts.cfg.folders).toHaveLength(1);
  });

  it('waits for a running update', async () => {
    runtime.parts.jobs.startSync();
    const res = await add();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/An update is running/);
    await updated();
    expect(saved().libraryRoots).toHaveLength(1);
  });

  it('needs the custom header, like every other action', async () => {
    const res = await runtime.app.request('http://127.0.0.1/api/folders/add', {
      method: 'POST',
      body: '{}',
    });
    expect(res.status).toBe(403);
    const evil = await runtime.app.request('http://127.0.0.1/api/data/move', {
      headers: { host: 'evil.example' },
    });
    expect(evil.status).toBe(403);
  });

  it('says so when even going back fails', async () => {
    const opts = (runtime as unknown as { opts: { build: typeof build } }).opts;
    opts.build = () => {
      throw new Error('no luck');
    };
    expect((await add()).status).toBe(500);
    for (const url of ['/api/titles', '/api/status']) {
      const res = await api(url);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toMatch(/started again.*no luck/);
    }
    expect((await add()).status).toBe(503);
  });

  it('refuses when the list changed during a long check', async () => {
    const first = add();
    const change = api('/api/folders/change', { path: f.lib, type: 'vr' });
    const statuses = [(await first).status, (await change).status].sort();
    expect(statuses[0]).toBe(200);
    expect([200, 409]).toContain(statuses[1]);
    await updated();
    expect((await api('/api/titles')).status).toBe(200);
  });

  it('goes back to how it was when starting again fails', async () => {
    const before = readFileSync(configFile, 'utf8');
    const opts = (runtime as unknown as { opts: { build: typeof build } }).opts;
    let fail = true;
    opts.build = (cfg) => {
      if (fail) {
        fail = false;
        throw new Error('no luck');
      }
      return build(cfg);
    };
    expect((await add()).status).toBe(500);
    expect(readFileSync(configFile, 'utf8')).toBe(before);
    expect(await ids()).toEqual(['DSVR-101', 'SAVR-271']);
  });
});

describe('date added', () => {
  it('is the day a title was put on the drive, also for a library scanned before that was known', async () => {
    await runtime.close();
    const db = openDb(reopened());
    db.exec('UPDATE files SET added_ms = NULL');
    db.close();
    runtime = new Runtime({
      configFile,
      appDir: path.dirname(configFile),
      load: () => loadConfig(configFile),
      build,
    });
    const born = (rel: string) => Math.round(statSync(path.join(f.lib, rel)).birthtimeMs);
    await vi.waitFor(async () =>
      expect((await titles()).find((t) => t.id === 'DSVR-101')?.added).toBe(
        born('sett/JAV/DSVR-101/DSVR-101.mp4'),
      ),
    );
    // The first part counts: one that comes later doesn't make the title new again.
    const savr = () => titles().then((all) => all.find((t) => t.id === 'SAVR-271')?.added);
    const first = born('sett/GAL/Alice/SAVR-271/SAVR-271-1.mp4');
    expect(await savr()).toBe(first);
    writeFileSync(path.join(second, 'SAVR-271-9.mp4'), Buffer.alloc(6002, 1));
    await add();
    await updated();
    expect(await savr()).toBe(first);
  });
});

describe('changing and removing folders', () => {
  it('changes what a folder is, at once', async () => {
    const revision = async () => (await json<{ revision: string }>('/api/status')).revision;
    const before = await revision();
    expect((await titles()).every((t) => t.vr)).toBe(true);
    await api('/api/folders/change', { path: f.lib, type: 'nonvr' });
    expect((await titles()).every((t) => !t.vr)).toBe(true);
    expect(await revision()).not.toBe(before);
    // The user's own choice for one title still wins.
    await api('/api/titles/SAVR-271/vr', { choice: 'vr' });
    expect((await titles()).filter((t) => t.vr).map((t) => t.id)).toEqual(['SAVR-271']);
    expect(await json('/api/titles/SAVR-271')).toMatchObject({ vr: true, vrReason: 'choice' });
    await api('/api/titles/SAVR-271/vr', { choice: null });
    expect((await titles()).some((t) => t.vr)).toBe(false);
    expect((await api('/api/titles/SAVR-271/vr', { choice: 'x' })).status).toBe(400);
  });

  it('ignores videos without an ID when asked, from the start or later', async () => {
    writeFileSync(path.join(second, 'Some series S01E01.mp4'), Buffer.alloc(6003, 1));
    mkdirSync(path.join(second, 'SAVR-300'));
    writeFileSync(path.join(second, 'SAVR-300', 'part one.mp4'), Buffer.alloc(6004, 1));
    const known = () =>
      (runtime.parts.db.prepare('SELECT rel FROM files ORDER BY rel').all() as { rel: string }[])
        .map((r) => r.rel)
        .filter((r) => r.startsWith('Flat/'));
    const review = async () => (await json<{ review: number }>('/api/status')).review;
    expect(await json('/api/folders/check', { path: second })).toMatchObject({
      videos: 4,
      withId: 3,
    });
    const before = await review();
    expect((await add({ onlyIds: true })).status).toBe(200);
    await updated();
    // The ID can be in the folder's name too.
    const withId = [
      'Flat/A/ABC-123/ABC-123.mp4',
      'Flat/DSVR-150.mp4',
      'Flat/SAVR-300/part one.mp4',
    ];
    expect(known()).toEqual(withId);
    expect(await review()).toBe(before);
    expect(saved().libraryRoots).toMatchObject([{}, { path: second, onlyIds: true }]);
    // The other folder is as it was.
    expect((await json<SettingsInfo>('/api/settings')).folders.map((x) => x.onlyIds)).toEqual([
      false,
      true,
    ]);

    const change = async (onlyIds: boolean) => {
      await api('/api/folders/change', { path: second, onlyIds });
      await updated();
    };
    // More than the number that may go without a question.
    for (let i = 0; i < 14; i++) {
      writeFileSync(
        path.join(second, `Episode ${'abcdefghijklmn'[i]}.mp4`),
        Buffer.alloc(7000 + i),
      );
    }
    await change(false);
    expect(known()).toHaveLength(withId.length + 15);
    await change(true);
    expect(known()).toEqual(withId);
    expect(runtime.parts.jobs.get()).toMatchObject({ refused: null, error: null });
    expect(await review()).toBe(before);
  });

  it('changes a folder while an update is running, and starts that again', async () => {
    await add();
    expect(runtime.parts.jobs.get().running).toBe('sync');
    const first = runtime.parts.jobs;
    // Not possible: the update goes on.
    expect((await api('/api/folders/change', { path: second, type: 'x' })).status).toBe(400);
    expect(first.get().stopping).toBe(false);
    expect((await api('/api/folders/change', { path: second, onlyIds: true })).status).toBe(200);
    expect(runtime.parts.jobs).not.toBe(first);
    expect(saved().libraryRoots).toMatchObject([{}, { path: second, onlyIds: true }]);
    await updated();
    expect(await ids()).toContain('ABC-123');
    expect(runtime.parts.jobs.get().error).toBeNull();
  });

  it('goes on with the update it stopped when the change turns out not to be possible', async () => {
    const { jobs } = runtime.parts;
    jobs.startSync();
    const start = vi.spyOn(jobs, 'startSync');
    byHand();
    expect(await refusal('/api/folders/change', { path: f.lib, type: 'vr' })).toMatch(
      /changed outside the app/,
    );
    expect(start).toHaveBeenCalledTimes(1);
    expect(jobs.get().running).toBe('sync');
    await updated();
  });

  it('leaves VR titles out of a non-VR folder, but not the same title elsewhere', async () => {
    const put = (rel: string, n: number) => {
      mkdirSync(path.dirname(path.join(second, rel)), { recursive: true });
      writeFileSync(path.join(second, rel), Buffer.alloc(n, 1));
    };
    put('SAVR-271/SAVR-271.mp4', 6101); // also in the first folder
    put('VRKM-9/vrkm00009.mp4', 6102); // a label DMM calls VR
    put('AQUBL-014/aqubl00014_1_8k.mp4', 6103);
    put('GOPJ-274 (VR)/GOPJ-274-A.mp4', 6104);
    put('SSNI-180/SSNI-180.mp4', 6105); // 180 is its number
    put('VRTM-5/VRTM-005.mp4', 6106); // not VR, whatever it looks like
    // The user confirmed this one's ID, here and so for its copy too.
    put('pxv-248/pxvr00248_1.mp4', 6107);
    const { db } = runtime.parts;
    db.prepare("UPDATE titles SET label = 'VRKM', scrape_status = 'scraped' WHERE key = ?").run(
      'DSVR-101',
    );
    db.prepare("INSERT INTO genres (id, name_en) VALUES (990, 'VR Exclusive')").run();
    db.prepare("INSERT INTO title_genres (title_key, genre_id) VALUES ('DSVR-101', 990)").run();
    const inSecond = () =>
      (
        runtime.parts.db
          .prepare(
            `SELECT f.rel FROM files f JOIN titles t ON t.key = f.title_key
             WHERE t.missing = 0 AND f.rel LIKE 'Flat/%' ORDER BY f.rel`,
          )
          .all() as { rel: string }[]
      ).map((r) => r.rel);
    // The scan writes the label again, so look at what the filter says before it.
    const out = vrLeftOut(db, [
      ...runtime.parts.cfg.folders,
      { path: second, name: 'Flat', type: 'nonvr', skip: [], sameDrive: false },
    ]);
    expect(out(path.join(second, 'VRKM-9', 'vrkm00009.mp4'))).toBe(true);
    expect(out(path.join(second, 'VRTM-5', 'VRTM-005.mp4'))).toBe(false);
    expect(out(path.join(f.lib, 'SAVR-271.mp4'))).toBe(false);

    rmSync(path.join(second, 'VRKM-9'), { recursive: true });
    const copy = path.join(second, 'pxv-248', 'pxvr00248_1.mp4');
    const { size, mtimeMs } = statSync(copy);
    db.prepare(
      `INSERT INTO identities (path, size, mtime_ms, kind, key, dvd_id, label, number, updated_at)
       VALUES (?, ?, ?, 'jav', 'PXVR-248', 'PXVR-248', 'PXVR', 248, 1)`,
    ).run(copy, size, Math.round(mtimeMs));
    await add({ type: 'nonvr', onlyIds: true });
    await updated();
    const seen = inSecond();
    for (const kept of ['ABC-123.mp4', 'SSNI-180.mp4', 'VRTM-005.mp4']) {
      expect(seen.some((r) => r.endsWith(kept))).toBe(true);
    }
    expect(seen.filter((r) => /SAVR|DSVR|aqubl|GOPJ|PXVR/i.test(r))).toEqual([]);
    expect(await ids()).toContain('SAVR-271');

    // Another type lists them; back to non-VR leaves them out again, without a question.
    await api('/api/folders/change', { path: second, type: 'auto' });
    await updated();
    expect(inSecond().some((r) => r.endsWith('GOPJ-274-A.mp4'))).toBe(true);
    await api('/api/folders/change', { path: second, type: 'nonvr' });
    await updated();
    expect(inSecond()).toEqual(seen);
    expect(runtime.parts.jobs.get()).toMatchObject({ refused: null, error: null });
  });

  it('keeps what the user said about a video without an ID', async () => {
    writeFileSync(path.join(second, 'clip.mp4'), Buffer.alloc(6003, 1));
    await add();
    await updated();
    const { items } = await json<{ items: { id: string; file: string }[] }>('/api/review');
    const clip = items.find((i) => i.file === 'clip.mp4');
    await api(`/api/titles/${clip?.id}/identity`, { dvdId: 'SAVR-555' });
    await runtime.parts.scraper.idle();
    await api('/api/folders/change', { path: second, onlyIds: true });
    await updated();
    expect(await ids()).toContain('SAVR-555');
  });

  it('leaves folders out from the moment a folder is added', async () => {
    expect(
      await json('/api/folders/skip', { folder: second, path: path.join(second, 'A') }),
    ).toEqual({ skip: 'A' });
    await refusal('/api/folders/skip', { folder: second, path: 'nope' });
    await refusal('/api/folders/skip', { folder: second, path: second });
    for (const skip of [['..'], [f.lib], ['nope'], [''], 'A']) {
      expect((await add({ skip })).status).toBe(400);
    }
    expect(runtime.parts.cfg.folders).toHaveLength(1);
    expect((await add({ skip: ['A', path.join(second, 'A')] })).status).toBe(200);
    expect(saved().libraryRoots).toMatchObject([{}, { path: second, skip: ['A'] }]);
    await updated();
    const seen = await ids();
    expect(seen).toContain('DSVR-150');
    expect(seen).not.toContain('ABC-123');
  });

  it('skips folders inside it', async () => {
    await api('/api/folders/change', { path: f.lib, skip: ['non', path.join('sett', 'GAL')] });
    await updated();
    expect(await ids()).toEqual(['DSVR-101']);
    const { videos } = await json<{ videos: UnlistedVideo[] }>('/api/unlisted');
    expect(videos.map((v) => v.name)).toEqual([
      'holiday clip.mp4',
      'SAVR-271-1.mp4',
      'SAVR-271-2.mp4',
    ]);
    expect((await json<{ review: number }>('/api/status')).review).toBe(0);
    await api('/api/folders/change', { path: f.lib, skip: [] });
    await updated();
    expect(await ids()).toEqual(['DSVR-101', 'SAVR-271']);
    // The clip without an ID needs a decision now.
    expect((await json<{ review: number }>('/api/status')).review).toBe(1);
    for (const skip of [['..'], ['C:\\Windows'], ['nope'], ['']]) {
      await refusal('/api/folders/change', { path: f.lib, skip });
    }
  });

  it('leaves a folder from the environment alone: it can only be taken out there', async () => {
    await runtime.close();
    vi.stubEnv('JAVVR_LIBRARY_ROOTS', second);
    try {
      runtime = new Runtime({
        configFile,
        appDir: path.dirname(configFile),
        load: () => loadConfig(configFile),
        build,
      });
      runtime.parts.jobs.startSync();
      await updated();
      const before = await ids();
      expect(before).toContain('ABC-123');
      expect(await refusal('/api/folders/remove', { path: second })).toMatch(/JAVVR_LIBRARY_ROOTS/);
      expect(await refusal('/api/folders/change', { path: second, type: 'vr' })).toMatch(
        /can’t be changed here/,
      );
      expect(await ids()).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('forgets a removed folder, and never touches it', async () => {
    // One title with a part in both folders.
    writeFileSync(path.join(second, 'SAVR-271-9.mp4'), Buffer.alloc(6002, 1));
    await add();
    await updated();
    const covers = () => readdirSync(path.join(f.tmp, 'data/covers')).sort();
    expect(covers()).toContain('ABC-123');
    const savr = () =>
      json<{ parts: number; folders: string[]; files: unknown[] }>('/api/titles/SAVR-271');
    expect((await savr()).files).toHaveLength(3);
    const flat = snapshot(second);

    expect((await api('/api/folders/remove', { path: second })).status).toBe(200);
    expect(await ids()).toEqual(['DSVR-101', 'SAVR-271']);
    expect(await savr()).toMatchObject({ parts: 2, folders: ['sett/GAL/Alice/SAVR-271'] });
    expect(covers()).toEqual(['DSVR-101', 'SAVR-271']);
    expect(snapshot(second)).toEqual(flat);
    expect(saved().libraryRoots).toHaveLength(1);

    expect(await refusal('/api/folders/remove', { path: second })).toMatch(/isn’t in the list/);
    expect(await refusal('/api/folders/remove', { path: f.lib })).toMatch(/only folder/);
  });

  it('lists drives and folders for the picker', async () => {
    const top = await json<{ path: string | null; folders: { path: string }[] }>(
      '/api/folders/list',
      { path: null },
    );
    const paths = top.folders.map((d) => d.path);
    if (process.platform === 'win32') expect(paths).toContain(path.parse(f.tmp).root);
    else {
      expect(top.path).toBe('/');
      expect(paths).not.toContain('/proc');
    }
    const here = await json<{ parent: string; folders: { name: string }[] }>('/api/folders/list', {
      path: f.tmp,
    });
    expect(here.parent).toBe(path.dirname(f.tmp));
    expect(here.folders.map((x) => x.name)).toEqual(['app', 'data', 'Flat', 'lib']);
    await refusal('/api/folders/list', { path: path.join(f.tmp, 'nope') });
  });
});

describe('moving the data folder', () => {
  const to = () => path.join(f.tmp, 'new place', 'jav-data');
  const finished = async () => {
    await runtime.idle();
    return json<MoveState>('/api/data/move');
  };

  it('copies, checks, switches over and then deletes the old folder', async () => {
    const old = path.join(f.tmp, 'data');
    writeFileSync(path.join(old, 'some.log'), 'mine');
    await api('/api/titles/SAVR-271/vr', { choice: 'nonvr' });
    const before = await titles();
    const files = (readdirSync(old, { recursive: true }) as string[]).length;
    const check = await json<{ files: number; bytes: number }>('/api/data/check', { path: to() });
    expect(check.bytes).toBeGreaterThan(1000);
    expect(existsSync(to())).toBe(false); // checking makes nothing

    const res = await api('/api/data/move', { path: to() });
    expect(res.status).toBe(202);
    expect((await api('/api/titles')).status).toBe(503);
    expect((await api('/api/data/move', { path: to() })).status).toBe(409);
    expect(await finished()).toMatchObject({ state: 'done', error: null, left: [], to: to() });

    expect(existsSync(old)).toBe(false);
    expect(files).toBeGreaterThan(20);
    expect(readFileSync(path.join(to(), 'some.log'), 'utf8')).toBe('mine');
    expect(saved()).toMatchObject({ dataDir: to(), note: 'kept' });
    expect(await titles()).toEqual(before);
    expect((await json<SettingsInfo>('/api/settings')).dataDir).toBe(to());
    const cover = before[0]?.cover?.small as string;
    expect((await api(cover)).headers.get('content-type')).toBe('image/webp');
    // Changes go to the new folder.
    await api('/api/settings', { framesPerPart: 6 });
    expect(existsSync(path.join(to(), 'settings.json'))).toBe(true);
    expect(existsSync(old)).toBe(false);
  });

  it('refuses places that are not safe or not empty', async () => {
    const check = (p: string) => refusal('/api/data/check', { path: p });
    expect(await check(path.join(f.lib, 'data'))).toMatch(/overlaps your library folder/);
    expect(await check(path.join(f.tmp, 'data'))).toBe('The data is already there.');
    expect(await check(path.join(f.tmp, 'data', 'x'))).toMatch(/can’t be inside/);
    expect(await check(f.tmp)).toMatch(/can’t be inside/);
    expect(await check(second)).toMatch(/isn’t empty/);
    expect(await check(path.parse(f.tmp).root)).toMatch(/not a whole drive/);
    expect(await check('\\\\localhost\\c$\\x')).toMatch(/on this PC/);
    expect(await check('\\\\nas\\data')).toMatch(/Network folders can’t hold/);
    const { cfg } = runtime.parts;
    const appDir = path.join(f.tmp, 'app');
    expect(() => checkDestination(to(), cfg, appDir, () => 10)).toThrow(/Not enough room/);
    // The build empties folders in there; only the default place is fine.
    expect(await check(path.join(appDir, 'web/dist/x'))).toMatch(/program folder/);
    expect(checkDestination(path.join(appDir, 'data'), cfg, appDir).files).toBeGreaterThan(5);
    // A drive that holds a library folder stays off limits, unless the user allowed that one.
    const strict = { ...cfg, folders: cfg.folders.map((x) => ({ ...x, sameDrive: false })) };
    expect(() => checkDestination(to(), strict, appDir)).toThrow(/never writes there/);
    // Junctions into the library too.
    const alias = path.join(f.tmp, 'alias');
    symlinkSync(f.lib, alias, 'junction');
    expect(await check(path.join(alias, 'data'))).toMatch(/overlaps your library folder/);
    rmSync(alias);
  });

  it('keeps using the old folder when a copy is wrong', async () => {
    const old = path.join(f.tmp, 'data');
    const before = await ids();
    // Something writes to the data folder during the move.
    const copied = vi.fn();
    const watch = setInterval(() => {
      if (existsSync(to()) && !copied.mock.calls.length) {
        copied();
        writeFileSync(path.join(old, 'intruder.txt'), 'x');
      }
    }, 1);
    await api('/api/data/move', { path: to() });
    const end = await finished();
    clearInterval(watch);
    expect(copied).toHaveBeenCalled();
    expect(end).toMatchObject({ state: 'failed' });
    expect(end.error).toMatch(/didn’t match after copying \(intruder\.txt\)/);
    expect(await ids()).toEqual(before);
    expect(saved().dataDir).toBe('../data');
    expect(existsSync(path.join(old, 'library.db'))).toBe(true);
    // The unfinished copy is cleaned up, so trying again works.
    expect(existsSync(to())).toBe(false);
    await api('/api/data/move', { path: to() });
    expect(await finished()).toMatchObject({ state: 'done' });
  });

  it('goes back when the app cannot start on the copy', async () => {
    const opts = (runtime as unknown as { opts: { build: typeof build } }).opts;
    opts.build = (cfg) => {
      if (cfg.dataDir === to()) throw new Error('no luck');
      return build(cfg);
    };
    await api('/api/data/move', { path: to() });
    const end = await finished();
    expect(end.error).toMatch(/^no luck The copy in .* was left there/);
    expect(await ids()).toEqual(['DSVR-101', 'SAVR-271']);
    expect(loadConfig(configFile).dataDir).toBe(path.join(f.tmp, 'data'));
    expect(existsSync(path.join(f.tmp, 'data/library.db'))).toBe(true);
  });

  it('only deletes what was copied and has not changed', async () => {
    await runtime.close();
    closed = true;
    const from = path.join(f.tmp, 'data');
    const files = await copyData(from, to(), []);
    writeFileSync(path.join(from, 'settings.json'), '{}'); // new since the copy
    const cover = files.find((x) => x.rel.startsWith('covers')) as (typeof files)[0];
    writeFileSync(path.join(from, cover.rel), 'changed');
    const frame = files.find((x) => x.rel.startsWith('frames')) as (typeof files)[0];
    renameSync(path.join(to(), frame.rel), path.join(to(), 'elsewhere')); // the copy is gone
    const left = await deleteOldData(from, to(), files, []);
    expect(left.sort()).toEqual([cover.rel, frame.rel, 'settings.json'].sort());
    expect(existsSync(path.join(from, 'library.db'))).toBe(false);
    const { folders } = loadConfig(configFile);
    const inside = path.join(f.lib, 'sett');
    await expect(deleteOldData(inside, to(), [], folders)).rejects.toBeInstanceOf(UnsafeWriteError);
    await expect(deleteOldData(f.tmp, to(), [], [])).rejects.toBeInstanceOf(UnsafeWriteError);
  });

  it('says no while a library folder is away: its drive may be the new place', async () => {
    const away = path.join(f.tmp, 'F-lib');
    renameSync(f.lib, away);
    try {
      expect(await refusal('/api/data/check', { path: path.join(away, 'sett/x') })).toMatch(
        /isn’t available right now/,
      );
      expect((await api('/api/data/move', { path: path.join(away, 'sett/x') })).status).toBe(400);
      expect(existsSync(path.join(away, 'sett/x'))).toBe(false);
    } finally {
      renameSync(away, f.lib);
    }
  });

  it('looks again right before writing, also through links', async () => {
    const { folders } = runtime.parts.cfg;
    const from = path.join(f.tmp, 'data');
    // Since the check, the new place turned into a link to the library.
    const link = path.join(f.tmp, 'link');
    symlinkSync(path.join(f.lib, 'sett'), link, 'junction');
    mkdirSync(path.join(f.tmp, 'empty'));
    await expect(copyData(from, path.join(link, 'x'), folders)).rejects.toThrow(/overlaps/);
    await expect(copyData(from, link, folders)).rejects.toThrow(/overlaps/);
    // Without the user's word for it, the whole drive is off limits here too.
    const strict = folders.map((x) => ({ ...x, sameDrive: false }));
    await expect(copyData(from, to(), strict)).rejects.toThrow(/never writes there/);
    expect(existsSync(to())).toBe(false);
    rmSync(link);
  });

  it('notices a file that appears or changes during the copy', async () => {
    const from = path.join(f.tmp, 'data');
    await runtime.close();
    closed = true;
    let once = true;
    await expect(
      copyData(from, to(), [], (step) => {
        if (step === 'copy' && once) writeFileSync(path.join(from, 'late.txt'), 'x');
        once = false;
      }),
    ).rejects.toThrow(/1 file didn’t match.*late\.txt/);
    await expect(
      copyData(from, to(), [], (step) => {
        if (step === 'check') writeFileSync(path.join(from, 'late.txt'), 'changed');
      }),
    ).rejects.toThrow(/late\.txt/);
    expect(existsSync(to())).toBe(false);
    expect(existsSync(path.join(from, 'library.db'))).toBe(true);
  });

  it('stops nothing for a place it refuses', async () => {
    const halt = vi.spyOn(runtime.parts.subtitles, 'halt');
    expect((await api('/api/data/move', { path: second })).status).toBe(400);
    runtime.parts.jobs.startSync();
    expect((await api('/api/data/move', { path: to() })).status).toBe(409);
    expect(halt).not.toHaveBeenCalled();
    halt.mockRestore();
    await updated();
  });

  it('leaves no copy behind when the config file can’t be changed', async () => {
    byHand();
    await api('/api/data/move', { path: to() });
    expect(await finished()).toMatchObject({
      state: 'failed',
      error: expect.stringMatching(/changed outside the app/),
    });
    expect(existsSync(to())).toBe(false);
    expect(await ids()).toEqual(['DSVR-101', 'SAVR-271']);
  });

  it.each([
    ['before it used the new folder', false],
    ['before it deleted the old one', true],
  ])('says so once when JavVault was closed %s', async (_, switched) => {
    const data = path.join(f.tmp, 'data');
    const start = () => {
      runtime = new Runtime({
        configFile,
        appDir: path.join(f.tmp, 'app'),
        load: () => loadConfig(configFile),
        build,
      });
    };
    await runtime.close();
    const [from, dest] = switched ? [to(), data] : [data, to()];
    writeFileSync(path.join(data, 'moving.json'), JSON.stringify({ from, to: dest }));
    start();
    await vi.waitFor(async () => {
      const move = await json<MoveState>('/api/data/move');
      expect(move).toMatchObject({ state: switched ? 'done' : 'failed', from, to: dest });
      if (switched) expect(move.left).toHaveLength(1);
      else expect(move.error).toContain(`What was copied to ${to()} can be deleted`);
    });
    await vi.waitFor(() =>
      expect(readFileSync(path.join(data, 'moving.json'), 'utf8')).toBe('null'),
    );
    await runtime.close();
    start();
    await new Promise((r) => setTimeout(r, 50));
    expect(await json('/api/data/move')).toBeNull();
  });

  it('keeps a slow request from bringing the old folder back', async () => {
    const { storage } = runtime.parts;
    await api('/api/data/move', { path: to() });
    expect((await finished()).state).toBe('done');
    await expect(storage.writeFile('covers/x/late.jpg', 'x')).rejects.toThrow(/being moved/);
    expect(existsSync(path.join(f.tmp, 'data'))).toBe(false);
  });

  it('never writes over a file that is already there', async () => {
    mkdirSync(to(), { recursive: true });
    writeFileSync(path.join(to(), 'library.db'), 'someone else’s');
    await expect(copyData(path.join(f.tmp, 'data'), to(), [])).rejects.toThrow(/EEXIST/);
    expect(readFileSync(path.join(to(), 'library.db'), 'utf8')).toBe('someone else’s');
    expect(readdirSync(to())).toEqual(['library.db']);
  });
});

describe('the config file', () => {
  it('is the only file outside the data folder that can be written', () => {
    const cfg = loadConfig(configFile);
    const other = path.join(f.tmp, 'app', 'other.json');
    writeFileSync(other, '{}');
    expect(() => updateConfigFile(other, cfg, { dataDir: 'x' })).toThrow(UnsafeWriteError);
    expect(() => restoreConfigFile(other, cfg)).toThrow(UnsafeWriteError);
    // Not even that one, when it is in a library folder.
    const home = { ...(cfg.folders[0] as AppConfig['folders'][0]), path: path.join(f.tmp, 'app') };
    expect(() => updateConfigFile(configFile, { ...cfg, folders: [home] }, {})).toThrow(
      /inside a library/,
    );
    expect(() => updateConfigFile(configFile, cfg, { folders: [home] })).toThrow(/inside a lib/);
    expect(readFileSync(other, 'utf8')).toBe('{}');
  });

  it('is not overwritten when somebody else changed it', async () => {
    const other = saved();
    (other.libraryRoots as unknown[]).push(second);
    writeFileSync(configFile, JSON.stringify(other));
    expect(await refusal('/api/folders/change', { path: f.lib, type: 'vr' })).toMatch(
      /changed outside the app/,
    );
    expect(saved().libraryRoots).toHaveLength(2);
    expect(await ids()).toEqual(['DSVR-101', 'SAVR-271']); // and everything still works
  });

  it('turns the old way of writing it into the new one', () => {
    writeFileSync(
      configFile,
      JSON.stringify({ libraryRoots: [f.lib], otherShelves: ['non', 'sett\\X\\'], dataDir: 'd' }),
    );
    const cfg = loadConfig(configFile);
    expect(cfg.folders).toEqual([
      { path: f.lib, name: '', type: 'auto', skip: ['non', 'sett/X'], sameDrive: false },
    ]);
    updateConfigFile(configFile, cfg, { folders: cfg.folders });
    expect(saved().otherShelves).toBeUndefined();
    expect(loadConfig(configFile).folders).toEqual(cfg.folders);
    expect(JSON.parse(readFileSync(`${configFile}.bak`, 'utf8')).otherShelves).toHaveLength(2);
  });

  it('does not save folders that come from the environment', () => {
    const prev = process.env.JAVVR_LIBRARY_ROOTS;
    process.env.JAVVR_LIBRARY_ROOTS = second;
    try {
      const cfg = loadConfig(configFile);
      expect(cfg.folders).toHaveLength(2);
      updateConfigFile(configFile, cfg, { folders: cfg.folders });
      expect(saved().libraryRoots).toHaveLength(1);
    } finally {
      if (prev === undefined) delete process.env.JAVVR_LIBRARY_ROOTS;
      else process.env.JAVVR_LIBRARY_ROOTS = prev;
    }
  });
});

describe('helpers', () => {
  it.runIf(process.platform === 'win32')('names folders so nothing is mixed up', () => {
    expect(folderName('D:\\JAV', ['sett', 'jav'])).toBe('JAV 2');
    expect(folderName('D:\\', [''])).toBe('D');
    const folder = { path: 'D:\\', name: '', type: 'auto', skip: [], sameDrive: false } as const;
    expect(folderOf([{ ...folder, skip: [] }], 'D:\\x\\a.mp4')).toBeDefined();
    expect(folderOf([{ ...folder, path: 'D:\\x', skip: [] }], 'D:\\xy\\a.mp4')).toBeUndefined();
  });

  it('stops counting a very big folder', async () => {
    const cfg = { folders: [], dataDir: path.join(f.tmp, 'data'), videoExtensions: ['.mp4'] };
    const limits = { videos: 1, ms: 5000 };
    expect(await checkFolder(second, cfg, configFile, limits)).toMatchObject({
      videos: 1,
      more: true,
    });
  });
});
