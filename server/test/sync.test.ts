import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, openDb } from '../src/db/db.js';
import { AppStorage, LockedError, UnsafeWriteError } from '../src/fs/app-storage.js';
import type { AppConfig } from '../src/fs/config.js';
import { ReadonlySource } from '../src/fs/readonly-source.js';
import { pruneLibrary, tooMany } from '../src/pipeline/prune.js';
import { runSync, type SyncDeps } from '../src/pipeline/sync.js';
import { mapR18Dev } from '../src/scrape/r18dev.js';

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures/r18dev-savr00271.json'), 'utf8'),
) as Record<string, unknown>;

let tmp: string;
let lib: string;
let storage: AppStorage;
let db: DB;
let cfg: AppConfig;
let jpg: Buffer;
let frameJpg: Buffer;
const calls = { probe: 0, grab: 0 };

const put = (rel: string, bytes = 2048) => {
  const abs = path.join(lib, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, Buffer.alloc(bytes, rel.length));
};

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-sync-'));
  lib = path.join(tmp, 'lib');
  put('subs/SAVR-271/savr-271-1.mp4', 3000);
  put('B/clip-201.mp4', 4000);
  put('non/holiday.mp4', 4100);
  storage = new AppStorage(path.join(tmp, 'data'), [lib], { requireSeparateVolume: false });
  db = openDb(storage);
  cfg = {
    folders: [{ path: lib, name: '', type: 'auto', skip: ['non'], sameDrive: false }],
    dataDir: storage.dataDir,
    videoExtensions: ['.mp4'],
    subtitleExtensions: ['.srt'],
  };
  // noisy jacket so it passes the "real image" size check
  const raw = Buffer.alloc(800 * 538 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) % 255;
  jpg = await sharp(raw, { raw: { width: 800, height: 538, channels: 3 } })
    .jpeg()
    .toBuffer();
  frameJpg = await sharp({
    create: { width: 640, height: 320, channels: 3, background: '#808080' },
  })
    .jpeg()
    .toBuffer();
});
afterAll(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

const deps = (): SyncDeps => ({
  cfg,
  src: new ReadonlySource([lib]),
  storage,
  db,
  scanOptions: { minVideoBytes: 1 },
  probe: async () => {
    calls.probe++;
    return {
      durationS: 600,
      width: 8192,
      height: 4096,
      vcodec: 'hevc',
      fps: 60,
      bitrate: 1,
      acodec: null,
      raw: {},
    };
  },
  grab: async () => {
    calls.grab++;
    return frameJpg;
  },
  flaresolverr: {
    ping: async () => true,
    get: async () => ({ status: 404, html: '' }),
    close: async () => undefined,
  },
  r18: {
    lookup: async (label: string) => ({
      metadata: label === 'SAVR' ? mapR18Dev(fixture) : null,
      tried: [label],
    }),
  },
  fetchImpl: (async () =>
    new Response(new Uint8Array(jpg), {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    })) as typeof fetch,
});

const title = (key: string) =>
  db.prepare('SELECT * FROM titles WHERE key = ?').get(key) as Record<string, unknown> | undefined;

describe('pnpm sync', () => {
  let firstSeenClip: unknown;
  let clipFramesDir: string;

  it('adds new titles: probe, scrape, cover, preview frames', async () => {
    const r = await runSync(deps(), { cuda: false });
    expect(r.added.sort()).toEqual(['CLIP-201', 'SAVR-271', 'holiday']);
    expect(r.probed).toBe(3);
    expect(r.scraped).toMatchObject({ scraped: 1 });
    expect(r.frames).toEqual({ done: 2, failed: 0, total: 2 });
    expect(title('SAVR-271')?.scrape_status).toBe('scraped');
    expect(existsSync(path.join(storage.dataDir, 'covers/SAVR-271/poster.webp'))).toBe(true);
    firstSeenClip = title('other:non/holiday.mp4')?.first_seen;
    clipFramesDir = (
      db.prepare('SELECT frames_dir d FROM files WHERE title_key = ?').get('CLIP-201') as {
        d: string;
      }
    ).d;
    expect(existsSync(path.join(storage.dataDir, clipFramesDir, '00-480.webp'))).toBe(true);
  });

  it('keeps all scraped data and previews when folders are moved', async () => {
    mkdirSync(path.join(lib, 'nene'));
    renameSync(path.join(lib, 'subs/SAVR-271'), path.join(lib, 'nene/SAVR-271'));
    mkdirSync(path.join(lib, 'B/MV'));
    renameSync(path.join(lib, 'B/clip-201.mp4'), path.join(lib, 'B/MV/clip-201.mp4'));
    mkdirSync(path.join(lib, 'non/MV'));
    renameSync(path.join(lib, 'non/holiday.mp4'), path.join(lib, 'non/MV/holiday.mp4'));
    calls.probe = 0;
    calls.grab = 0;
    const r = await runSync(deps(), { cuda: false });

    expect(r.moved).toBe(3);
    expect(r.added).toEqual([]);
    expect(calls).toEqual({ probe: 0, grab: 0 }); // nothing re-probed or re-grabbed
    expect(r.removed?.titles).toEqual([]);
    expect(r.removed?.cacheEntries).toEqual([]);

    const savr = title('SAVR-271');
    expect(savr).toMatchObject({
      scrape_status: 'scraped',
      shelf: 'nene',
      cover_dir: 'covers/SAVR-271',
    });
    expect(
      db.prepare("SELECT count(*) n FROM title_actresses WHERE title_key = 'SAVR-271'").get(),
    ).toEqual({ n: 7 });

    // Videos without an ID are keyed by path: renamed, with "date added" intact.
    expect(title('other:non/holiday.mp4')).toBeUndefined();
    expect(title('other:non/MV/holiday.mp4')?.first_seen).toBe(firstSeenClip);
    const f = db
      .prepare('SELECT frames_status s, frames_dir d, duration_s FROM files WHERE title_key = ?')
      .get('CLIP-201');
    expect(f).toEqual({ s: 'done', d: clipFramesDir, duration_s: 600 });
    expect(existsSync(path.join(storage.dataDir, clipFramesDir, '00-480.webp'))).toBe(true);
  });

  it('removes entries whose files are gone, including their cached previews', async () => {
    rmSync(path.join(lib, 'B/MV/clip-201.mp4'));
    put('sett/A/NEW-001/new-001.mp4', 5000);
    const r = await runSync(deps(), { cuda: false });
    expect(r.added).toEqual(['NEW-001']);
    expect(r.removed?.titles.map((t) => t.key)).toEqual(['CLIP-201']);
    expect(r.removed?.cacheEntries).toContain(clipFramesDir);
    expect(title('CLIP-201')).toBeUndefined();
    expect(existsSync(path.join(storage.dataDir, clipFramesDir))).toBe(false);
    expect(title('SAVR-271')?.scrape_status).toBe('scraped');
    expect(existsSync(path.join(storage.dataDir, 'covers/SAVR-271/poster.webp'))).toBe(true);
  });

  it('re-scrapes under the corrected ID when a mislabelled title is renamed, keeping previews', async () => {
    // NEW-001 only got a guessed cover; it turns out to be SAVR-205.
    expect(title('NEW-1')?.scrape_status).toBe('cover-only');
    const firstSeen = title('NEW-1')?.first_seen;
    renameSync(path.join(lib, 'sett/A/NEW-001'), path.join(lib, 'sett/A/SAVR-205'));
    renameSync(
      path.join(lib, 'sett/A/SAVR-205/new-001.mp4'),
      path.join(lib, 'sett/A/SAVR-205/savr-205.mp4'),
    );
    calls.grab = 0;
    const r = await runSync(deps(), { cuda: false });
    expect(r.scraped).toMatchObject({ scraped: 1 });
    expect(calls.grab).toBe(0);
    expect(title('NEW-1')).toBeUndefined();
    expect(title('SAVR-205')).toMatchObject({ scrape_status: 'scraped', first_seen: firstSeen });
  });

  it('says how far a scan is, going by the last one of the same folders', async () => {
    const scans: { done: number; total: number; folder: string }[] = [];
    const go = async (folders = cfg.folders) => {
      scans.length = 0;
      await runSync({ ...deps(), cfg: { ...cfg, folders } }, { dryRun: true }, (e) => {
        if (e.type === 'scan') scans.push(e);
      });
      return scans.at(-1);
    };
    const end = await go();
    expect(end?.done).toBeGreaterThan(0);
    expect(scans.map((x) => x.done)).toEqual(scans.map((_, i) => i + 1));
    expect(end?.total).toBeGreaterThanOrEqual(end?.done ?? 0);
    expect(scans.some((x) => x.folder !== '')).toBe(true);
    const [first] = cfg.folders;
    const more = first ? [...cfg.folders, { ...first, path: `${first.path}-2` }] : [];
    expect((await go(more))?.total).toBe(0);
  });

  it('dry run reports without saving', async () => {
    put('sett/A/DRY-001/dry-001.mp4', 6000);
    const r = await runSync(deps(), { dryRun: true });
    expect(title('DRY-1')).toBeUndefined();
    expect(r.probed).toBe(0);
  });
});

describe('prune guard rails', () => {
  it('refuses to remove a large share of the library at once', () => {
    expect(tooMany(10, 20)).toBe(false); // ≤ 10 is always fine
    expect(tooMany(11, 100)).toBe(true);
    expect(tooMany(11, 200)).toBe(false);
  });

  it('asks before it forgets everything of one folder, however few titles that are', async () => {
    const small = path.join(tmp, 'small');
    mkdirSync(path.join(small, 'NAS-001'), { recursive: true });
    const video = path.join(small, 'NAS-001', 'NAS-001.mp4');
    writeFileSync(video, Buffer.alloc(7777));
    const [first] = cfg.folders;
    if (!first) throw new Error('no folder');
    const two = { ...cfg, folders: [first, { ...first, path: small, name: 'small' }] };
    const go = (forcePrune = false) =>
      runSync(
        { ...deps(), cfg: two, src: new ReadonlySource([lib, { path: small, name: 'small' }]) },
        { forcePrune, frames: false, scrape: false },
      );
    await go();
    expect(title('NAS-1')).toBeDefined();
    rmSync(video); // the folder still opens
    expect((await go()).removed?.refused).toMatch(/^None of the videos in .*small are there/);
    expect(title('NAS-1')).toBeDefined();
    expect((await go(true)).removed?.refused).toBeNull();
    expect(title('NAS-1')).toBeUndefined();
  });

  it('takes a yes only for the titles the question was about', async () => {
    const small = path.join(tmp, 'asked');
    const video = (id: string) => path.join(small, id, `${id}.mp4`);
    for (const id of ['ASK-001', 'ASK-002']) {
      mkdirSync(path.join(small, id), { recursive: true });
      writeFileSync(video(id), Buffer.alloc(8000 + Number(id.slice(-1))));
    }
    const [first] = cfg.folders;
    if (!first) throw new Error('no folder');
    const two = { ...cfg, folders: [first, { ...first, path: small, name: 'asked' }] };
    const go = (opts: Parameters<typeof runSync>[1] = {}) =>
      runSync(
        { ...deps(), cfg: two, src: new ReadonlySource([lib, { path: small, name: 'asked' }]) },
        { frames: false, scrape: false, ...opts },
      );
    await go();
    rmSync(path.join(small, 'ASK-001'), { recursive: true });
    rmSync(path.join(small, 'ASK-002'), { recursive: true });
    const question = (await go()).removed;
    expect(question?.refused).toMatch(/None of the videos/);
    expect(question?.asked.sort()).toEqual(['ASK-1', 'ASK-2']);
    // Meanwhile more went away than the user was asked about.
    const less = new Set(['ASK-1']);
    expect((await go({ forcePrune: true, approved: less })).removed?.refused).toMatch(/None of/);
    expect(title('ASK-1')).toBeDefined();
    const all = new Set(question?.asked);
    expect((await go({ forcePrune: true, approved: all })).removed?.refused).toBeNull();
    expect(title('ASK-1')).toBeUndefined();
  });

  it('clears away what a run that was cut off left half written', async () => {
    const old = `covers/SAVR-271.99.${Date.now() - 48 * 3600_000}.tmp`;
    const now = `covers/SAVR-271.99.${Date.now()}.tmp`;
    for (const rel of [old, now]) writeFileSync(path.join(storage.dataDir, rel), 'x');
    await pruneLibrary(db, storage);
    expect(existsSync(path.join(storage.dataDir, old))).toBe(false);
    expect(existsSync(path.join(storage.dataDir, now))).toBe(true);
    rmSync(path.join(storage.dataDir, now));
  });

  it('refuses when the library is empty', async () => {
    const d2 = mkdtempSync(path.join(os.tmpdir(), 'javvr-prune-'));
    const s2 = new AppStorage(path.join(d2, 'data'), [path.join(d2, 'lib')], {
      requireSeparateVolume: false,
    });
    const db2 = openDb(s2);
    const r = await pruneLibrary(db2, s2);
    expect(r.refused).toMatch(/empty/);
    db2.close();
    rmSync(d2, { recursive: true, force: true });
  });
});

describe('AppStorage delete + lock', () => {
  it('only deletes single cache entries under covers/, frames/, actresses/', async () => {
    for (const bad of [
      'library.db',
      'covers',
      'covers/a/b',
      '../lib',
      'frames/..',
      'preview/x',
      lib,
    ]) {
      await expect(storage.removeCacheEntry(bad), bad).rejects.toBeInstanceOf(UnsafeWriteError);
    }
    expect(existsSync(path.join(storage.dataDir, 'library.db'))).toBe(true);
    await storage.writeFile('covers/tmp-x/a.txt', 'x');
    await storage.removeCacheEntry('covers/tmp-x');
    expect(existsSync(path.join(storage.dataDir, 'covers/tmp-x'))).toBe(false);
  });

  it('refuses to delete through a link', async () => {
    mkdirSync(path.join(tmp, 'victim'));
    writeFileSync(path.join(tmp, 'victim', 'keep.txt'), 'x');
    const { symlinkSync } = await import('node:fs');
    symlinkSync(path.join(tmp, 'victim'), path.join(storage.dataDir, 'frames', 'evil'), 'junction');
    await expect(storage.removeCacheEntry('frames/evil')).rejects.toThrow();
    expect(existsSync(path.join(tmp, 'victim', 'keep.txt'))).toBe(true);
  });

  it('allows one job at a time and takes over stale locks', () => {
    const lockFile = path.join(storage.dataDir, 'jobs.lock');
    writeFileSync(lockFile, String(process.ppid)); // a live process
    expect(() => storage.acquireLock()).toThrow(LockedError);
    writeFileSync(lockFile, '999999'); // dead pid
    const release = storage.acquireLock();
    expect(readFileSync(lockFile, 'utf8')).toBe(String(process.pid));
    release();
    expect(existsSync(lockFile)).toBe(false);
  });
});
