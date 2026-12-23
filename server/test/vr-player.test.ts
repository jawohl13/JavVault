/** Phase 6: what counts as VR, the default video player, and duplicates the user keeps. */
import path from 'node:path';
import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Duplicates } from '../src/db/extras-repo.js';
import type { TitleCard } from '../src/db/library-repo.js';
import { type DefaultPlayer, defaultPlayer, parseOpenCommand } from '../src/media/default-app.js';
import { isVr, type VrFacts } from '../src/media/is-vr.js';
import { runSync } from '../src/pipeline/sync.js';
import { createApp } from '../src/server/app.js';
import { JobManager } from '../src/server/jobs.js';
import { fixtureLibrary } from './fixture-library.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const file = (name: string, width: number | null, height: number | null, size = 1) => ({
  name,
  size,
  width,
  height,
});
const facts = (over: Partial<VrFacts>): VrFacts => ({
  choice: null,
  folder: 'auto',
  genres: [],
  label: 'ABC',
  files: [file('ABC-123.mp4', 1920, 1080)],
  ...over,
});

describe('is it VR?', () => {
  it.each<[string, Partial<VrFacts>, boolean, string]>([
    ['a flat video', {}, false, 'shape'],
    ['side by side', { files: [file('ABC-123.mp4', 8192, 4096)] }, true, 'shape'],
    ['old side by side', { files: [file('ABC-123.mp4', 1920, 960)] }, true, 'shape'],
    ['top and bottom', { files: [file('ABC-123.mp4', 4096, 4096)] }, true, 'shape'],
    ['4:3', { files: [file('ABC-123.mp4', 640, 480)] }, false, 'shape'],
    ['4K', { files: [file('ABC-123.mp4', 3840, 2160)] }, false, 'shape'],
    ['a wide film', { files: [file('ABC-123.mp4', 1920, 1038)] }, false, 'shape'],
    ['not probed yet', { files: [file('ABC-123.mp4', null, null)] }, true, 'unknown'],
    [
      'the biggest part decides',
      { files: [file('a.mp4', 1920, 1080, 1), file('b.mp4', 8192, 4096, 9)] },
      true,
      'shape',
    ],
    ['DMM’s genre before the shape', { genres: ['Drama', 'VR Exclusive'] }, true, 'genre'],
    ['the Japanese genre', { genres: ['VR専用'] }, true, 'genre'],
    ['a label ending in VR', { label: 'SAVR' }, true, 'name'],
    ['a tag in the name', { files: [file('ABC-123_180_LR.mp4', 1920, 1080)] }, true, 'name'],
    ['a number in the ID is no tag', { files: [file('ABC-180.mp4', 1920, 1080)] }, false, 'shape'],
    ['1080p is no tag', { files: [file('ABC-123 1080p.mp4', 1920, 1080)] }, false, 'shape'],
    ['the genre before a non-VR folder', { folder: 'nonvr', genres: ['VR専用'] }, true, 'genre'],
    ['a non-VR folder', { folder: 'nonvr', label: 'SAVR' }, false, 'folder'],
    ['a VR folder', { folder: 'vr' }, true, 'folder'],
    ['the user before the folder', { folder: 'nonvr', choice: 'vr' }, true, 'choice'],
  ])('%s', (_, over, vr, reason) => {
    expect(isVr(facts(over))).toEqual({ vr, reason });
  });
});

describe('the default video player', () => {
  it('reads the program out of an open command', () => {
    expect(parseOpenCommand('"C:\\Program Files\\MPC-BE\\mpc-be64.exe" "%1"')).toEqual({
      name: 'MPC-BE',
      path: 'C:\\Program Files\\MPC-BE\\mpc-be64.exe',
      startArgs: ['{file}', '/start', '{ms}'],
    });
    expect(parseOpenCommand('C:\\VLC\\vlc.exe --one "%1"')?.startArgs[0]).toBe('--start-time={s}');
    expect(parseOpenCommand('"C:\\x\\Foo.exe" /open "%1"')).toMatchObject({
      name: 'Foo',
      startArgs: ['{file}'],
    });
    expect(parseOpenCommand('rundll32 foo.dll')).toBeNull();
    expect(parseOpenCommand('')).toBeNull();
  });

  it('asks Windows for the choice of this kind of file', async () => {
    const keys: string[] = [];
    const found = await defaultPlayer('E:\\a.MP4', async (key) => {
      keys.push(key);
      if (key.endsWith('.mp4\\UserChoice')) return 'mpc-be64.mp4';
      return key === 'HKCR\\mpc-be64.mp4\\shell\\open\\command'
        ? '"C:\\MPC\\mpc-be64.exe" "%1"'
        : null;
    });
    expect(found?.name).toBe('MPC-BE');
    expect(keys[0]).toContain('UserChoiceLatest');
    expect(await defaultPlayer('a.mp4', async () => 'evil\\..\\key')).toBeNull();
    expect(await defaultPlayer('no extension', async () => 'x')).toBeNull();
  });
});

describe('with a library', () => {
  let f: Awaited<ReturnType<typeof fixtureLibrary>>;
  let app: Hono;
  let system: DefaultPlayer | null;
  const post = (url: string, body: unknown = {}) =>
    app.request(`http://127.0.0.1${url}`, {
      method: 'POST',
      headers: { 'x-jav-vr': '1' },
      body: JSON.stringify(body),
    });
  const get = async <T>(url: string) =>
    (await app.request(`http://127.0.0.1${url}`)).json() as Promise<T>;
  const be: DefaultPlayer = {
    name: 'MPC-BE',
    path: 'C:\\MPC\\mpc-be64.exe',
    startArgs: ['{file}', '/start', '{ms}'],
  };

  beforeAll(async () => {
    f = await fixtureLibrary({ flat: true });
    f.deps.cfg.player = { path: null, args: ['{file}'], startArgs: ['{file}'] };
    app = createApp({
      ...f.deps,
      jobs: new JobManager(f.deps),
      scraper: f.scraper(),
      r18: f.r18,
      launch: f.launch,
      defaultPlayer: async () => system,
      streams: false,
    });
  });
  afterAll(() => f.dispose());
  beforeEach(() => {
    f.launched.length = 0;
    system = be;
  });

  it('hands a video to Windows as if it was double-clicked', async () => {
    const res = await post('/api/titles/SAVR-271/play', { index: 0 });
    expect(await res.json()).toEqual({ player: 'MPC-BE', startApplied: false });
    expect(f.launched[0]?.bin).toBe('explorer.exe');
  });

  it('starts that same player directly for a start time and for all parts', async () => {
    const res = await post('/api/titles/SAVR-271/play', { index: 1, start: 12.5 });
    expect(await res.json()).toEqual({ player: 'MPC-BE', startApplied: true });
    expect(f.launched[0]).toMatchObject({ bin: be.path });
    expect(f.launched[0]?.args.slice(1)).toEqual(['/start', '12500']);
    // Playlists can belong to another program than videos.
    await post('/api/titles/SAVR-271/play', { index: 'all' });
    expect(f.launched[1]?.bin).toBe(be.path);
    expect(f.launched[1]?.args[0]).toMatch(/now-playing\.m3u8$/);
  });

  it('still plays when Windows does not say which program it is', async () => {
    system = null;
    const res = await post('/api/titles/SAVR-271/play', { index: 0, start: 12 });
    expect(await res.json()).toEqual({ player: 'your default player', startApplied: false });
    expect(f.launched[0]?.bin).toBe('explorer.exe');
  });

  it('tells VR from flat', async () => {
    const { titles } = await get<{ titles: TitleCard[] }>('/api/titles');
    expect(Object.fromEntries(titles.map((t) => [t.id, t.vr]))).toEqual({
      'DSVR-101': true,
      'FLAT-100': false,
      'SAVR-271': true,
    });
  });

  it('asks about duplicates until told to keep them, and again when there is another', async () => {
    const dups = () => get<Duplicates>('/api/duplicates');
    const review = async () => (await get<{ review: number }>('/api/status')).review;
    const none = await review();
    f.put('sett/SSS/SAVR-271/SAVR-271-3.mp4', 3300);
    await runSync(f.deps, { frames: false });
    expect(await review()).toBe(none + 1);
    const group = (await dups()).titles[0]?.group as string;
    expect((await post('/api/duplicates/keep', { group, keep: true })).status).toBe(200);
    expect((await dups()).titles).toEqual([]);
    expect(await review()).toBe(none);
    await post('/api/duplicates/keep', { group, keep: false });
    expect((await dups()).titles).toHaveLength(1);
    await post('/api/duplicates/keep', { group, keep: true });
    f.put(path.join('sett/OLD/SAVR-271/SAVR-271-4.mp4'), 3400);
    await runSync(f.deps, { frames: false });
    expect((await dups()).titles[0]?.copies).toHaveLength(3);
    expect((await post('/api/duplicates/keep', { group: 'x' })).status).toBe(400);
  });
});
