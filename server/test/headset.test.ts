import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { duplicates } from '../src/db/extras-repo.js';
import type { TitleCard } from '../src/db/library-repo.js';
import { deoFormat, videoType, vrFormat } from '../src/media/vr-format.js';
import { runSync } from '../src/pipeline/sync.js';
import { createApp } from '../src/server/app.js';
import {
  entryText,
  HeadsetServer,
  type HeadsetState,
  isHomeAddress,
} from '../src/server/headset.js';
import {
  buildFolders,
  folderOptions,
  genreFolders,
  type HeadsetFolders,
} from '../src/server/headset-folders.js';
import { JobManager } from '../src/server/jobs.js';
import { fixtureLibrary } from './fixture-library.js';

type Fixture = Awaited<ReturnType<typeof fixtureLibrary>>;
let f: Fixture;
let app: Hono;
let headset: HeadsetServer;
let jobs: JobManager;

const HOME = { incoming: { socket: { remoteAddress: '::ffff:192.168.1.31' } } };
const OUTSIDE = { incoming: { socket: { remoteAddress: '8.8.8.8' } } };
const HOST = '192.168.1.20:8738';

/** A request from the headset to the headset server. */
const hs = (url: string, init: RequestInit = {}, env: unknown = HOME) =>
  headset.app.request(
    url.startsWith('http') ? url : `http://${HOST}${url}`,
    { ...init, headers: { host: HOST, ...(init.headers as Record<string, string>) } },
    env,
  );
const login = (url: string, password: string, form = false) =>
  hs(url, {
    method: 'POST',
    headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
    body: form
      ? new URLSearchParams({ login: 'quest', password }).toString()
      : JSON.stringify({ username: 'quest', password }),
  });
const api = (url: string, body?: unknown) =>
  app.request(
    `http://127.0.0.1:8737${url}`,
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'x-jav-vr': '1' }, body: JSON.stringify(body) },
  );
const state = async (body?: unknown) =>
  (await (await api('/api/headset', body)).json()) as HeadsetState;

interface HsLibrary {
  access: number;
  library: { name: string; list: string[] }[];
}

/** Every file with its size and modification time. */
const snapshot = (dir: string) =>
  (readdirSync(dir, { recursive: true }) as string[])
    .sort()
    .map((p) => ({ p, s: statSync(path.join(dir, p)) }))
    .map(({ p, s }) => (s.isFile() ? [p, s.mtimeMs, s.size] : [p]));
let before: unknown;

beforeAll(async () => {
  f = await fixtureLibrary({ extra: 3 });
  // A second copy of SAVR-271 elsewhere, and a video the same size as DSVR-101's.
  f.put('sett/JAV/SAVR-271/SAVR-271-3.mp4', 3200);
  f.put('sett/SSS/DSVR-200/DSVR-200.mp4', 5000);
  f.put('sett/GAL/Alice/SAVR-271/SAVR-271-2.en.srt', 20);
  // Sorts before part 1's own .srt, and must not take part 2's place in the list.
  f.put('sett/GAL/Alice/SAVR-271/SAVR-271-1.alt.srt', 20);
  await runSync(f.deps, { frames: false });
  before = snapshot(f.lib);
  f.deps.cfg.headsetPort = 0;
  headset = new HeadsetServer(f.deps, '127.0.0.1');
  jobs = new JobManager(f.deps);
  app = createApp({ scraper: f.scraper(), r18: f.r18, ...f.deps, jobs, headset, launch: f.launch });
}, 60_000);

afterAll(async () => {
  await headset.close();
  await jobs.idle();
  f.dispose();
});

describe('how a video is shown in the headset', () => {
  it('reads the usual file name tags and picture sizes', () => {
    expect(vrFormat('SAVR-271-1.mp4', 8192, 4096)).toEqual({
      projection: 'equirectangular',
      stereo: 'sbs',
      fov: 180,
      lens: 'Linear',
    });
    expect(vrFormat('clip_360_TB.mp4', 4096, 4096)).toMatchObject({
      projection: 'equirectangular360',
      stereo: 'tb',
    });
    expect(vrFormat('scene_MKX200.mp4', 5760, 2880)).toMatchObject({ lens: 'MKX200', fov: 200 });
    expect(vrFormat('scene_FISHEYE190.mp4', 5760, 2880)).toMatchObject({ fov: 190 });
    expect(vrFormat('square.mp4', 4096, 4096)).toMatchObject({ stereo: 'tb', fov: 180 });
    expect(vrFormat('holiday clip.mp4', 1920, 1080)).toMatchObject({
      projection: 'perspective',
      stereo: 'mono',
    });
    expect(deoFormat(vrFormat('a.mp4', 8192, 4096))).toEqual({
      screenType: 'dome',
      stereoMode: 'sbs',
    });
    expect(deoFormat(vrFormat('a.mp4', 1280, 720))).toEqual({
      screenType: 'flat',
      stereoMode: 'off',
    });
    expect(deoFormat(vrFormat('a_360_TB.mp4', 4096, 4096))).toEqual({
      screenType: 'sphere',
      stereoMode: 'tb',
    });
    expect(videoType('A.MKV')).toBe('video/x-matroska');
    // Numbers in an ID are not formats.
    expect(vrFormat('KAVR-360-1.mp4', 8192, 4096)).toMatchObject({
      projection: 'equirectangular',
      fov: 180,
    });
    expect(vrFormat('DSVR-180.mp4', 1920, 1080)).toMatchObject({ projection: 'perspective' });
  });

  it('lists ID, part, title and names, shortening only the title', () => {
    const t = {
      dvdId: 'SAVR-271',
      parts: 8,
      title:
        'A very long English title that goes on and on and on about nothing in particular at all',
      actresses: [{ id: 1, name: 'Aoi Test', ja: null }],
    } as TitleCard;
    const line = entryText(t, 1);
    expect(line.startsWith('SAVR-271 (2/8) · A very long')).toBe(true);
    expect(line.endsWith('… · Aoi Test')).toBe(true);
    expect(line.length).toBeLessThanOrEqual(90);
    expect(entryText({ ...t, title: 'Short' }, null)).toBe('SAVR-271 (8 parts) · Short · Aoi Test');
    expect(entryText({ ...t, parts: 1, actresses: [], title: 'Short' }, 0)).toBe(
      'SAVR-271 · Short',
    );
  });

  it('makes folders of the genres that say something', () => {
    const titles = (genre: string, n: number) =>
      Array.from({ length: n }, () => ({ genres: [genre] }));
    const some = [
      ...titles('VR Exclusive', 9),
      ...titles('8KVR', 9),
      ...titles('Exclusive Distribution', 9),
      ...titles('Drama', 4),
      ...titles('Travel', 5),
    ];
    expect(genreFolders(some)).toEqual(['Travel', 'Drama']);
    // With a long list, the rare ones are left out.
    const rare = Array.from({ length: 50 }, (_, i) => ({ genres: [`Rare ${i}`] }));
    expect(genreFolders([...some, ...rare])).toEqual(['Travel']);
  });

  it('knows the home network', () => {
    for (const ip of [
      '192.168.1.4',
      '10.0.0.2',
      '172.20.1.1',
      '::ffff:192.168.0.9',
      '::1',
      'fe80::1',
      'fd12::3',
    ]) {
      expect(isHomeAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '', undefined]) {
      expect(isHomeAddress(ip), String(ip)).toBe(false);
    }
  });
});

describe('duplicates', () => {
  it('finds one ID in two folders and videos of the same size', async () => {
    const d = duplicates(f.deps.db);
    // Everything here is tiny, so the size check finds nothing at its normal threshold…
    expect(d.sameSize).toEqual([]);
    expect(d.titles).toHaveLength(1);
    expect(d.titles[0]).toMatchObject({ id: 'SAVR-271', dvdId: 'SAVR-271' });
    expect(d.titles[0]?.copies.map((c) => [c.folder, c.parts])).toEqual([
      ['sett/GAL/Alice/SAVR-271', [1, 2]],
      ['sett/JAV/SAVR-271', [3]],
    ]);
    const res = (await (await api('/api/duplicates')).json()) as typeof d;
    expect(res.titles).toHaveLength(1);
  });

  it('opens the folder of one copy', async () => {
    const d = duplicates(f.deps.db);
    const copy = d.titles[0]?.copies[1];
    f.launched.length = 0;
    expect((await api('/api/titles/SAVR-271/reveal', { part: copy?.part })).status).toBe(200);
    expect(JSON.stringify(f.launched[0]?.args)).toContain('SAVR-271-3.mp4');
    expect((await api('/api/titles/SAVR-271/reveal', { part: 'nope' })).status).toBe(404);
  });
});

/** The link to SAVR-271, the title with three parts. */
const savr = (lib: HsLibrary) =>
  lib.library[0]?.list.find((u) => u.includes('/SAVR-271?')) as string;

describe('folders of the headset', () => {
  const card = (id: string, over: Partial<TitleCard> = {}) =>
    ({
      id,
      genres: [],
      shelf: 'sett/JAV',
      actresses: [],
      added: 1,
      release: '2020-01-01',
      ...over,
    }) as unknown as TitleCard;
  const aoi = { id: 7, name: 'Aoi Test', ja: '試験葵' };
  const titles = [
    card('A-1', { shelf: 'sett/GAL/Alice', genres: ['Drama', '8KVR'], actresses: [aoi] }),
    card('A-2', { shelf: 'sett/GAL/Bea', release: '2022-01-01', actresses: [aoi] }),
    card('A-3', { genres: ['Drama'], added: 9 }),
  ];

  it('follow the user’s list and order', () => {
    const keys = ['actress:7', 'shelf:sett/GAL', 'genre:Drama', 'genre:Gone', 'recent'];
    expect(buildFolders(titles, keys).map((f) => [f.name, f.items.map((t) => t.id)])).toEqual([
      ['Aoi Test', ['A-2', 'A-1']],
      ['Shelf: GAL', ['A-2', 'A-1']],
      ['Drama', ['A-3', 'A-1']],
      ['Recently added', ['A-3', 'A-1', 'A-2']],
    ]);
    // Never an empty library.
    for (const none of [[], ['genre:Gone']]) {
      expect(buildFolders(titles, none).map((f) => f.name)).toEqual(['All titles']);
    }
  });

  it('can be anything in the library', () => {
    expect(folderOptions(titles).map((o) => [o.key, o.name, o.titles])).toEqual([
      ['recent', 'Recently added', 3],
      ['all', 'All titles', 3],
      ['genre:Drama', 'Drama', 2],
      ['shelf:sett/GAL', 'GAL', 2],
      ['shelf:sett/GAL/Alice', 'GAL › Alice', 1],
      ['shelf:sett/GAL/Bea', 'GAL › Bea', 1],
      ['shelf:sett/JAV', 'JAV', 1],
      ['actress:7', 'Aoi Test', 2],
    ]);
  });

  it('are saved, used, and kept with a new PIN', async () => {
    const list = async () => (await (await api('/api/headset/folders')).json()) as HeadsetFolders;
    expect((await list()).chosen).toBeNull();
    const folders = ['actress:1', 'all'];
    // At the same time as a new PIN: neither undoes the other.
    const before = (await state()).pin;
    await Promise.all([
      api('/api/headset', { enabled: true, newPin: true }),
      api('/api/headset/folders', { folders }),
    ]);
    expect((await list()).chosen).toEqual(folders);
    const pin = (await state()).pin as string;
    expect(pin).not.toBe(before);
    const lib = (await (await login('/heresphere', pin)).json()) as HsLibrary;
    expect(lib.library.map((g) => g.name)).toEqual(['Aoi Test', 'All titles']);
    for (const bad of [['x'], 'all', [1], undefined]) {
      expect((await api('/api/headset/folders', { folders: bad })).status).toBe(400);
    }
    expect((await api('/api/headset/folders', { folders: null })).status).toBe(200);
    expect((await list()).chosen).toBeNull();
    await state({ enabled: false });
  });
});

describe('headset access', () => {
  it('is off until turned on, and then only for the home network', async () => {
    expect((await state()).enabled).toBe(false);
    expect((await hs('/heresphere')).status).toBe(403);
    const on = await state({ enabled: true });
    expect(on).toMatchObject({ enabled: true, running: true, error: null });
    expect(on.pin).toMatch(/^\d{6}$/);
    expect((await hs('/heresphere', {}, OUTSIDE)).status).toBe(403);
    expect((await hs('/heresphere')).status).toBe(200);
    expect((await hs('/HereSphere')).status).toBe(200);
    // Saved in the data folder, so it stays on after a restart.
    const saved = JSON.parse(readFileSync(path.join(f.deps.cfg.dataDir, 'settings.json'), 'utf8'));
    expect(saved.headset).toMatchObject({ enabled: true, pin: on.pin });
  });

  it('asks HereSphere for the PIN before listing anything', async () => {
    const pin = (await state()).pin as string;
    const none = await hs('/heresphere', { method: 'POST' });
    expect(none.headers.get('heresphere-json-version')).toBe('1');
    expect(await none.json()).toMatchObject({
      access: 0,
      library: [{ name: 'Login Required', list: [] }],
    });
    expect(await (await login('/heresphere', '000000x')).json()).toMatchObject({ access: -1 });

    const lib = (await (await login('/heresphere', pin)).json()) as HsLibrary;
    expect(lib.access).toBe(1);
    expect(lib.library.map((g) => g.name)).toEqual([
      'Recently added',
      'All titles',
      'Drama',
      'Travel',
      'Office',
      'Shelf: GAL › Alice',
      'Shelf: JAV',
      'Shelf: SSS',
    ]);
    // One entry per title, though SAVR-271 has three parts.
    const all = lib.library.find((g) => g.name === 'All titles')?.list ?? [];
    expect(all).toHaveLength(5);
    expect(all.filter((u) => u.includes('SAVR-271'))).toEqual([
      expect.stringMatching(/^http:\/\/192\.168\.1\.20:8738\/heresphere\/v\/SAVR-271\?s=/),
    ]);
    expect((await state()).lastSeen).toMatchObject({
      app: 'HereSphere',
      ip: '::ffff:192.168.1.31',
    });

    const head = await hs('/heresphere', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('heresphere-json-version')).toBe('1');
  });

  it('describes each part for HereSphere, with signed links', async () => {
    const pin = (await state()).pin as string;
    const lib = (await (await login('/heresphere', pin)).json()) as HsLibrary;
    const url = savr(lib);
    const v = (await (await hs(url, { method: 'POST', body: '{}' })).json()) as Record<
      string,
      unknown
    > & {
      media: { name: string; sources: { url: string; size: number; height: number }[] }[];
      subtitles: { name: string; language: string; url: string }[];
      tags: { name: string }[];
    };
    expect(v).toMatchObject({
      access: 1,
      title: 'SAVR-271 (3 parts) · Sample story 271 · Aoi Test',
      projection: 'equirectangular',
      stereo: 'sbs',
      fov: 180,
      lens: 'Linear',
      duration: 1_800_000,
      dateReleased: '2019-03-02',
    });
    expect(v.media[1]?.sources[0]).toMatchObject({ size: 3100, height: 4096 });
    // HereSphere gives media n subtitle n: one per part first, also for part 3 without any.
    expect(v.subtitles).toEqual([
      expect.objectContaining({ name: 'File 1 · SAVR-271-1.srt' }),
      expect.objectContaining({ name: 'File 2 · SAVR-271-2.en.srt', language: 'English' }),
      expect.objectContaining({ name: 'File 3 · none.srt' }),
      expect.objectContaining({ name: 'File 1 · SAVR-271-1.alt.srt' }),
    ]);
    expect(v.tags.map((t) => t.name)).toEqual(
      expect.arrayContaining(['Actress:Aoi Test', 'Studio:Maker One', 'Label:Label']),
    );

    // The parts are choices inside the title. HereSphere matches subtitles only for "File …".
    expect(v.media.map((m) => m.name)).toEqual([
      'File 1 of 3 · 10 min',
      'File 2 of 3 · 10 min',
      'File 3 of 3 · 10 min',
    ]);

    // A changed link is refused, also one spelled differently.
    const media = v.media[1]?.sources[0]?.url as string;
    expect((await hs(media.replace('/SAVR-271/1?', '/SAVR-271/01?'))).status).toBe(404);
    expect((await hs(media.replace('/SAVR-271/1?', '/SAVR-271/2?'))).status).toBe(404);
    const forged = url.replace('/v/SAVR-271', '/v/DSVR-101');
    expect((await hs(forged)).status).toBe(404);
    expect((await hs(url.replace(/s=[^&]+/, 's=x'))).status).toBe(404);

    const sub = await hs(v.subtitles[1]?.url as string);
    expect(sub.status).toBe(200);
    expect(sub.headers.get('content-type')).toContain('subrip');
    expect((await sub.arrayBuffer()).byteLength).toBe(20);

    const none = v.subtitles[2]?.url as string;
    expect(await (await hs(none)).text()).toContain('-->');
    expect((await hs(none.replace(/s=[^&]+/, 's=x'))).status).toBe(404);
  });

  it('streams a part with byte ranges, read-only', async () => {
    const pin = (await state()).pin as string;
    const lib = (await (await login('/heresphere', pin)).json()) as HsLibrary;
    const url = savr(lib);
    const v = (await (await hs(url)).json()) as { media: { sources: { url: string }[] }[] };
    const media = v.media[0]?.sources[0]?.url as string;
    const file = readFileSync(path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-1.mp4'));

    const whole = await hs(media);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await whole.arrayBuffer()).equals(file)).toBe(true);

    const part = await hs(media, { headers: { range: 'bytes=10-19' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 10-19/${file.length}`);
    expect(Buffer.from(await part.arrayBuffer()).equals(file.subarray(10, 20))).toBe(true);

    const tail = await hs(media, { headers: { range: 'bytes=-5' } });
    expect(Buffer.from(await tail.arrayBuffer()).equals(file.subarray(-5))).toBe(true);
    const open = await hs(media, { headers: { range: 'bytes=2990-' } });
    expect(open.headers.get('content-length')).toBe('10');
    await open.arrayBuffer();

    const bad = await hs(media, { headers: { range: 'bytes=99999-' } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get('content-range')).toBe(`bytes */${file.length}`);

    // A range we can't read gets the whole file; the unit may be any case.
    const backwards = await hs(media, { headers: { range: 'bytes=5-2' } });
    expect(backwards.status).toBe(200);
    await backwards.arrayBuffer();
    const upper = await hs(media, { headers: { range: 'Bytes=0-1' } });
    expect(upper.status).toBe(206);
    await upper.arrayBuffer();

    const head = await hs(media, { method: 'HEAD' });
    expect(head.headers.get('content-length')).toBe(String(file.length));
  });

  it('sends covers as JPEG, also a preview picture when there is no jacket', async () => {
    const pin = (await state()).pin as string;
    const lib = (await (await login('/heresphere', pin)).json()) as HsLibrary;
    const jacket = f.deps.db.prepare("SELECT cover_dir d FROM titles WHERE key = 'SAVR-271'").get();
    const setJacket = f.deps.db.prepare("UPDATE titles SET cover_dir = ? WHERE key = 'SAVR-271'");
    for (const has of [true, false]) {
      if (!has) setJacket.run(null);
      const url = savr(lib);
      const v = (await (await hs(url)).json()) as { thumbnailImage: string };
      const img = await hs(v.thumbnailImage);
      expect(img.status, `jacket: ${has}`).toBe(200);
      expect(img.headers.get('content-type')).toBe('image/jpeg');
      const b = Buffer.from(await img.arrayBuffer());
      expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
    }
    setJacket.run((jacket as { d: string }).d);
  });

  it('serves DeoVR too, with a form login', async () => {
    const pin = (await state()).pin as string;
    expect(await (await hs('/deovr')).json()).toMatchObject({ authorized: '0', scenes: [] });
    const lib = (await (await login('/deovr', pin, true)).json()) as {
      authorized: string;
      scenes: { name: string; list: { title: string; video_url: string; videoLength: number }[] }[];
    };
    expect(lib.authorized).toBe('1');
    const item = lib.scenes[0]?.list.find((x) => x.title.startsWith('DSVR-200'));
    expect(item).toMatchObject({ title: expect.stringContaining('DSVR-200'), videoLength: 600 });
    const scene = (await (await hs(item?.video_url as string)).json()) as Record<
      string,
      unknown
    > & {
      encodings: { videoSources: { url: string }[] }[];
    };
    expect(scene).toMatchObject({
      authorized: 1,
      title: expect.stringContaining('DSVR-200'),
      videoLength: 600,
      is3d: true,
    });
    expect(scene.screenType).toBe('dome');
    const media = await hs(scene.encodings[0]?.videoSources[0]?.url as string, {
      headers: { range: 'bytes=0-3', 'user-agent': 'DeoVR/12' },
    });
    expect(media.status).toBe(206);
    expect((await state()).lastSeen?.app).toBe('DeoVR');
  });

  it('refuses names it doesn’t know and big bodies', async () => {
    const pin = (await state()).pin as string;
    const evil = await headset.app.request(
      'http://evil.example/heresphere',
      {
        method: 'POST',
        headers: { host: 'evil.example' },
        body: JSON.stringify({ username: 'q', password: pin }),
      },
      HOME,
    );
    expect(evil.status).toBe(403);
    // Local names are fine.
    const named = await headset.app.request(
      'http://my-pc.local:8738/heresphere',
      { headers: { host: 'my-pc.local:8738' } },
      HOME,
    );
    expect(named.status).toBe(200);
    const big = await hs('/heresphere', {
      method: 'POST',
      body: JSON.stringify({ username: 'x'.repeat(100_000), password: pin }),
    });
    expect(big.status).toBe(413);
  });

  it('a flood of wrong PINs from many addresses stops every sign-in for a while', async () => {
    const pin = (await state()).pin as string;
    const other = new HeadsetServer(f.deps, '127.0.0.1');
    const from = (ip: string, password: string) =>
      other.app.request(
        `http://${HOST}/heresphere`,
        {
          method: 'POST',
          headers: { host: HOST },
          body: JSON.stringify({ username: 'q', password }),
        },
        { incoming: { socket: { remoteAddress: ip } } },
      );
    for (let i = 0; i < 20; i++) await from(`192.168.1.${100 + i}`, '999999');
    expect(other.state().lockedUntil).toBeGreaterThan(Date.now());
    expect(await (await from('192.168.1.31', pin)).json()).toMatchObject({ access: -1 });
    // And then everyone can again.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 15 * 60_000 + 1000 });
    try {
      expect(other.state().lockedUntil).toBeNull();
      expect(await (await from('192.168.1.31', pin)).json()).toMatchObject({ access: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains itself to a plain browser without listing anything', async () => {
    const res = await hs('/');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('http://192.168.1.20:8738/heresphere');
    expect(html).not.toContain('SAVR');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('a new PIN shuts out old links', async () => {
    const old = await state();
    const lib = (await (await login('/heresphere', old.pin as string)).json()) as HsLibrary;
    const url = lib.library[0]?.list[0] as string;
    expect((await hs(url)).status).toBe(200);
    const fresh = await state({ newPin: true });
    expect(fresh.pin).not.toBe(old.pin);
    expect(fresh.enabled).toBe(true);
    expect((await hs(url)).status).toBe(404);
    expect(await (await login('/heresphere', old.pin as string)).json()).toMatchObject({
      access: -1,
    });
  });

  it('stops counting tries after five wrong PINs', async () => {
    const pin = (await state()).pin as string;
    const env = { incoming: { socket: { remoteAddress: '192.168.1.44' } } };
    const tryPin = (p: string) =>
      hs(
        '/heresphere',
        { method: 'POST', body: JSON.stringify({ username: 'q', password: p }) },
        env,
      );
    for (let i = 0; i < 5; i++) await tryPin('1');
    expect((await state()).wrongPin).toMatchObject({ ip: '192.168.1.44', count: 5 });
    expect(await (await tryPin(pin)).json()).toMatchObject({ access: -1 });
    // Another device is not locked out.
    expect(await (await login('/heresphere', pin)).json()).toMatchObject({ access: 1 });
    expect((await state()).wrongPin).toBeNull();
  });

  it('really listens, and stops when turned off', async () => {
    const s = await state();
    const base = `http://127.0.0.1:${s.port}`;
    const res = await fetch(`${base}/heresphere`, {
      method: 'POST',
      body: JSON.stringify({ username: 'quest', password: s.pin }),
    });
    const lib = (await res.json()) as HsLibrary;
    expect(lib.access).toBe(1);
    // Links point back at the address the headset used.
    expect(lib.library[0]?.list[0]?.startsWith(`${base}/heresphere/v/`)).toBe(true);
    const v = (await (await fetch(lib.library[0]?.list[0] as string)).json()) as {
      media: { sources: { url: string }[] }[];
    };
    const part = await fetch(v.media[0]?.sources[0]?.url as string, {
      headers: { range: 'bytes=0-9' },
    });
    expect(part.status).toBe(206);
    expect((await part.arrayBuffer()).byteLength).toBe(10);

    expect(await state({ enabled: false })).toMatchObject({ enabled: false, running: false });
    await expect(fetch(`${base}/heresphere`)).rejects.toThrow();
  });

  it('stays off when it is closed while it starts', async () => {
    const cfg = { ...f.deps.cfg, headsetPort: 0 };
    cfg.headset = { enabled: true, pin: '123456', secret: 'ab'.repeat(16) };
    const server = new HeadsetServer({ ...f.deps, cfg }, '127.0.0.1');
    const starting = server.apply();
    await server.close();
    await starting;
    expect(server.state().running).toBe(false);
    await server.apply(); // a setting that is saved at that moment
    expect(server.state().running).toBe(false);
  });

  it('never touched the library', () => {
    expect(snapshot(f.lib)).toEqual(before);
  });
});
