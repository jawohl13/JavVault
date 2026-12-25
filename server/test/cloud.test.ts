import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStorage } from '../src/fs/app-storage.js';
import { runTranslate, type TranslateRun } from '../src/media/whisperjav.js';
import type { Cue } from '../src/server/media.js';
import {
  type Cloud,
  checkCloud,
  chosenCloud,
  cloudModels,
  translateInCloud,
  tryKey,
  whatWentWrong,
} from '../src/subtitles/cloud.js';
import { PROVIDER_IDS } from '../src/subtitles/providers.js';
import { formatSrt } from '../src/subtitles/srt.js';
import { ToolError, WaitError } from '../src/subtitles/wait-error.js';

const KEY = 'sk-very-secret';
const cloud: Cloud = { id: 'deepseek', key: KEY, model: 'deepseek-flash' };
const answering = (status: number, body: unknown = {}) =>
  vi.fn(async () => Response.json(body, { status })) as unknown as typeof fetch;
const offline = (async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch;

describe('The API key', () => {
  it('belongs to the chosen service', () => {
    const on = { enabled: true, stopped: false };
    expect(chosenCloud({ ...on, cloud: { gpt: { key: KEY } } })).toBeNull();
    expect(chosenCloud({ ...on, provider: 'gpt' })?.key).toBeNull();
    expect(
      chosenCloud({ ...on, provider: 'gpt', cloud: { gpt: { key: KEY, model: 'x' } } }),
    ).toEqual({ id: 'gpt', key: KEY, model: 'x' });
  });

  it.each(PROVIDER_IDS)('is tried without translating: %s', async (id) => {
    expect(await tryKey(id, KEY, answering(200))).toBe('ok');
    expect(await tryKey(id, KEY, answering(401))).toBe('refused');
    expect(await tryKey(id, KEY, offline)).toBe('offline');
    // Too fast, or a list it may not see: that doesn't make it a wrong key.
    expect(await tryKey(id, KEY, answering(429))).toBe('ok');
  });

  it('knows how Google says no', async () => {
    const no = answering(400, { error: { message: 'API key not valid.' } });
    expect(await tryKey('gemini', KEY, no)).toBe('refused');
  });

  it('is needed before the long work starts', async () => {
    await expect(checkCloud({ ...cloud, key: null })).rejects.toThrow(/needs an API key/);
    await expect(checkCloud(cloud, answering(401))).rejects.toThrow(WaitError);
    await expect(checkCloud(cloud, offline)).rejects.toThrow(/can’t be reached/);
    await checkCloud(cloud, answering(200));
  });

  it('lists the models that can write', async () => {
    const google = {
      models: [
        { name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/aqa', supportedGenerationMethods: ['generateAnswer'] },
      ],
    };
    expect(await cloudModels({ ...cloud, id: 'gemini' }, answering(200, google))).toEqual([
      'gemini-b',
    ]);
    const openai = answering(200, { data: [{ id: 'gpt-b' }, { id: 'tts-1' }, { id: 'gpt-a' }] });
    expect(await cloudModels({ ...cloud, id: 'gpt' }, openai)).toEqual(['gpt-a', 'gpt-b']);
    expect(await cloudModels(cloud, offline)).toEqual([]);
    expect(await cloudModels({ ...cloud, key: null })).toEqual([]);
  });
});

describe('Translating with a cloud service', () => {
  let tmp: string;
  let storage: AppStorage;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-cloud-'));
    storage = new AppStorage(path.join(tmp, 'data'), [], { requireSeparateVolume: false });
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

  const cues: Cue[] = [
    [1, 3, 'はい'],
    [2, 4, 'いいえ'],
    [100, 104, 'もう\n帰るの？'],
  ];
  let ran: TranslateRun | undefined;
  /** whisperjav-translate that leaves this behind. */
  const translate = (english: Cue[] | null, log = '', onProgress?: () => void) =>
    translateInCloud(cues, {
      cloud,
      command: { exe: null },
      storage,
      home: 'subtitles/x',
      ...(onProgress ? { onProgress } : {}),
      run: async (r) => {
        ran = r;
        for (const line of log.split('\n')) r.onLine?.(line);
        if (english) writeFileSync(path.join(r.cwd, 'en.srt'), formatSrt(english));
        return { code: 0, log };
      },
    });

  it('gives every line its own translation', async () => {
    const onProgress = vi.fn();
    const log = `Scene 1 batch 1: 2 lines and 0 untranslated.\n${KEY}\nScene 2 batch 1: 0 lines and 1 untranslated.`;
    const english: Cue[] = [
      [1, 3, 'Yes'],
      [3, 4, 'No'],
      [100, 102, 'You are'],
      [102, 104, 'leaving?'],
    ];
    expect(await translate(english, log, onProgress)).toEqual(['Yes', 'No', 'You are leaving?']);
    expect(onProgress.mock.calls).toEqual([
      [0, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(ran?.env).toEqual({ DEEPSEEK_API_KEY: KEY, REMOVE_FILLER_WORDS: 'false' });
    expect(ran?.args.join(' ')).toContain('--provider deepseek --model deepseek-flash');
    expect(ran?.args.join(' ')).not.toContain(KEY);
    const kept = readFileSync(storage.path('subtitles/x/translate.log'), 'utf8');
    expect(kept).not.toContain(KEY);
    expect(storage.list('subtitles/x')).toEqual(['translate.log']);
  });

  it('leaves out what isn’t English', async () => {
    const english: Cue[] = [
      [1, 3, 'はい'],
      [100, 104, 'Leaving?'],
    ];
    expect(await translate(english)).toEqual([null, null, 'Leaving?']);
  });

  it('waits when it is about the account, else it is about the video', async () => {
    const failed = (why: string) =>
      translate(null, `WARNING:root:Error translating scene 1 batch 1: ${why}\nFailed: ja.srt`);
    await expect(failed('Client error: 402 Insufficient Balance')).rejects.toThrow(WaitError);
    await expect(failed('Client error: 402 Insufficient Balance')).rejects.toThrow(
      'DeepSeek: Client error: 402 Insufficient Balance',
    );
    await expect(failed('Server error: 503 busy')).rejects.toThrow(WaitError);
    await expect(failed('Client error: 403 flagged by moderation')).rejects.toThrow(ToolError);
    const why = 'Gemini request failure 429 RESOURCE_EXHAUSTED, retrying in 5 seconds...';
    const vague = 'Error translating scene 1 batch 1: Failed to communicate with provider';
    await expect(translate(null, `${why}\n${vague}`)).rejects.toThrow(
      'DeepSeek: 429 RESOURCE_EXHAUSTED',
    );
    await expect(translate(null)).rejects.toThrow(/nothing came back/);
    expect(whatWentWrong('all is well')).toBeNull();
  });

  it('doesn’t save a video that was broken off, and goes on from there', async () => {
    const work = () => storage.list('subtitles/x/translate');
    const most: Cue[] = [
      [1, 3, 'Yes'],
      [3, 4, 'No'],
    ];
    const broke = 'Error translating scene 2 batch 1: Client error: 402 Insufficient Balance';
    await expect(translate(most, broke)).rejects.toThrow(WaitError);
    writeFileSync(storage.path('subtitles/x/translate/ja.subtrans'), 'paid');
    await expect(translate(most, broke)).rejects.toThrow(WaitError);
    expect(work()).toContain('ja.subtrans');
    // Not with another text.
    cues.push([200, 201, 'はい']);
    await expect(translate(most, broke)).rejects.toThrow(WaitError);
    cues.pop();
    expect(work()).not.toContain('ja.subtrans');
    await translate([...most, [100, 104, 'Leaving?']]);
    expect(work()).toEqual([]);
  });

  it('says so when WhisperJAV has no translator', async () => {
    const command = { exe: path.join(tmp, 'whisperjav.exe') };
    await expect(runTranslate({ command, args: [], env: {}, cwd: tmp })).rejects.toThrow(WaitError);
  });
});
