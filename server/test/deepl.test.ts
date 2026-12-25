import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStorage } from '../src/fs/app-storage.js';
import { checkCloud, translateInCloud, tryKey } from '../src/subtitles/cloud.js';
import { deeplUsage, translateWithDeepl } from '../src/subtitles/deepl.js';
import { ToolError, WaitError } from '../src/subtitles/wait-error.js';

const KEY = 'made-up:fx';
let tmp: string;
let storage: AppStorage;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-deepl-'));
  storage = new AppStorage(path.join(tmp, 'data'), [], { requireSeparateVolume: false });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

interface Asked {
  text: string[];
  context: string;
}
let asked: Asked[];
/** DeepL; `fail` can answer something else for the nth request. */
const deepl = (fail: (n: number) => Response | undefined = () => undefined) => {
  asked = [];
  return vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Asked;
    asked.push(body);
    const translations = body.text.map((t) => ({
      text: t === '残' ? '残' : t.replace('行', 'Line').replace('はい', 'Yes'),
    }));
    return fail(asked.length) ?? Response.json({ translations });
  }) as unknown as typeof fetch;
};
const lines = Array.from({ length: 60 }, (_, i) => (i === 3 ? '残' : `行\n${i}`));
const go = (http: typeof fetch, more: object = {}) =>
  translateWithDeepl(lines, { key: KEY, storage, home: 'subtitles/x', http, pauseMs: 1, ...more });
const status = (n: number) => new Response('{"message":"no"}', { status: n });

describe('DeepL', () => {
  it('translates every line, with the lines around it as context', async () => {
    const http = deepl();
    const onProgress = vi.fn();
    const en = await go(http, { onProgress });
    expect(en).toHaveLength(60);
    expect([en[0], en[3], en[59]]).toEqual(['Line 0', null, 'Line 59']);
    expect(asked.map((a) => a.text.length)).toEqual([25, 25, 10]);
    const context = asked[1]?.context.split('\n');
    expect([context?.[0], context?.at(-1)]).toEqual(['行 15', '行 54']);
    expect(onProgress.mock.calls.map(([n]) => n)).toEqual([0, 25, 50, 60]);
    const [url, init] = vi.mocked(http).mock.calls[0] ?? [];
    expect(url).toBe('https://api-free.deepl.com/v2/translate');
    expect(init?.headers).toMatchObject({ Authorization: `DeepL-Auth-Key ${KEY}` });
    expect(storage.list('subtitles/x')).toEqual([]);
  });

  it('goes on where it was when the characters ran out', async () => {
    await expect(go(deepl((n) => (n === 2 ? status(456) : undefined)))).rejects.toThrow(WaitError);
    expect((await go(deepl()))[0]).toBe('Line 0');
    expect(asked.map((a) => a.text.length)).toEqual([25, 10]);
  });

  it('tries again when it is busy, and waits when that lasts', async () => {
    expect(await go(deepl((n) => (n < 3 ? status(429) : undefined)))).toHaveLength(60);
    await expect(go(deepl(() => status(503)))).rejects.toThrow(WaitError);
    expect(asked).toHaveLength(4);
  });

  it('tells what is wrong', async () => {
    await expect(go(deepl(() => status(403)))).rejects.toThrow(/doesn’t accept this API key/);
    await expect(go(deepl(() => status(400)))).rejects.toThrow(ToolError);
    await expect(go(deepl(() => Response.json({ translations: [] })))).rejects.toThrow(ToolError);
    const offline = (async () => Promise.reject(new TypeError())) as typeof fetch;
    await expect(go(offline)).rejects.toThrow(WaitError);
    expect(await deeplUsage(KEY, offline)).toBeNull();
  });

  it('can be stopped', async () => {
    const ctrl = new AbortController();
    const http = deepl(() => {
      setTimeout(() => ctrl.abort(), 5);
      return status(429);
    });
    await expect(go(http, { signal: ctrl.signal, pauseMs: 60_000 })).rejects.toThrow('Stopped');
  });

  it('is used like the other services, without WhisperJAV', async () => {
    const cloud = { id: 'deepl', key: KEY, model: '' } as const;
    const run = vi.fn();
    const o = { cloud, command: { exe: null }, storage, home: 'subtitles/x', run, http: deepl() };
    expect(await translateInCloud([[1, 2, 'はい']], o)).toEqual(['Yes']);
    expect(run).not.toHaveBeenCalled();
    expect(await tryKey('deepl', KEY, async () => status(403))).toBe('refused');
    const usage = (used: number) => async () =>
      Response.json({ character_count: used, character_limit: 500_000 });
    await checkCloud(cloud, usage(1));
    await expect(checkCloud(cloud, usage(500_000))).rejects.toThrow(/used up/);
    expect(await deeplUsage(KEY, usage(7))).toEqual({ used: 7, limit: 500_000 });
  });
});
