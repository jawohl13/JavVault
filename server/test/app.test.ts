import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnlistedVideo } from '../src/db/extras-repo.js';
import type { TitleCard, TitleDetail } from '../src/db/library-repo.js';
import { StaticDir } from '../src/fs/static-dir.js';
import { openFolderCommand, playCommand, revealCommand } from '../src/media/launch.js';
import { createApp } from '../src/server/app.js';
import { JobManager, summarise } from '../src/server/jobs.js';
import { fixtureLibrary } from './fixture-library.js';

type Fixture = Awaited<ReturnType<typeof fixtureLibrary>>;
let f: Fixture;
let app: Hono;
let jobs: JobManager;
/** While set, making a frame waits for it: keeps a job running for as long as a test needs. */
let gate: Promise<void> | null = null;
let failLaunch = false;

const get = (url: string, headers: Record<string, string> = {}) =>
  app.request(`http://127.0.0.1:8737${url}`, { headers });
const post = (url: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  app.request(`http://127.0.0.1:8737${url}`, {
    method: 'POST',
    headers: { 'x-jav-vr': '1', ...headers },
    body: JSON.stringify(body),
  });
const cards = async () =>
  ((await (await get('/api/titles')).json()) as { titles: TitleCard[] }).titles;
const detail = async (id: string) => (await (await get(`/api/titles/${id}`)).json()) as TitleDetail;

/** Every file with its size and modification time. */
const snapshot = (dir: string) =>
  (readdirSync(dir, { recursive: true }) as string[])
    .sort()
    .map((p) => ({ p, s: statSync(path.join(dir, p)) }))
    .map(({ p, s }) => (s.isFile() ? [p, s.mtimeMs, s.size] : [p]));
let before: unknown;

beforeAll(async () => {
  f = await fixtureLibrary({
    extra: 3,
    grab: async () => {
      await gate;
      return f.still;
    },
  });
  before = snapshot(f.lib);
  jobs = new JobManager(f.deps);
  const web = path.join(f.tmp, 'web');
  mkdirSync(path.join(web, 'assets'), { recursive: true });
  writeFileSync(path.join(web, 'index.html'), '<p>shell</p>');
  writeFileSync(path.join(web, 'assets', 'a.js'), '1');
  writeFileSync(path.join(web, 'secret.txt'), 'x');
  app = createApp({
    scraper: f.scraper(),
    r18: f.r18,
    ...f.deps,
    jobs,
    web: new StaticDir(web),
    streams: false,
    launch: async (cmd) => {
      if (failLaunch) throw new Error('ENOENT');
      await f.launch(cmd);
    },
  });
}, 60_000);
afterAll(async () => {
  await jobs.idle();
  f.dispose();
});
beforeEach(() => {
  f.launched.length = 0;
  failLaunch = false;
});

describe('request guards', () => {
  it('refuses other host names (DNS rebinding)', async () => {
    expect((await get('/api/status', { host: 'evil.example' })).status).toBe(403);
    expect((await get('/api/status', { host: '127.0.0.1.evil.example' })).status).toBe(403);
    expect((await get('/api/status', { host: 'localhost:8737' })).status).toBe(200);
  });

  it('refuses actions without the custom header, before doing anything', async () => {
    const res = await post('/api/titles/SAVR-271/play', {}, { 'x-jav-vr': '' });
    expect(res.status).toBe(403);
    expect(f.launched).toEqual([]);
  });

  it('sends the security headers', async () => {
    const h = (await get('/')).headers;
    expect(h.get('content-security-policy')).toContain("default-src 'self'");
    expect(h.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(h.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('reading the library', () => {
  it('lists every title with what a card needs', async () => {
    const all = await cards();
    // The clip in the skipped folder isn't one of them.
    expect(all).toHaveLength(4);
    const t = all.find((x) => x.id === 'SAVR-271');
    expect(t).toMatchObject({
      title: 'Sample story 271',
      titleJa: '見本の物語 271',
      shelf: 'sett/GAL/Alice',
      parts: 2,
      srt: 1,
      width: 8192,
      duration: 1200,
      status: 'scraped',
      genres: ['Drama', 'Travel'],
    });
    expect(t?.scrub).toHaveLength(6);
    expect((await get(t?.cover?.small ?? '')).headers.get('content-type')).toBe('image/webp');
  });

  it('leaves out videos in a skipped folder, but says which', async () => {
    const { videos } = (await (await get('/api/unlisted')).json()) as { videos: UnlistedVideo[] };
    expect(videos).toEqual([
      {
        id: expect.stringMatching(/^o-[0-9a-f]{12}$/),
        name: 'holiday clip.mp4',
        folder: 'non',
        size: 4000,
        why: 'skipped',
      },
    ]);
    expect((await get(`/api/titles/${videos[0]?.id}`)).status).toBe(404);
  });

  it('returns parts, frames and subtitles for one title', async () => {
    const t = await detail('SAVR-271');
    expect(t.files.map((p) => p.frames.length)).toEqual([12, 12]);
    expect(t.files[0]).toMatchObject({ name: 'SAVR-271-1.mp4', layout: 'sbs', acodec: 'aac' });
    expect(t.subtitles).toHaveLength(1);
    expect(t.directors).toEqual(['Dir Ector']);
    expect(t.gallery).toBe(2);
    expect((await get('/api/titles/NOPE-1')).status).toBe(404);
    expect((await get('/api/titles/o-000000000000')).status).toBe(404);
  });

  it('reports status', async () => {
    expect(await (await get('/api/status')).json()).toMatchObject({
      counts: { titles: 4, scraped: 4, parts: 5 },
      job: { running: null, external: false },
      folders: [{ path: f.lib, type: 'auto' }],
    });
  });
});

describe('images and files', () => {
  it('never serves anything but cached pictures', async () => {
    for (const url of ['/img/library.db', '/img/covers/..%2flibrary.db', '/img/%', '/img/x.webp']) {
      expect((await get(url)).status, url).toBe(404);
    }
  });

  it('fetches a gallery picture once, then uses the cached copy', async () => {
    const url = '/img/gallery/SAVR-271/1';
    expect((await get(url)).status).toBe(200);
    const rel = (await detail('SAVR-271')).jacket?.replace(/^\/img\/|jacket\.jpg.*$/g, '');
    const cached = () =>
      readdirSync(path.join(f.deps.storage.dataDir, rel ?? '')).filter((x) => /^gallery-/.test(x));
    expect(cached()).toHaveLength(1);
    expect((await get(url)).status).toBe(200);
    expect(cached()).toHaveLength(1);
    expect((await get('/img/gallery/SAVR-271/9')).status).toBe(404);
  });

  it('serves the app and its client-side routes', async () => {
    expect(await (await get('/')).text()).toContain('shell');
    expect(await (await get('/title/SAVR-271')).text()).toContain('shell');
    expect((await get('/assets/a.js')).headers.get('cache-control')).toContain('immutable');
    expect((await get('/assets/gone.js')).status).toBe(404);
    expect((await get('/secret.txt')).status).toBe(404);
    expect((await get('/api/nope')).status).toBe(404);
  });
});

describe('playing', () => {
  it('plays a part, optionally from a timestamp', async () => {
    const res = await post('/api/titles/SAVR-271/play', { index: 1, start: 12.5 });
    expect(await res.json()).toEqual({ player: 'MPC-BE', startApplied: true });
    expect(f.launched[0]?.args).toEqual([
      path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-2.mp4'),
      '12500',
    ]);
  });

  it('plays all parts through a playlist in the data folder', async () => {
    await post('/api/titles/SAVR-271/play', { index: 'all' });
    const file = f.launched[0]?.args[0] ?? '';
    expect(file.startsWith(f.deps.storage.dataDir)).toBe(true);
    expect(readFileSync(file, 'utf8')).toMatch(/SAVR-271-1\.mp4\r\n.*SAVR-271-2\.mp4/);
  });

  it('explains what went wrong', async () => {
    expect((await post('/api/titles/NOPE-1/play')).status).toBe(404);
    expect((await post('/api/titles/SAVR-271/play', { index: 7 })).status).toBe(404);
    failLaunch = true;
    const res = await post('/api/titles/SAVR-271/play');
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('MPC-BE') });
  });

  it('says so when the file is gone', async () => {
    const file = path.join(f.lib, 'sett/JAV/DSVR-101/DSVR-101.mp4');
    renameSync(file, `${file}.away`);
    try {
      expect((await post('/api/titles/DSVR-101/play')).status).toBe(410);
    } finally {
      renameSync(`${file}.away`, file);
    }
    expect(f.launched).toEqual([]);
  });

  it('says so when the whole folder is away', async () => {
    renameSync(f.lib, `${f.lib}-off`);
    try {
      const all = await post('/api/titles/SAVR-271/play', { index: 'all' });
      for (const res of [all, await post('/api/titles/SAVR-271/reveal')]) {
        expect(res.status).toBe(410);
        expect(((await res.json()) as { error: string }).error).toMatch(/lib isn’t available/);
      }
    } finally {
      renameSync(`${f.lib}-off`, f.lib);
    }
  });

  it('shows the file in Explorer', async () => {
    expect((await post('/api/titles/SAVR-271/reveal')).status).toBe(200);
    expect(f.launched[0]).toMatchObject({ bin: 'explorer.exe', verbatim: true });
    expect((await post('/api/titles/NOPE-1/reveal')).status).toBe(404);
  });

  it('builds commands without a shell', () => {
    const player = { path: 'C:\\p.exe', args: ['{file}'], startArgs: ['{file}', '-s={s}'] };
    expect(playCommand(player, 'a $& b.mp4', 9.9).args).toEqual(['a $& b.mp4', '-s=9']);
    expect(playCommand({ ...player, path: null }, 'a.mp4', 9)).toEqual({
      bin: 'explorer.exe',
      args: ['"a.mp4"'],
      verbatim: true,
      startApplied: false,
    });
    expect(playCommand({ ...player, path: null }, 'E:\\a,b.mp4').args).toEqual(['"E:\\a,b.mp4"']);
    expect(openFolderCommand('E:\\').args).toEqual(['E:\\']);
    expect(revealCommand('C:\\a b.mp4').args).toEqual(['/select,"C:\\a b.mp4"']);
  });
});

describe('background jobs', () => {
  const frames = async (id: string) => (await detail(id)).files[0]?.framesStatus;

  it('makes previews on request; titles opened meanwhile jump the queue', async () => {
    let open = () => {};
    gate = new Promise((r) => {
      open = r;
    });
    expect((await post('/api/titles/DSVR-101/frames')).status).toBe(202);
    expect(jobs.get()).toMatchObject({ running: 'frames' });
    expect((await post('/api/titles/DSVR-102/frames')).status).toBe(202);
    expect((await post('/api/jobs/sync')).status).toBe(409);
    open();
    gate = null;
    await jobs.idle();
    expect([await frames('DSVR-101'), await frames('DSVR-102')]).toEqual(['done', 'done']);
    expect(jobs.get()).toMatchObject({ running: null, error: null, summary: '2 previews made' });
    expect((await post('/api/titles/NOPE-1/frames')).status).toBe(404);
  });

  it('refuses to start while another program has the lock', async () => {
    const lock = path.join(f.deps.storage.dataDir, 'jobs.lock');
    writeFileSync(lock, String(process.ppid));
    try {
      expect(jobs.get().external).toBe(true);
      expect((await post('/api/jobs/sync')).status).toBe(409);
    } finally {
      writeFileSync(lock, '999999');
    }
    expect(jobs.get().external).toBe(false);
  });

  it('can be stopped, and the next run carries on', async () => {
    let open = () => {};
    gate = new Promise((r) => {
      open = r;
    });
    await post('/api/titles/DSVR-103/frames');
    await post('/api/jobs/stop');
    expect(jobs.get().stopping).toBe(true);
    open();
    gate = null;
    await jobs.idle();
    expect(jobs.get().stopping).toBe(false);
    expect((await post('/api/jobs/sync')).status).toBe(202);
    await jobs.idle();
    expect(jobs.get().error).toBeNull();
    expect(await frames('DSVR-103')).toBe('done');
  });

  it('keeps the result of the last update when a title is opened', async () => {
    const quiet = new JobManager({
      ...f.deps,
      probe: async (p) => {
        if (p.includes('DSVR-103')) throw new Error('unreadable');
        return { ...(await (f.deps.probe as NonNullable<typeof f.deps.probe>)(p)) };
      },
    });
    f.deps.db.exec(
      "UPDATE files SET duration_s = NULL, probe_size = NULL WHERE title_key = 'DSVR-103'",
    );
    quiet.startSync();
    await quiet.idle();
    const { summary, warnings, finishedAt } = quiet.get();
    expect(summary).toBeTruthy();
    expect(warnings).toEqual([expect.stringMatching(/ffprobe failed.*DSVR-103/)]);
    // Nothing can be made for this one, so nothing starts.
    quiet.requestFrames('DSVR-103');
    expect(quiet.get()).toMatchObject({ running: null, summary, warnings, finishedAt });
    // For this one it can.
    f.deps.db.exec("UPDATE files SET frames_status = 'none' WHERE title_key = 'DSVR-101'");
    quiet.requestFrames('DSVR-101');
    expect(quiet.get().running).toBe('frames');
    await quiet.idle();
    expect(await frames('DSVR-101')).toBe('done');
    expect(quiet.get()).toMatchObject({ running: null, error: null, summary, warnings });
  });

  it('reports a failure instead of getting stuck', async () => {
    const broken = new JobManager({
      ...f.deps,
      src: {
        get roots() {
          throw new Error('drive went away');
        },
      } as never,
    });
    broken.startSync();
    await broken.idle();
    expect(broken.get()).toMatchObject({ running: null, error: 'drive went away' });
    await vi.waitFor(() => expect(f.deps.storage.lockedByOther()).toBeNull());
  });

  it('sums up an update in one line', () => {
    const base = {
      added: ['A'],
      moved: 2,
      removed: null,
      probed: 0,
      scraped: { scraped: 1 },
      frames: { done: 3, failed: 0, total: 3 },
      photos: 0,
      aborted: null,
    };
    expect(summarise(base)).toBe('1 new title · 2 files moved · 1 scraped · 3 previews made');
    expect(
      summarise({ ...base, added: [], moved: 0, scraped: null, frames: null, aborted: 'x' }),
    ).toBe('Stopped. Everything was already up to date');
  });
});

it('never changed the library folder', () => {
  expect(snapshot(f.lib)).toEqual(before);
});
