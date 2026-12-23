/** Phase 4: Review (fixing IDs), Queue, Settings and chosen covers, through the real API. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnlistedVideo } from '../src/db/extras-repo.js';
import { matchIdentities } from '../src/db/identity-repo.js';
import type { TitleCard, TitleDetail } from '../src/db/library-repo.js';
import type { IdentityInfo, QueueState } from '../src/db/review-repo.js';
import { readSettings, type SettingsInfo } from '../src/fs/settings.js';
import { pruneLibrary } from '../src/pipeline/prune.js';
import { runSync } from '../src/pipeline/sync.js';
import { parseId } from '../src/scan/id-matcher.js';
import { FlareSolverrError } from '../src/scrape/flaresolverr.js';
import type { LookupHit } from '../src/scrape/lookup.js';
import { createApp } from '../src/server/app.js';
import { JobManager } from '../src/server/jobs.js';
import { TitleScraper } from '../src/server/scraper.js';
import { fixtureLibrary } from './fixture-library.js';

vi.setConfig({ testTimeout: 30_000 });

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let app: Hono;
let scraper: TitleScraper;

const get = async <T>(url: string): Promise<T> =>
  (await app.request(`http://127.0.0.1${url}`)).json() as Promise<T>;
const post = (url: string, body: unknown = {}) =>
  app.request(`http://127.0.0.1${url}`, {
    method: 'POST',
    headers: { 'x-jav-vr': '1' },
    body: JSON.stringify(body),
  });
const ids = async () => (await get<{ titles: TitleCard[] }>('/api/titles')).titles.map((t) => t.id);
const review = async () => (await get<{ items: IdentityInfo[] }>('/api/review')).items;
const detail = (id: string) => get<TitleDetail>(`/api/titles/${encodeURIComponent(id)}`);
const fix = async (id: string, body: unknown) => {
  const res = await post(`/api/titles/${encodeURIComponent(id)}/identity`, body);
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; undo: string; getDetails: boolean };
};
const sync = () => runSync(f.deps, { frames: false });

beforeEach(async () => {
  f = await fixtureLibrary();
  // Folder and file disagree; no ID at all; r18.dev has nothing (fixture: number 404).
  f.put('sett/JAV/PXV-248/PXVR-248.mp4', 7001);
  f.put('sett/JAV/Some Clip/clip one.mp4', 7002);
  f.put('sett/JAV/Some Clip/clip two.mp4', 7003);
  f.put('sett/JAV/DSVR-404/DSVR-404.mp4', 7004);
  await sync();
  scraper = f.scraper();
  app = createApp({
    ...f.deps,
    jobs: new JobManager(f.deps),
    scraper,
    r18: f.r18,
    launch: f.launch,
  });
});
afterEach(async () => {
  await scraper.idle();
  f.dispose();
});

describe('review', () => {
  it('lists what needs a decision, with the names it came from', async () => {
    const items = await review();
    expect(items.map((i) => [i.id, i.reason])).toEqual([
      ['DSVR-404', 'cover-only'],
      ['PXVR-248', 'conflict'],
      [expect.stringMatching(/^o-/), 'no-id'],
      [expect.stringMatching(/^o-/), 'no-id'],
    ]);
    const conflict = items[1] as IdentityInfo;
    expect(conflict).toMatchObject({ file: 'PXVR-248.mp4', folder: 'sett/JAV/PXV-248' });
    expect(conflict.candidates).toEqual([
      { dvdId: 'PXVR-248', key: 'PXVR-248', from: 'file', token: 'PXVR-248' },
      { dvdId: 'PXV-248', key: 'PXV-248', from: 'folder', token: 'PXV-248' },
    ]);
    // Videos in a skipped folder are fine as they are.
    expect(items.some((i) => i.folder === 'non')).toBe(false);
    expect((await get<{ review: number }>('/api/status')).review).toBe(4);
  });

  it('keeps a confirmed ID through updates and moved folders', async () => {
    await fix('PXVR-248', { dvdId: 'PXVR-248' });
    expect((await review()).map((i) => i.id)).not.toContain('PXVR-248');
    expect((await detail('PXVR-248')).conflict).toBeNull();
    renameSync(path.join(f.lib, 'sett/JAV/PXV-248'), path.join(f.lib, 'sett/JAV/moved'));
    await sync();
    expect((await review()).map((i) => i.id)).not.toContain('PXVR-248');
    expect((await detail('PXVR-248')).folders).toEqual(['sett/JAV/moved']);
  });

  it('changes an ID, gets its details, and can undo it with everything kept', async () => {
    const before = await detail('PXVR-248');
    const r = await fix('PXVR-248', { dvdId: 'pxv248' });
    expect(r).toMatchObject({ id: 'PXV-248', getDetails: true });
    await scraper.idle();
    const after = await detail('PXV-248');
    expect(after).toMatchObject({ status: 'scraped', title: 'Sample story 248' });
    expect(after.added).toBe(before.added);
    expect(await ids()).not.toContain('PXVR-248');

    const lookups = f.r18.lookups.length;
    const undone = await post('/api/undo', { undo: r.undo });
    expect(await undone.json()).toEqual({ id: 'PXVR-248', getDetails: false });
    expect(await detail('PXVR-248')).toMatchObject({
      status: 'scraped',
      conflict: before.conflict,
    });
    expect(f.r18.lookups.length).toBe(lookups);
    expect((await post('/api/undo', { undo: r.undo })).status).toBe(410);
    // Fixed again, an update in between doesn't undo it.
    await fix('PXVR-248', { dvdId: 'PXV-248' });
    await sync();
    expect(await ids()).toContain('PXV-248');
    expect(await ids()).not.toContain('PXVR-248');
  });

  it('keeps the user’s VR choice with a fixed ID, and with the undo', async () => {
    const vr = async (id: string) => (await detail(id)).vr;
    const was = await vr('PXVR-248');
    const choice = was ? 'nonvr' : 'vr';
    expect((await post('/api/titles/PXVR-248/vr', { choice })).status).toBe(200);
    expect(await vr('PXVR-248')).toBe(!was);
    const r = await fix('PXVR-248', { dvdId: 'PXV-248' });
    await scraper.idle();
    expect(await vr('PXV-248')).toBe(!was);
    await post('/api/undo', { undo: r.undo });
    expect(await vr('PXVR-248')).toBe(!was);
    // Nothing stays behind for another title that gets this ID one day.
    const left = f.deps.db.prepare("SELECT count(*) FROM vr_choices WHERE title_key LIKE 'PXV-%'");
    expect(left.pluck().get()).toBe(0);
  });

  it('goes back to the old product when a fix to another one is undone', async () => {
    // Answers with the exact product that is asked for. The other one has no cover.
    const real = f.r18.lookup;
    const asked: (string | undefined)[] = [];
    f.r18.lookup = (async (label: string, n: number, extra: string[] = []) => {
      const { metadata, tried } = await real(label, n);
      asked.push(extra[0]);
      const other = extra[0] === 'h_123savr00271';
      return {
        metadata: metadata && {
          ...metadata,
          ...(other
            ? {
                contentId: 'h_123savr00271',
                titleEn: 'The other one',
                jacketFullUrl: null,
                gallery: [{ full: 'https://pics.dmm.co.jp/other-0.jpg', thumb: null }],
              }
            : {}),
        },
        tried,
      };
    }) as typeof real;
    const gallery = () => {
      const dir = path.join(f.deps.storage.dataDir, 'covers/SAVR-271');
      return readdirSync(dir).filter((x) => x.startsWith('gallery-'));
    };
    const view = () => app.request('http://127.0.0.1/img/gallery/SAVR-271/0');
    const before = await detail('SAVR-271');
    expect(before.jacket).not.toBeNull();
    expect((await view()).status).toBe(200);
    expect(gallery()).toHaveLength(1);

    const r = await fix('SAVR-271', { dvdId: 'h_123savr00271' });
    expect(r).toMatchObject({ id: 'SAVR-271', getDetails: true });
    await scraper.idle();
    expect(asked).toEqual(['h_123savr00271']);
    const other = await detail('SAVR-271');
    // Nothing of the first product is left: not its cover, and not a picture seen before.
    expect(other).toMatchObject({ title: 'The other one', jacket: null, gallery: 1 });
    expect((await view()).status).toBe(200);
    expect(gallery()).toHaveLength(2);

    const undone = await post('/api/undo', { undo: r.undo });
    expect(await undone.json()).toEqual({ id: 'SAVR-271', getDetails: true });
    await scraper.idle();
    expect(asked).toEqual(['h_123savr00271', 'savr00271']);
    const back = await detail('SAVR-271');
    expect(back).toMatchObject({ title: before.title, status: 'scraped', gallery: 2 });
    expect(back.jacket).not.toBeNull();
  });

  it('needs no new details when the undo comes before the other ones', async () => {
    f.r18.lookup = async () => {
      throw new FlareSolverrError('FlareSolverr not reachable');
    };
    const r = await fix('SAVR-271', { dvdId: 'h_123savr00271' });
    await scraper.idle();
    // The next update tries again.
    expect((await detail('SAVR-271')).status).toBe('pending');
    const undone = await post('/api/undo', { undo: r.undo });
    expect(await undone.json()).toEqual({ id: 'SAVR-271', getDetails: false });
    expect((await detail('SAVR-271')).status).toBe('scraped');
  });

  it('forgets the old details when nothing is known about the new product', async () => {
    f.r18.lookup = async () => ({ metadata: null, tried: ['x'] });
    f.deps.fetchImpl = (async () => new Response(null, { status: 404 })) as typeof fetch;
    scraper = f.scraper();
    app = createApp({ ...f.deps, jobs: new JobManager(f.deps), scraper, r18: f.r18 });
    await fix('SAVR-271', { dvdId: 'h_123savr00271' });
    await scraper.idle();
    expect(await detail('SAVR-271')).toMatchObject({
      status: 'not-found',
      titleJa: null,
      jacket: null,
      actresses: [],
    });
  });

  it('adds files to a title that is already there', async () => {
    const clip = (await review()).find((i) => i.file === 'clip one.mp4') as IdentityInfo;
    const r = await fix(clip.id, { dvdId: 'SAVR-271' });
    expect(r).toMatchObject({ id: 'SAVR-271', getDetails: false });
    expect((await detail('SAVR-271')).files.map((x) => x.name)).toEqual([
      'SAVR-271-1.mp4',
      'SAVR-271-2.mp4',
      'clip one.mp4',
    ]);
    await post('/api/undo', { undo: r.undo });
    expect((await detail('SAVR-271')).parts).toBe(2);
    expect((await review()).map((i) => i.id)).toContain(clip.id);
  });

  it('stops listing a title that is not JAV, and lists it again, as one title', async () => {
    const savr = await detail('SAVR-271');
    const r = await fix('SAVR-271', { action: 'other' });
    const listed = async () =>
      (await get<{ videos: UnlistedVideo[] }>('/api/unlisted')).videos.filter((v) => v.id === r.id);
    expect(await ids()).not.toContain('SAVR-271');
    expect((await listed()).map((v) => v.why)).toEqual(['choice', 'choice']);
    expect((await review()).map((i) => i.id)).not.toContain(r.id);
    await sync();
    expect(await listed()).toHaveLength(2);
    // Its preview pictures are cleaned up.
    expect(
      f.deps.db.prepare("SELECT count(*) n FROM files WHERE frames_status = 'done'").get(),
    ).toEqual({ n: 0 });
    // The update removed the old record, so the details are fetched again.
    const back = await fix(r.id, { action: 'reset' });
    expect(back).toMatchObject({ id: 'SAVR-271', getDetails: true });
    await scraper.idle();
    expect(await detail('SAVR-271')).toMatchObject({ status: 'scraped', added: savr.added });
  });

  it('refuses something that is not an ID', async () => {
    const res = await post('/api/titles/SAVR-271/identity', { dvdId: 'hello there' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/like SAVR-271/);
  });

  it('removes replaced titles quietly at the next update', async () => {
    const r = await fix('PXVR-248', { dvdId: 'PXV-248' });
    const pruned = await pruneLibrary(f.deps.db, f.deps.storage);
    expect(pruned.titles).toEqual([]);
    expect(f.deps.db.prepare("SELECT 1 FROM titles WHERE key = 'PXVR-248'").get()).toBeUndefined();
    await scraper.idle();
    // Undone after that, the title comes back bare: its details are fetched again.
    const undone = await post('/api/undo', { undo: r.undo });
    expect(await undone.json()).toEqual({ id: 'PXVR-248', getDetails: true });
    await scraper.idle();
    expect(await detail('PXVR-248')).toMatchObject({ status: 'scraped' });
  });

  it('keeps a fix with its file when a new file takes its old place, update after update', async () => {
    await fix('PXVR-248', { dvdId: 'pxv248' });
    await scraper.idle();
    const dir = path.join(f.lib, 'sett/JAV/PXV-248');
    mkdirSync(path.join(dir, 'old'));
    renameSync(path.join(dir, 'PXVR-248.mp4'), path.join(dir, 'old', 'PXVR-248.mp4'));
    f.put('sett/JAV/PXV-248/PXVR-248.mp4', 7777);
    for (let i = 0; i < 2; i++) {
      await sync();
      expect((await detail('PXV-248')).folders).toEqual(['sett/JAV/PXV-248/old']);
      expect((await detail('PXVR-248')).folders).toEqual(['sett/JAV/PXV-248']);
    }
  });

  it('finds a fix whose saved place is out of date, also to undo it', async () => {
    const clip = (await review()).find((i) => i.file === 'clip one.mp4') as IdentityInfo;
    await fix(clip.id, { action: 'other' });
    const db = f.deps.db;
    db.exec("UPDATE identities SET path = 'X:/gone/' || path");
    await fix(clip.id, { action: 'reset' });
    expect(db.prepare('SELECT count(*) n FROM identities').get()).toEqual({ n: 0 });
    expect((await review()).find((i) => i.id === clip.id)).toMatchObject({ manual: false });
    // An update puts an outdated place right as well.
    await fix(clip.id, { action: 'other' });
    db.exec("UPDATE identities SET path = 'X:/gone/' || path");
    await sync();
    expect((await review()).map((i) => i.id)).not.toContain(clip.id);
  });

  it('gives a fix to the moved file, not to a new file at its old place', () => {
    const at = path.join(f.lib, 'x.mp4');
    f.deps.db
      .prepare("INSERT INTO identities VALUES (?, 10, 20, 'jav', 'ABC-1', 'ABC-001', 'ABC', 1, 1)")
      .run(at);
    const found = matchIdentities(f.deps.db, [
      { path: at, size: 99, mtimeMs: 99 },
      { path: path.join(f.lib, 'moved.mp4'), size: 10, mtimeMs: 20 },
    ]);
    expect([...found.keys()]).toEqual([path.join(f.lib, 'moved.mp4')]);
  });
});

describe('looking up an ID', () => {
  it('answers from the library when it can', async () => {
    const asked = f.r18.lookups.length;
    const res = await post('/api/titles/PXVR-248/lookup', { dvdId: 'SAVR-271' });
    expect(await res.json()).toMatchObject({ status: 'found', titleId: 'SAVR-271' });
    expect(f.r18.lookups.length).toBe(asked);
  });

  it('asks r18.dev otherwise, and serves the small cover', async () => {
    const hit = (await (
      await post('/api/titles/PXVR-248/lookup', { dvdId: 'PXV-248' })
    ).json()) as LookupHit;
    expect(hit).toMatchObject({ status: 'found', title: '[VR] Sample story 248', titleId: null });
    expect(hit.cover).toMatch(/^\/img\/lookup\//);
    const img = await app.request(`http://127.0.0.1${hit.cover}`);
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect((await app.request('http://127.0.0.1/img/lookup/unknown00001')).status).toBe(404);
  });

  it('explains when FlareSolverr is not running', async () => {
    f.r18.lookup = async () => {
      throw new Error('FlareSolverr not reachable at http://127.0.0.1:8191/v1');
    };
    app = createApp({ ...f.deps, jobs: new JobManager(f.deps), scraper, r18: f.r18 });
    const res = await post('/api/titles/PXVR-248/lookup', { dvdId: 'PXV-248' });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/FlareSolverr isn’t running/);
  });
});

describe('queue', () => {
  it('lists titles without full details and gets them again', async () => {
    const q = await get<QueueState>('/api/queue');
    expect(q.problems.map((t) => [t.id, t.status])).toEqual([['DSVR-404', 'cover-only']]);
    expect(q.previewsWaiting).toBeGreaterThan(0);
    const res = await post('/api/queue/details', { status: 'cover-only' });
    expect(await res.json()).toEqual({ queued: 1 });
    expect((await get<{ scraper: { queue: string[] } }>('/api/status')).scraper.queue).toEqual([
      'DSVR-404',
    ]);
    await scraper.idle();
    expect(f.r18.lookups.filter((l) => l === 'DSVR-404')).toHaveLength(2);
  });

  it('gets details asked for while actress photos download', async () => {
    let first = true;
    const s: TitleScraper = new TitleScraper({
      ...f.deps,
      r18: f.r18,
      photos: async () => {
        if (first) s.request(['SAVR-271']);
        first = false;
      },
    });
    const before = f.r18.lookups.length;
    s.request(['PXVR-248']);
    await s.idle();
    expect(s.state().queue).toEqual([]);
    expect(f.r18.lookups.slice(before)).toEqual(['PXVR-248', 'SAVR-271']);
  });

  it('keeps an ID fixed while its details were being fetched', async () => {
    const db = f.deps.db;
    const lookup = f.r18.lookup;
    const s = new TitleScraper({
      ...f.deps,
      r18: {
        lookup: (...a: Parameters<typeof lookup>) => {
          db.prepare("UPDATE titles SET content_id = '13pxvr00248' WHERE key = 'PXVR-248'").run();
          return lookup(...a);
        },
      },
      photos: async () => undefined,
    });
    s.request(['PXVR-248']);
    await s.idle();
    expect(db.prepare("SELECT content_id c FROM titles WHERE key = 'PXVR-248'").get()).toEqual({
      c: '13pxvr00248',
    });
  });

  it('says what went wrong with getting details', async () => {
    f.r18.lookup = async () => {
      throw new FlareSolverrError('FlareSolverr not reachable');
    };
    await post('/api/titles/SAVR-271/scrape');
    await scraper.idle();
    const s = await get<{ scraper: { error: string } }>('/api/status');
    expect(s.scraper.error).toMatch(/FlareSolverr isn’t running/);
    expect((await detail('SAVR-271')).status).toBe('scraped'); // never made worse
    f.r18.lookup = async () => {
      throw new Error('HTTP 500');
    };
    await post('/api/titles/SAVR-271/scrape');
    await scraper.idle();
    const again = await get<{ scraper: { error: string } }>('/api/status');
    expect(again.scraper.error).toBe('Couldn’t get details for SAVR-271: HTTP 500');
  });
});

describe('cover picked from the previews', () => {
  it('works for titles without a cover only', async () => {
    const clip = { id: 'SAVR-271' };
    const jacket = f.deps.db.prepare("SELECT cover_dir d FROM titles WHERE key = 'SAVR-271'").get();
    const setJacket = f.deps.db.prepare("UPDATE titles SET cover_dir = ? WHERE key = 'SAVR-271'");
    setJacket.run(null);
    const d = await detail(clip.id);
    const part = d.files[0];
    const frame = part?.frames[7];
    if (!part || !frame) throw new Error('no frames');
    expect(
      (await post(`/api/titles/${clip.id}/cover`, { part: part.id, frame: frame.i })).status,
    ).toBe(200);
    expect(await detail(clip.id)).toMatchObject({
      cover: { small: frame.tile },
      customCover: true,
    });
    await post(`/api/titles/${clip.id}/cover`, { reset: true });
    expect((await detail(clip.id)).customCover).toBe(false);
    setJacket.run((jacket as { d: string }).d);
    const jav = await post('/api/titles/SAVR-271/cover', { part: part.id, frame: 1 });
    expect(jav.status).toBe(400);
  });
});

describe('settings', () => {
  it('saves what can change and refuses what is wrong', async () => {
    const s = await get<SettingsInfo>('/api/settings');
    expect(s.framesPerPart).toBe(12);
    expect(s.folders).toEqual([
      {
        path: f.lib,
        type: 'auto',
        skip: ['non'],
        onlyIds: false,
        addSubtitles: false,
        noEnglish: 5,
        available: true,
        videos: 8,
        titles: 4,
      },
    ]);
    expect(s.unlisted).toBe(1);
    expect((await post('/api/settings', { framesPerPart: 24 })).status).toBe(200);
    expect(f.deps.cfg.framesPerPart).toBe(24);
    expect(readSettings(f.deps.cfg.dataDir)).toEqual({ framesPerPart: 24 });
    for (const bad of [
      { framesPerPart: 7 },
      { flaresolverrUrl: 'file:///c:/x' },
      { player: { path: 'C:\\nope\\player.exe', startArgs: ['{file}'] } },
      { player: { path: 'calc', startArgs: ['{file}'] } },
    ]) {
      const res = await post('/api/settings', bad);
      expect(res.status).toBe(400);
    }
    await post('/api/settings', { player: { path: null } });
    expect((await get<SettingsInfo>('/api/settings')).player.path).toBeNull();
  });

  it.runIf(process.platform === 'win32')(
    'remembers a player that is away for a while',
    async () => {
      const player = path.join(f.tmp, 'player.exe');
      writeFileSync(player, '');
      expect((await post('/api/settings', { player: { path: player } })).status).toBe(200);
      renameSync(player, `${player}.old`);
      expect(readSettings(f.deps.cfg.dataDir).player).toBeUndefined();
      expect((await post('/api/settings', { framesPerPart: 24 })).status).toBe(200);
      renameSync(`${player}.old`, player);
      expect(readSettings(f.deps.cfg.dataDir)).toMatchObject({
        player: { path: player },
        framesPerPart: 24,
      });
    },
  );

  it('ignores a damaged settings file', () => {
    writeFileSync(path.join(f.deps.cfg.dataDir, 'settings.json'), '{"framesPerPart": 5, "x');
    expect(readSettings(f.deps.cfg.dataDir)).toEqual({});
    writeFileSync(
      path.join(f.deps.cfg.dataDir, 'settings.json'),
      '{"framesPerPart": 5, "flaresolverrUrl": "http://localhost:9/v1"}',
    );
    expect(readSettings(f.deps.cfg.dataDir)).toEqual({ flaresolverrUrl: 'http://localhost:9/v1' });
  });

  it('keeps a damaged settings file when it saves a new one', async () => {
    const file = path.join(f.deps.cfg.dataDir, 'settings.json');
    writeFileSync(file, '{"framesPerPart": 6, "x');
    expect((await post('/api/settings', { framesPerPart: 24 })).status).toBe(200);
    expect(readSettings(f.deps.cfg.dataDir)).toEqual({ framesPerPart: 24 });
    expect(readFileSync(`${file}.bad`, 'utf8')).toBe('{"framesPerPart": 6, "x');
  });

  it('tests the FlareSolverr address', async () => {
    const res = await post('/api/settings/test', { flaresolverrUrl: 'http://127.0.0.1:9/v1' });
    expect(await res.json()).toEqual({ ok: true }); // the fixture answers every request
  });

  it('opens the data folder', async () => {
    await post('/api/open-folder', {});
    expect(f.launched.at(-1)).toMatchObject({
      bin: 'explorer.exe',
      args: [`"${f.deps.storage.dataDir}"`],
    });
    expect(existsSync(path.join(f.deps.cfg.dataDir, 'settings.json'))).toBe(false);
    expect(readFileSync).toBeDefined();
  });
});

describe('typed IDs', () => {
  it.each([
    ['SAVR-271', 'SAVR-271'],
    ['savr271', 'SAVR-271'],
    ['savr27', null],
    ['savr00271', 'SAVR-271'],
    ['55tmavr00241', 'TMAVR-241'],
    ['3DSVR-730', '3DSVR-730'],
    [' pxv-248 ', 'PXV-248'],
    ['SAVR-271 extra', null],
    ['VR-123', null],
  ])('%s → %s', (text, id) => {
    expect(parseId(text)?.dvdId ?? null).toBe(id);
  });
});
