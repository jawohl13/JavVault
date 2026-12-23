import { readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSettings } from '../src/fs/settings.js';
import { createApp } from '../src/server/app.js';
import { JobManager } from '../src/server/jobs.js';
import { fixtureLibrary } from './fixture-library.js';

describe('playing without a desktop', () => {
  let f: Awaited<ReturnType<typeof fixtureLibrary>>;
  let app: Hono;
  const HOST = 'http://127.0.0.1:8757';
  const get = (url: string, headers: Record<string, string> = {}) =>
    app.request(url.startsWith('http') ? url : HOST + url, {
      headers: { host: '127.0.0.1:8757', ...headers },
    });
  const play = async (id: string, body: unknown) =>
    app.request(`${HOST}/api/titles/${id}/play`, {
      method: 'POST',
      headers: { 'x-jav-vr': '1' },
      body: JSON.stringify(body),
    });
  const playlist = async (body: unknown) => {
    const r = (await (await play('SAVR-271', body)).json()) as { playlist: string };
    return get(r.playlist);
  };

  beforeAll(async () => {
    f = await fixtureLibrary();
    app = createApp({
      ...f.deps,
      jobs: new JobManager(f.deps),
      scraper: f.scraper(),
      r18: f.r18,
      launch: f.launch,
      streams: true,
    });
  });
  afterAll(() => f.dispose());

  it('gives a playlist of one part that streams the video', async () => {
    const res = await playlist({ index: 1, start: 12.5 });
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="SAVR-271.m3u8"');
    const lines = (await res.text()).trim().split('\r\n');
    expect(lines).toEqual([
      '#EXTM3U',
      '#EXTINF:600,SAVR-271-2.mp4',
      '#EXTVLCOPT:start-time=12',
      `${HOST}/stream/SAVR-271/1/SAVR-271-2.mp4`,
    ]);
    const file = readFileSync(path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-2.mp4'));
    const all = await get(lines[3] ?? '');
    expect(all.headers.get('content-type')).toBe('video/mp4');
    expect(all.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(Buffer.from(await all.arrayBuffer()).equals(file)).toBe(true);
    const some = await get(lines[3] ?? '', { range: 'bytes=10-19' });
    expect(some.status).toBe(206);
    expect(some.headers.get('content-range')).toBe(`bytes 10-19/${file.length}`);
    expect(f.launched).toEqual([]);
  });

  it('lists every part for "all"', async () => {
    const text = await (await playlist({ index: 'all', start: 5 })).text();
    expect(text.match(/^http.*$/gm)?.map((u) => u.trim().split('/').pop())).toEqual([
      'SAVR-271-1.mp4',
      'SAVR-271-2.mp4',
    ]);
    expect(text).not.toContain('start-time');
  });

  it('names the files themselves in a folder the computer has too', async () => {
    const save = (pcFolders: unknown) =>
      app.request(`${HOST}/api/settings`, {
        method: 'POST',
        headers: { 'x-jav-vr': '1' },
        body: JSON.stringify({ pcFolders }),
      });
    const urls = async () =>
      (await (await playlist({ index: 1, start: 5 })).text()).trim().split('\r\n').slice(2);
    const rel = 'sett/GAL/Alice/SAVR-271/SAVR-271-2.mp4';
    const win = rel.replaceAll('/', '\\');
    for (const [typed, file] of [
      ['E:/Videos/', `E:\\Videos\\${win}`],
      ['"E:\\"', `E:\\${win}`],
      ['\\\\NAS\\動画', `\\\\NAS\\動画\\${win}`],
      ['/home/me/videos', `/home/me/videos/${rel}`],
    ] as const) {
      expect((await save({ [f.lib]: typed })).status).toBe(200);
      expect(await urls()).toEqual(['#EXTVLCOPT:start-time=5', file]);
    }
    for (const bad of ['Videos', 'http://x/y', 'E:\\a\r\nhttp://x']) {
      expect((await save({ [f.lib]: bad })).status).toBe(400);
    }
    expect(readSettings(f.deps.cfg.dataDir).pcFolders).toEqual({ [f.lib]: '/home/me/videos' });
    expect((await save({ [f.lib]: ' ' })).status).toBe(200);
    expect((await urls())[1]).toMatch(/^http:/);
  });

  it('refuses what isn’t there, and other host names', async () => {
    expect((await play('NOPE-1', {})).status).toBe(404);
    expect((await play('SAVR-271', { index: 7 })).status).toBe(404);
    expect((await get('/api/titles/SAVR-271/playlist.m3u8?part=7')).status).toBe(404);
    for (const n of ['7', 'x', '-1']) {
      expect((await get(`/stream/SAVR-271/${n}/a.mp4`)).status).toBe(404);
    }
    const evil = await get('/stream/SAVR-271/0/a.mp4', { host: 'evil.example' });
    expect(evil.status).toBe(403);
    const file = path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-1.mp4');
    renameSync(file, `${file}.away`);
    try {
      expect((await play('SAVR-271', { index: 0 })).status).toBe(410);
    } finally {
      renameSync(`${file}.away`, file);
    }
  });
});
