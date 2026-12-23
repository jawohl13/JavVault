/** What phones and tablets can reach over the home network, and what they can't. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TitleCard, TitleDetail } from '../src/db/library-repo.js';
import { StaticDir } from '../src/fs/static-dir.js';
import { KeepAwake } from '../src/media/keep-awake.js';
import { runSync } from '../src/pipeline/sync.js';
import { createApp } from '../src/server/app.js';
import { HeadsetServer, type HeadsetState } from '../src/server/headset.js';
import { JobManager } from '../src/server/jobs.js';
import { type Cue, holdWhileSending, parseCues } from '../src/server/media.js';
import {
  deviceName,
  type SignInCode,
  SignInCodes,
  type SignInProblem,
  type WatchPart,
} from '../src/server/remote.js';
import { fixtureLibrary } from './fixture-library.js';

// A home network, also on a test machine without one.
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  networkInterfaces: () => ({
    vpn: [{ family: 'IPv4', internal: false, address: '172.27.0.1' }],
    lan: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }],
  }),
}));

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let pc: Hono;
let server: HeadsetServer;
let jobs: JobManager;
const holds = { now: 0, ever: 0 };

const HOST = '192.168.1.20:8738';
const from = (ip: string) => ({ incoming: { socket: { remoteAddress: ip } } });
let ip = '192.168.1.40';

const phone = (url: string, init: RequestInit = {}, env: unknown = from(ip)) =>
  server.app.request(
    `http://${HOST}${url}`,
    { ...init, headers: { host: HOST, ...(init.headers as Record<string, string>) } },
    env,
  );
const send = (url: string, data: unknown, cookie = '') =>
  phone(url, {
    method: 'POST',
    headers: { 'x-jav-vr': '1', cookie },
    body: JSON.stringify(data),
  });
const settings = async (change?: unknown) =>
  (await (
    await pc.request(
      'http://127.0.0.1:8737/api/headset',
      change === undefined
        ? {}
        : { method: 'POST', headers: { 'x-jav-vr': '1' }, body: JSON.stringify(change) },
    )
  ).json()) as HeadsetState;
const code = async () =>
  (await (await pc.request('http://127.0.0.1:8737/api/headset/code')).json()) as SignInCode | null;
const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? '';
const signIn = async () => {
  const { pin } = await settings();
  const res = await send('/api/session', { pin });
  expect(res.status).toBe(200);
  return cookieOf(res);
};
const get = (url: string, cookie: string, headers: Record<string, string> = {}) =>
  phone(url, { headers: { cookie, ...headers } });

beforeAll(async () => {
  f = await fixtureLibrary({ extra: 2, flat: true });
  f.put('sett/GAL/Alice/SAVR-271/SAVR-271-2.ja.srt', 20);
  writeFileSync(
    path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-1.srt'),
    '1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Hello</i>\r\nthere\r\n',
  );
  await runSync(f.deps, { frames: false });
  const dist = path.join(f.tmp, 'dist');
  mkdirSync(dist);
  writeFileSync(
    path.join(dist, 'index.html'),
    '<!doctype html><html lang="en" data-theme="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body></body></html>',
  );
  writeFileSync(path.join(dist, 'app.js'), '1');
  const web = new StaticDir(dist);
  const awake = new KeepAwake(() => {
    holds.now++;
    holds.ever++;
    return { kill: () => --holds.now >= 0 };
  }, 0);
  f.deps.cfg.headsetPort = 0;
  server = new HeadsetServer({ ...f.deps, web, awake }, '127.0.0.1');
  jobs = new JobManager(f.deps);
  pc = createApp({
    scraper: f.scraper(),
    r18: f.r18,
    ...f.deps,
    jobs,
    headset: server,
    launch: f.launch,
    web,
  });
  await settings({ phones: true });
}, 60_000);

afterAll(async () => {
  await server.close();
  await jobs.idle();
  f.dispose();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('signing in', () => {
  it('asks for the PIN, and keeps the phone signed in with a cookie', async () => {
    expect(await (await phone('/api/session')).json()).toEqual({ signedIn: false });
    expect((await phone('/api/titles')).status).toBe(401);
    const { pin } = await settings();
    const res = await send('/api/session', { pin: ` ${pin} ` });
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Strict/);
    expect(set).toMatch(/Max-Age=34560000/);
    const cookie = cookieOf(res);
    expect(await (await get('/api/session', cookie)).json()).toEqual({ signedIn: true });
    expect((await get('/api/titles', cookie)).status).toBe(200);
    expect((await settings()).lastSeen).toMatchObject({ ip, app: 'Browser' });
    // A changed cookie is no cookie.
    expect((await get('/api/titles', `${cookie}x`)).status).toBe(401);
    expect((await get('/api/titles', 'jv_session=a.b')).status).toBe(401);
  });

  it('counts wrong PINs, warns before the last one, then makes the phone wait', async () => {
    ip = '192.168.1.41';
    const wrong = async () =>
      (await (await send('/api/session', { pin: '000000x' })).json()) as SignInProblem;
    expect(await wrong()).toMatchObject({ problem: 'pin', left: 4 });
    await wrong();
    await wrong();
    expect(await wrong()).toMatchObject({ problem: 'pin', left: 1 });
    expect(await wrong()).toMatchObject({ problem: 'wait' });
    const { pin } = await settings();
    const res = await send('/api/session', { pin });
    expect(res.status).toBe(401);
    const { wait } = (await res.json()) as SignInProblem;
    expect(wait).toBeGreaterThan(4 * 60_000);
    expect(wait).toBeLessThanOrEqual(5 * 60_000);
    // Another phone isn't held up by it.
    ip = '192.168.1.40';
    await signIn();
  });

  it('lets a phone try again when the wait is over', async () => {
    ip = '192.168.1.42';
    const { pin } = await settings();
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now });
    for (let i = 0; i < 5; i++) await send('/api/session', { pin: '000000x' });
    vi.setSystemTime(now + 4.9 * 60_000);
    expect((await send('/api/session', { pin })).status).toBe(401);
    vi.setSystemTime(now + 5.1 * 60_000);
    // Wrong once more: it waits again, at once.
    expect(await (await send('/api/session', { pin: '1' })).json()).toMatchObject({
      problem: 'wait',
    });
    vi.setSystemTime(now + 10.2 * 60_000);
    expect((await send('/api/session', { pin })).status).toBe(200);
    // And with a clean slate.
    expect(await (await send('/api/session', { pin: '1' })).json()).toMatchObject({ left: 4 });
    await send('/api/session', { pin });
    ip = '192.168.1.40';
  });

  it('signs in with the code on the screen of the PC, once', async () => {
    const shown = (await code()) as SignInCode;
    expect(shown.url).toMatch(/^http:\/\/192\.168\.1\.20:\d+\/#k=/);
    expect(shown.path).toMatch(/^M\d+ \d+h1v1h-1z/);
    const secret = new URL(shown.url).hash.slice(3);
    expect(shown.url).not.toContain((await settings()).pin as string);
    expect((await code())?.url).toBe(shown.url);
    const res = await send('/api/session', { code: secret });
    expect(res.status).toBe(200);
    expect((await get('/api/titles', cookieOf(res))).status).toBe(200);
    const again = await send('/api/session', { code: secret });
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ problem: 'code' });
    expect((await code())?.url).not.toBe(shown.url);
  });

  it('replaces a code half way its life, and forgets old ones', () => {
    vi.useFakeTimers();
    const codes = new SignInCodes();
    const secret = () => codes.current('http://pc:1').url.split('#k=')[1] ?? '';
    const first = secret();
    vi.advanceTimersByTime(6 * 60_000);
    const second = secret();
    expect(second).not.toBe(first);
    expect(codes.take(first)).toBe(true); // still on its way when the picture changed
    vi.advanceTimersByTime(11 * 60_000);
    expect(codes.take(second)).toBe(false);
    expect(codes.take('')).toBe(false);
  });

  it('ends every session and code with a new PIN, and one with signing out', async () => {
    const cookie = await signIn();
    const shown = (await code()) as SignInCode;
    const { parts } = (await (await get('/api/titles/SAVR-271/watch', cookie)).json()) as {
      parts: WatchPart[];
    };
    await settings({ newPin: true });
    expect((await get('/api/titles', cookie)).status).toBe(401);
    expect((await phone(parts[0]?.link ?? '')).status).toBe(401);
    const secret = new URL(shown.url).hash.slice(3);
    expect((await send('/api/session', { code: secret })).status).toBe(401);
    const [leaves, stays] = [await signIn(), await signIn()];
    const out = await send('/api/session/end', {}, leaves);
    // Also for a copy of the cookie, and only for that phone.
    expect((await get('/api/titles', leaves)).status).toBe(401);
    expect((await get('/api/titles', stays)).status).toBe(200);
    expect(out.headers.get('set-cookie')).toMatch(/jv_session=;.*Max-Age=0/);
  });

  it('refuses other sites, other networks and other names', async () => {
    const { pin } = await settings();
    const bare = await phone('/api/session', { method: 'POST', body: JSON.stringify({ pin }) });
    expect(bare.status).toBe(403);
    expect((await phone('/api/session', {}, from('8.8.8.8'))).status).toBe(403);
    expect((await phone('/', { headers: { host: 'evil.example.com' } })).status).toBe(403);
    expect((await phone('/', { headers: { host: 'my-pc.local:8738' } })).status).toBe(200);
  });
});

describe('what a phone gets', () => {
  it('lists titles without anything about the disk', async () => {
    const cookie = await signIn();
    const { titles } = (await (await get('/api/titles', cookie)).json()) as {
      titles: TitleCard[];
    };
    expect(titles.map((t) => t.id)).toContain('SAVR-271');
    expect(new Set(titles.map((t) => t.vr))).toEqual(new Set([true, false]));
    const res = await get('/api/titles/SAVR-271', cookie);
    const text = await res.text();
    const t = JSON.parse(text) as TitleDetail;
    expect(t.files.map((x) => x.name)).toEqual(['Part 1.mp4', 'Part 2.mp4']);
    expect(t.folders).toEqual([]);
    expect(text).not.toMatch(/SAVR-271-\d|\\\\/);
    expect(await (await get('/api/status', cookie)).json()).toEqual({
      revision: expect.any(String),
    });
    expect((await get('/api/titles/NOPE-1', cookie)).status).toBe(404);
    // Neither page has more fields than the ones that were chosen.
    expect(Object.keys(titles[0] ?? {}).sort()).toMatchSnapshot('card');
    expect(Object.keys(t).sort()).toMatchSnapshot('title');
  });

  it('sends pictures only when signed in', async () => {
    const cookie = await signIn();
    const t = (await (await get('/api/titles/SAVR-271', cookie)).json()) as TitleDetail;
    const src = t.cover?.small ?? '';
    expect((await get(src, cookie)).headers.get('content-type')).toMatch(/^image\//);
    expect((await phone(src)).status).toBe(401);
    expect((await get('/img/gallery/SAVR-271/0', cookie)).status).toBe(200);
    expect((await get('/img/../settings.json', cookie)).status).toBe(404);
  });

  it('streams a part in pieces, with the cookie or a link for that part only', async () => {
    const cookie = await signIn();
    const { parts } = (await (await get('/api/titles/SAVR-271/watch', cookie)).json()) as {
      parts: WatchPart[];
    };
    const [one, two] = parts as [WatchPart, WatchPart];
    expect(one.layout).toBe('sbs');
    const piece = await get(one.url, cookie, { range: 'bytes=0-9' });
    expect(piece.status).toBe(206);
    expect(piece.headers.get('content-range')).toBe('bytes 0-9/3000');
    expect((await piece.arrayBuffer()).byteLength).toBe(10);
    expect((await phone(one.url)).status).toBe(401);
    expect(one.link).toContain('/0/SAVR-271-1.mp4?');
    const linked = await phone(one.link);
    expect(linked.status).toBe(200);
    expect((await linked.arrayBuffer()).byteLength).toBe(3000);
    // The same signature opens nothing else, and not for longer.
    expect((await phone(one.link.replace('/0/', '/1/'))).status).toBe(401);
    expect((await phone(one.link.replace(/e=\d/, 'e=9'))).status).toBe(401);
    vi.useFakeTimers({ now: Date.now() + 7 * 3600_000, toFake: ['Date'] });
    expect((await phone(two.link)).status).toBe(401);
    vi.useRealTimers();
    expect((await get('/api/video/SAVR-271/9', cookie)).status).toBe(404);
    // The PC was kept awake meanwhile, and isn't any more.
    expect(holds.ever).toBeGreaterThan(0);
    await vi.waitFor(() => expect(holds.now).toBe(0));
  });

  it('gives each part its own subtitles, as lines', async () => {
    const cookie = await signIn();
    const { parts } = (await (await get('/api/titles/SAVR-271/watch', cookie)).json()) as {
      parts: WatchPart[];
    };
    expect(parts.map((p) => p.subtitles.length)).toEqual([1, 1]);
    expect(parts[1]?.subtitles[0]).toMatchObject({ label: 'Japanese', lang: 'ja' });
    // Its name doesn't say so, but its lines do. Also after another update.
    expect(parts[0]?.subtitles[0]).toMatchObject({ label: 'English', lang: 'en' });
    const res = await get(parts[0]?.subtitles[0]?.url ?? '', cookie);
    expect(await res.json()).toEqual({ cues: [[1.5, 3, 'Hello\nthere']] });
    expect((await get('/api/subtitles/SAVR-271/9', cookie)).status).toBe(404);
  });

  it('refuses everything that acts on the PC', async () => {
    const cookie = await signIn();
    const source = readFileSync(new URL('../src/server/app.ts', import.meta.url), 'utf8');
    const runtime = readFileSync(new URL('../src/server/runtime.ts', import.meta.url), 'utf8');
    const routes = [...`${source}${runtime}`.matchAll(/\.(get|post)\(\s*'(\/api\/[^'*]+)'/g)].map(
      (m) => ({ method: m[1] as string, url: (m[2] as string).replace(':id', 'SAVR-271') }),
    );
    expect(routes.length).toBeGreaterThan(30);
    const allowed = ['get /api/status', 'get /api/titles', 'get /api/titles/SAVR-271'];
    for (const { method, url } of routes) {
      if (allowed.includes(`${method} ${url}`)) continue;
      const res = await (method === 'get' ? get(url, cookie) : send(url, {}, cookie));
      expect(res.status, `${method} ${url}`).toBe(404);
    }
    expect(f.launched).toEqual([]);
  });

  it('serves the web app marked as a phone, blurred at once when it was before', async () => {
    const page = await phone('/title/SAVR-271');
    const html = await page.text();
    expect(html).toMatch(/<html lang="en" data-remote data-theme="dark">/);
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('content="Library"');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    const on = await send('/api/discreet', { on: true }, await signIn());
    expect(await (await get('/', cookieOf(on))).text()).toContain('data-discreet-kept');
    expect((await phone('/app.js')).status).toBe(200);
    // The PC's own page isn't changed.
    expect(await (await pc.request('http://127.0.0.1:8737/')).text()).not.toContain('data-remote');
    expect(await (await phone('/headset')).text()).toContain('/heresphere');
  });
});

describe('the two switches', () => {
  it('work apart: phones without headset, headset without phones, neither', async () => {
    const cookie = await signIn();
    const { pin } = await settings();
    const quest = () =>
      phone('/heresphere', {
        method: 'POST',
        body: JSON.stringify({ username: 'quest', password: pin }),
      });
    expect((await quest()).status).toBe(403);
    expect(await (await phone('/headset')).text()).toContain('switched off now');
    expect((await settings({ enabled: true, phones: false })).phones).toBe(false);
    expect((await quest()).status).toBe(200);
    expect((await get('/api/titles', cookie)).status).toBe(403);
    expect((await send('/api/session', { pin })).status).toBe(403);
    expect((await get('/img/actresses/1.jpg', cookie)).status).toBe(404);
    expect(await code()).toBeNull();
    expect(await (await phone('/')).text()).toContain('switched off on the PC');
    expect((await settings({ enabled: false })).running).toBe(false);
    expect((await phone('/')).status).toBe(403);
    // Choosing headset folders leaves the phones' switch alone.
    await settings({ phones: true });
    await pc.request('http://127.0.0.1:8737/api/headset/folders', {
      method: 'POST',
      headers: { 'x-jav-vr': '1' },
      body: JSON.stringify({ folders: ['recent'] }),
    });
    expect((await settings()).phones).toBe(true);
    expect((await get('/api/titles', cookie)).status).toBe(200);
  });
});

describe('helpers', () => {
  it('read subtitles of all sorts', () => {
    const cues = (s: string | Buffer): Cue[] => parseCues(Buffer.from(s as string));
    expect(cues('WEBVTT\n\n00:01.000 --> 00:02.500 line:0\nHi\n')).toEqual([[1, 2.5, 'Hi']]);
    expect(cues('\uFEFF1\n01:00:00,5 --> 01:00:01,000\n{\\an8}Up\n')).toEqual([
      [3600.5, 3601, 'Up'],
    ]);
    expect(cues('2\n00:00:05,000 --> 00:00:04,000\nBack\n\nnonsense')).toEqual([]);
    const sjis = Buffer.concat([
      Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n'),
      Buffer.from([0x82, 0xa0]), // あ
    ]);
    expect(cues(sjis)[0]?.[2]).toBe('あ');
    // An old English file, and one long broken line that must not take seconds.
    const latin = Buffer.from(
      '1\n00:00:01,000 --> 00:00:02,000\ndon\x92t know, caf\xe9\n',
      'latin1',
    );
    expect(cues(latin)[0]?.[2]).toBe('don’t know, café');
    const before = Date.now();
    cues(`1\n00:00:01,000 --> 00:00:02,000\n${'<'.repeat(500_000)}${'{\\'.repeat(500_000)}`);
    expect(Date.now() - before).toBeLessThan(1000);
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nあ', 'utf16le'),
    ]);
    expect(cues(utf16)[0]?.[2]).toBe('あ');
  });

  it('name devices', () => {
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)')).toBe('iPhone');
    expect(deviceName('Mozilla/5.0 (Linux; Android 16; Pixel 10) Mobile')).toBe('Android phone');
    expect(deviceName('Mozilla/5.0 (Linux; Android 16; Tab)')).toBe('Android tablet');
    expect(deviceName('Mozilla/5.0 (Macintosh)')).toBe('iPad or Mac');
    expect(deviceName('Mozilla/5.0 (iPad)')).toBe('iPad');
    expect(deviceName('X OculusBrowser Android')).toBe('Quest browser');
  });

  it('let the PC sleep when a video is paused for long', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const hold = vi.fn(() => release);
    const end = { now: () => undefined as unknown };
    const stream = {
      bytesRead: 0,
      once: (_: string, done: () => void) => {
        end.now = done;
        return stream;
      },
    };
    holdWhileSending(stream as never, { hold }, 5000);
    for (let i = 0; i < 20; i++) {
      stream.bytesRead += 10;
      vi.advanceTimersByTime(1000);
    }
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(release).toHaveBeenCalledOnce();
    stream.bytesRead += 10; // goes on
    vi.advanceTimersByTime(1000);
    expect(hold).toHaveBeenCalledTimes(2);
    end.now();
    expect(release).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stay awake while anyone watches, and a little longer', () => {
    vi.useFakeTimers();
    const kill = vi.fn(() => true);
    const start = vi.fn(() => ({ kill }));
    const awake = new KeepAwake(start, 1000);
    const one = awake.hold();
    const two = awake.hold();
    one();
    one(); // twice is once
    vi.advanceTimersByTime(5000);
    expect(kill).not.toHaveBeenCalled();
    two();
    vi.advanceTimersByTime(500);
    const three = awake.hold();
    vi.advanceTimersByTime(5000);
    expect(kill).not.toHaveBeenCalled();
    three();
    vi.advanceTimersByTime(1000);
    expect(kill).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
  });
});
