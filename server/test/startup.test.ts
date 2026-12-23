/** The first start: choosing the title folder and the data folder, through the real API. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db/db.js';
import type { TitleCard } from '../src/db/library-repo.js';
import { AppStorage } from '../src/fs/app-storage.js';
import { type AppConfig, loadConfig } from '../src/fs/config.js';
import { ReadonlySource } from '../src/fs/readonly-source.js';
import { createApp } from '../src/server/app.js';
import { HeadsetServer } from '../src/server/headset.js';
import { JobManager } from '../src/server/jobs.js';
import type { Parts } from '../src/server/runtime.js';
import { TitleScraper } from '../src/server/scraper.js';
import { type SetupDataCheck, Startup } from '../src/server/startup.js';
import { SubtitleQueue } from '../src/server/subtitle-queue.js';
import { fixtureLibrary } from './fixture-library.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let home: string;
let configFile: string;
let startup: Startup;
let built: number;
let before: unknown;

const snapshot = (dir: string) =>
  (readdirSync(dir, { recursive: true }) as string[]).sort().map((p) => {
    const s = statSync(path.join(dir, p));
    return [p, s.isFile() ? s.mtimeMs : 0, s.isFile() ? s.size : 0];
  });

const build = (cfg: AppConfig): Parts => {
  built++;
  cfg.headsetPort = 0;
  const storage = new AppStorage(cfg.dataDir, cfg.folders);
  const db = openDb(storage);
  const deps = { ...f.deps, cfg, src: new ReadonlySource(cfg.folders), storage, db };
  const jobs = new JobManager(deps);
  const scraper = new TitleScraper({ ...deps, r18: f.r18, photos: async () => undefined });
  const headset = new HeadsetServer({ cfg, db, src: deps.src, storage }, '127.0.0.1');
  const subtitles = new SubtitleQueue({ ...deps, jobs, tools: f.subtitleTools });
  const app = createApp({
    ...{ ...deps, jobs, scraper, r18: f.r18, headset, launch: f.launch, subtitles },
  });
  return { cfg, app, db, storage, src: deps.src, jobs, scraper, headset, subtitles };
};
const begin = (make = build) =>
  new Startup({ configFile, appDir: home, load: () => loadConfig(configFile), build: make });

const api = (url: string, body?: unknown) =>
  startup.app.request(
    `http://127.0.0.1${url}`,
    body === undefined
      ? undefined
      : { method: 'POST', headers: { 'x-jav-vr': '1' }, body: JSON.stringify(body) },
  );
const json = async <T>(url: string, body?: unknown): Promise<T> =>
  (await api(url, body)).json() as Promise<T>;
const refusal = async (url: string, body: unknown, status = 400) => {
  const res = await api(url, body);
  expect(res.status).toBe(status);
  return ((await res.json()) as { error: string }).error;
};
const answers = (over: object = {}) => ({
  folder: f.lib,
  type: 'auto',
  dataDir: path.join(home, 'data'),
  sameDrive: true, // everything in a test is on one drive
  ...over,
});

beforeEach(async () => {
  f = await fixtureLibrary();
  f.deps.db.close();
  before = snapshot(f.lib);
  home = path.join(f.tmp, 'app');
  mkdirSync(home);
  configFile = path.join(home, 'jav-vr.config.json');
  built = 0;
  startup = begin();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await startup.close();
  expect(snapshot(f.lib)).toEqual(before);
  f.dispose();
});

describe('first start', () => {
  it('writes nothing and offers nothing else until the folders are chosen', async () => {
    expect(await json('/api/setup')).toEqual({
      needed: true,
      dataDir: path.join(home, 'data'),
      dataDirFixed: false,
    });
    expect((await api('/api/titles')).status).toBe(503);
    expect((await api('/api/folders/add', {})).status).toBe(503);
    expect(
      await json('/api/folders/list', { path: path.join(home, 'data'), nearest: true }),
    ).toMatchObject({ path: home });
    expect(await json('/api/folders/skip', { folder: f.lib, path: 'non' })).toEqual({
      skip: 'non',
    });
    expect(await json('/api/setup/folder', { path: `"${f.lib}"` })).toMatchObject({
      path: f.lib,
      videos: 4,
    });
    expect(
      await json('/api/setup/data', { path: path.join(home, 'data'), folder: f.lib }),
    ).toMatchObject({
      path: path.join(home, 'data'),
      existing: false,
      sameDrive: true,
      appOnDrive: true,
    });
    expect(readdirSync(home)).toEqual([]);
    expect(built).toBe(0);
    expect(() => loadConfig(configFile)).toThrow(/No library folder yet/);
    // Other websites can't answer for the user.
    const evil = await startup.app.request('http://127.0.0.1/api/setup', {
      method: 'POST',
      body: JSON.stringify(answers()),
    });
    expect(evil.status).toBe(403);
  });

  it('saves the choice, finds the titles and is not asked again', async () => {
    expect(
      (await api('/api/setup', answers({ type: 'vr', onlyIds: true, skip: ['non'] }))).status,
    ).toBe(200);
    expect(JSON.parse(readFileSync(configFile, 'utf8'))).toMatchObject({
      libraryRoots: [
        { path: f.lib, name: '', type: 'vr', skip: ['non'], onlyIds: true, sameDrive: true },
      ],
      dataDir: './data',
    });
    await startup.runtime?.parts.jobs.idle();
    const { titles } = await json<{ titles: TitleCard[] }>('/api/titles');
    expect(titles.map((t) => t.id).sort()).toEqual(['DSVR-101', 'SAVR-271']);
    expect(titles[0]?.shelf).toMatch(/^sett/);
    expect(existsSync(path.join(home, 'data', 'library.db'))).toBe(true);
    expect(await json('/api/setup')).toEqual({ needed: false });
    expect(await refusal('/api/setup', answers(), 409)).toMatch(/already chosen/);
    await startup.close();
    startup = begin();
    expect(await json('/api/setup')).toEqual({ needed: false });
  });

  it('uses the data of an earlier JavVault again', async () => {
    const dataDir = path.join(f.tmp, 'data');
    const check = await json<SetupDataCheck>('/api/setup/data', { path: dataDir, folder: f.lib });
    expect(check.existing).toBe(true);
    expect((await api('/api/setup', answers({ dataDir }))).status).toBe(200);
    const { titles } = await json<{ titles: TitleCard[] }>('/api/titles');
    expect(titles.find((t) => t.id === 'SAVR-271')?.status).toBe('scraped');
    await startup.runtime?.parts.jobs.idle();
  });

  it('refuses unsafe places', async () => {
    const data = (p: string) => refusal('/api/setup/data', { path: p, folder: f.lib });
    expect(await data(path.join(f.lib, 'data'))).toMatch(/overlaps your library folder/);
    expect(await data(f.tmp)).toMatch(/overlaps your library folder/);
    expect(await data(path.join(home, 'server'))).toMatch(/program folder/);
    expect(await data(path.parse(home).root)).toMatch(/not a whole drive/);
    const full = path.join(f.tmp, 'full');
    mkdirSync(full);
    writeFileSync(path.join(full, 'x.txt'), 'x');
    expect(await data(full)).toMatch(/isn’t empty/);
    expect(await refusal('/api/setup/folder', { path: home })).toMatch(/installed in this folder/);
    // Checked again when saving, whatever the page says.
    expect(await refusal('/api/setup', answers({ dataDir: path.join(f.lib, 'd') }))).toMatch(
      /overlaps/,
    );
    expect(await refusal('/api/setup', answers({ sameDrive: false }))).toMatch(/Tick the box/);
    expect(await refusal('/api/setup', answers({ skip: ['nope'] }))).toMatch(/no folder nope/);
    expect(await refusal('/api/setup', answers({ type: 'x' }))).toMatch(/Choose what/);
    expect(await refusal('/api/setup', answers({ folder: '' }))).toMatch(/Type a folder/);
    expect(existsSync(configFile)).toBe(false);
  });

  it('leaves the database of another program alone', async () => {
    const dataDir = path.join(f.tmp, 'other app');
    mkdirSync(dataDir);
    writeFileSync(path.join(dataDir, 'library.db'), 'not ours');
    expect(await refusal('/api/setup', answers({ dataDir }))).toMatch(/isn’t from JavVault/);
    expect(readFileSync(path.join(dataDir, 'library.db'), 'utf8')).toBe('not ours');
    expect(readdirSync(dataDir)).toEqual(['library.db']);
    expect(existsSync(configFile)).toBe(false);
  });

  it('keeps earlier titles of a folder that was not chosen', async () => {
    const one = path.join(f.lib, 'sett', 'GAL');
    const dataDir = path.join(f.tmp, 'data');
    expect((await api('/api/setup', answers({ folder: one, dataDir }))).status).toBe(200);
    await startup.runtime?.parts.jobs.idle();
    expect(existsSync(path.join(dataDir, 'covers', 'DSVR-101'))).toBe(true);
    // The next update asks, instead of removing them. What is gone from the chosen folder does go.
    const jobs = startup.runtime?.parts.jobs;
    const kept = () =>
      startup.runtime?.parts.db.prepare("SELECT 1 FROM titles WHERE key = 'DSVR-101'").get();
    jobs?.startSync();
    await jobs?.idle();
    expect(jobs?.get().refused).toMatch(/^Kept \d titles? from a folder that isn’t in the list/);
    expect(kept()).toBeDefined();
    jobs?.startSync({ forcePrune: true });
    await jobs?.idle();
    expect(jobs?.get().refused).toBeNull();
    expect(kept()).toBeUndefined();
  });

  it('leaves a database alone that only looks like ours', async () => {
    const dataDir = path.join(f.tmp, 'lookalike');
    // Made by hand, so it has our tables but no version, and the usual journal.
    const storage = new AppStorage(dataDir, [], { requireSeparateVolume: false });
    const db = openDb(storage);
    db.pragma('user_version = 0');
    db.pragma('journal_mode = DELETE');
    db.close();
    const file = path.join(dataDir, 'library.db');
    const was = readFileSync(file);
    expect(await refusal('/api/setup', answers({ dataDir }))).toMatch(/isn’t from JavVault/);
    expect(readFileSync(file).equals(was)).toBe(true);
    expect(readdirSync(dataDir)).toEqual(['library.db']);
  });

  it('leaves a database of a newer version alone', async () => {
    const dataDir = path.join(f.tmp, 'newer');
    const db = openDb(new AppStorage(dataDir, [], { requireSeparateVolume: false }));
    db.pragma('user_version = 999');
    db.close();
    expect(await refusal('/api/setup', answers({ dataDir }))).toMatch(/newer version of JavVault/);
    expect(existsSync(configFile)).toBe(false);
  });

  it('uses the usual port when the one that was set is not a port', () => {
    for (const bad of ['abc', '', '70000']) {
      vi.stubEnv('JAVVR_PORT', bad);
      expect(begin().port).toBe(8737);
    }
  });

  it('goes back to asking when starting fails', async () => {
    let code = 'EPERM';
    startup = begin((cfg) => {
      if (code) throw Object.assign(new Error('no luck'), { code });
      return build(cfg);
    });
    expect(await refusal('/api/setup', answers())).toMatch(/can’t write in/);
    code = 'OTHER';
    expect(await refusal('/api/setup', answers(), 500)).toBe('no luck');
    expect(existsSync(configFile)).toBe(false);
    code = '';
    const both = await Promise.all([api('/api/setup', answers()), api('/api/setup', answers())]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await startup.runtime?.parts.jobs.idle();
  });

  it('keeps the rest of a config file that lists no folder', async () => {
    writeFileSync(configFile, JSON.stringify({ note: 'kept', libraryRoots: [], port: 9000 }));
    startup = begin();
    expect(startup.port).toBe(9000);
    expect((await api('/api/setup', answers())).status).toBe(200);
    expect(JSON.parse(readFileSync(configFile, 'utf8'))).toMatchObject({
      note: 'kept',
      port: 9000,
    });
    await startup.runtime?.parts.jobs.idle();
  });

  it('follows JAVVR_DATA_DIR, and protects the folders of the environment', async () => {
    const fixed = path.join(f.tmp, 'fixed');
    vi.stubEnv('JAVVR_DATA_DIR', fixed);
    expect(await json('/api/setup')).toMatchObject({ dataDir: fixed, dataDirFixed: true });
    expect(
      await json('/api/setup/data', { path: path.join(f.tmp, 'other'), folder: f.lib }),
    ).toMatchObject({ path: fixed });
    const other = path.join(f.tmp, 'other library');
    mkdirSync(other);
    writeFileSync(path.join(other, 'a.mp4'), 'x');
    vi.stubEnv('JAVVR_LIBRARY_ROOTS', other);
    expect(await json('/api/setup')).toMatchObject({ needed: true });
    expect(await refusal('/api/setup/data', { path: fixed, folder: f.lib })).toMatch(
      /other library is on that drive/,
    );
  });
});
