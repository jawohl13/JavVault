import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listTitles } from '../src/db/library-repo.js';
import { englishMade, lookForEnglish, measured, subtitleSpeed } from '../src/db/subtitle-repo.js';
import { InvalidSettingError, readSettings } from '../src/fs/settings.js';
import { runSync } from '../src/pipeline/sync.js';
import { createApp, type SubtitlePrograms } from '../src/server/app.js';
import { JobManager } from '../src/server/jobs.js';
import { type SubtitleList, SubtitleQueue } from '../src/server/subtitle-queue.js';
import { ToolError, WaitError } from '../src/subtitles/wait-error.js';
import { fixtureLibrary } from './fixture-library.js';

type Tools = Awaited<ReturnType<typeof fixtureLibrary>>['subtitleTools'];

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let jobs: JobManager;
let queue: SubtitleQueue;
let app: Hono;
let tools: Tools;

beforeEach(async () => {
  f = await fixtureLibrary({ extra: 3 });
  const [folder] = f.deps.cfg.folders;
  if (folder) folder.addSubtitles = true;
  f.deps.cfg.subtitles = { enabled: true, stopped: false };
  tools = { ...f.subtitleTools };
  jobs = new JobManager(f.deps);
  queue = new SubtitleQueue({ ...f.deps, jobs, tools, retryMs: 20 });
  app = createApp({
    ...f.deps,
    jobs,
    scraper: f.scraper(),
    r18: f.r18,
    subtitles: queue,
    fetchImpl: async (url, init) => {
      if (String(url).startsWith('https://api.groq.com/')) {
        const { Authorization } = (init as { headers: Record<string, string> }).headers;
        return Authorization === 'Bearer refused-key'
          ? new Response('', { status: 401 })
          : Response.json({ data: [{ id: 'other' }, { id: 'whisper-1' }, { id: 'llama' }] });
      }
      return String(url).endsWith('/api/tags')
        ? Response.json({ models: [{ name: 'gemma3:4b' }] })
        : Response.json({ message: { content: 'Hello.' } });
    },
    translateInCloud: async (cues) => cues.map(() => 'Cloud.'),
    checkCommand: async ({ args }) => {
      if (args.includes('--nope')) throw new InvalidSettingError('WhisperJAV doesn’t know --nope.');
    },
  });
  queue.resume();
});
afterEach(async () => {
  await queue.halt();
  await jobs.idle();
  f.dispose();
});

const call = async <T = SubtitleList>(url: string, body?: unknown): Promise<T> => {
  const res = await app.request(
    `http://127.0.0.1/api/subtitles${url}`,
    body === undefined
      ? undefined
      : { method: 'POST', headers: { 'x-jav-vr': '1' }, body: JSON.stringify(body) },
  );
  expect(res.status).toBeLessThan(300);
  return (await res.json()) as T;
};
const states = () => queue.list().items.map((i) => `${i.name}/${i.part} ${i.state}`);
const finished = () =>
  vi.waitFor(() => {
    expect(queue.status().now).toBeNull();
    expect(queue.status().counts.waiting).toBe(0);
  }, 15_000);
const srt = (id: string) => path.join(f.lib, `sett/JAV/${id}/${id}.srt`);
const card = (id: string) => listTitles(f.deps.db, f.deps.cfg.folders).find((t) => t.id === id);

/** WhisperJAV that goes on until it is told to finish, or stopped. */
function slow() {
  const { transcribe } = tools;
  let finish = () => undefined as undefined;
  const started = vi.fn();
  tools.transcribe = async (run) => {
    started(run.video);
    await new Promise<void>((resolve, reject) => {
      finish = () => void resolve() as undefined;
      run.signal?.addEventListener('abort', () => reject(new Error('Stopped')));
    });
    return transcribe(run);
  };
  return { started, finish: () => finish() };
}

describe('Which videos have English subtitles', () => {
  it('looks inside the files, per video, and only once', async () => {
    expect(card('SAVR-271')).toMatchObject({ noEnglish: 2, noEnglishSeconds: 1200, subs: null });
    const at = path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-1.srt');
    writeFileSync(at, '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
    await runSync(f.deps, { frames: false, scrape: false });
    expect(card('SAVR-271')).toMatchObject({ noEnglish: 1, noEnglishSeconds: 600 });
    const read = vi.spyOn(f.deps.src, 'createReadStream');
    await runSync(f.deps, { frames: false, scrape: false });
    expect(read).not.toHaveBeenCalled();
    writeFileSync(at, '1\n00:00:01,000 --> 00:00:02,000\nはい、そうです\n');
    await runSync(f.deps, { frames: false, scrape: false });
    expect(card('SAVR-271')).toMatchObject({ noEnglish: 2 });
  });

  it('gives a subtitle file to the video with the longest name that fits', async () => {
    const dir = 'sett/JAV/DSVR-101';
    f.put(`${dir}/DSVR-101.B.mp4`, 5500);
    writeFileSync(
      path.join(f.lib, dir, 'DSVR-101.B.en.srt'),
      '1\n00:00:01,000 --> 00:00:02,000\nHello\n',
    );
    await runSync(f.deps, { frames: false, scrape: false });
    const has = f.deps.db
      .prepare("SELECT path, english FROM files WHERE path LIKE '%DSVR-101%' ORDER BY path")
      .all() as { path: string; english: number }[];
    expect(has.map((x) => [path.basename(x.path), x.english])).toEqual([
      ['DSVR-101.B.mp4', 1],
      ['DSVR-101.mp4', 0],
    ]);
  });

  it('keeps what was made while it was looking', async () => {
    const { db, src } = f.deps;
    const at = path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-1.srt');
    writeFileSync(at, '1\n00:00:01,000 --> 00:00:02,000\nはい\n');
    const stat = src.stat.bind(src);
    vi.spyOn(src, 'stat').mockImplementation(async (p) => {
      const st = await stat(p);
      // Between looking at the file and saving what was found.
      englishMade(db, at.replace('.srt', '.mp4'), { path: at, rel: 'x', size: 99, mtimeMs: 1 });
      return st;
    });
    await lookForEnglish(db, src);
    expect(card('SAVR-271')).toMatchObject({ noEnglish: 1 });
  });
});

describe('The queue', () => {
  it('makes subtitles for every video of the titles that needs them', async () => {
    expect(await call('/add', { titles: ['SAVR-271', 'DSVR-101', 'NOPE-1'] })).toEqual({
      videos: 3,
    });
    await finished();
    expect(states()).toEqual(['SAVR-271/1 done', 'SAVR-271/2 done', 'DSVR-101/1 done']);
    expect(readFileSync(srt('DSVR-101'), 'utf8')).toContain('Yes');
    // The library knows without a scan, and a scan says the same.
    expect(card('DSVR-101')).toMatchObject({ noEnglish: 0, srt: 1 });
    await runSync(f.deps, { frames: false, scrape: false });
    expect(card('DSVR-101')).toMatchObject({ noEnglish: 0, srt: 1 });
  });

  it('makes them again for a title that has them, also after a failure and a restart', async () => {
    await call('/add', { titles: ['DSVR-101'] });
    await finished();
    const before = readFileSync(srt('DSVR-101'), 'utf8');
    tools.translate = async () => Promise.reject(new Error('broken'));
    expect(await call('/add', { titles: ['DSVR-101'] })).toEqual({ videos: 1 });
    await finished();
    expect(states()).toEqual(['DSVR-101/1 look']);
    expect(readFileSync(srt('DSVR-101'), 'utf8')).toBe(before);

    await queue.halt();
    tools = { ...tools, translate: async (l) => l.map(() => 'Newer') };
    queue = new SubtitleQueue({ ...f.deps, jobs, tools });
    queue.resume();
    queue.retry('all');
    await finished();
    expect(states()).toEqual(['DSVR-101/1 done']);
    expect(readFileSync(srt('DSVR-101'), 'utf8')).toContain('Newer');
  });

  it('leaves the English of a title alone while another video of it has none', async () => {
    const at = path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-1.srt');
    writeFileSync(at, '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
    await runSync(f.deps, { frames: false, scrape: false });
    expect(await call('/add', { titles: ['SAVR-271'] })).toEqual({ videos: 1 });
    await finished();
    expect(states()).toEqual(['SAVR-271/2 done']);
    expect(readFileSync(at, 'utf8')).toContain('Hello');
  });

  it('leaves folders alone where it may not save', async () => {
    const [folder] = f.deps.cfg.folders;
    if (folder) folder.addSubtitles = false;
    expect(card('DSVR-101')?.subsAllowed).toBe(false);
    expect(await call('/add', { titles: ['DSVR-101'] })).toEqual({ videos: 0 });
  });

  it('does nothing while it is turned off, and keeps the list', async () => {
    await call('/enabled', { enabled: false });
    await call('/add', { titles: ['DSVR-101'] });
    expect(queue.status()).toMatchObject({ enabled: false, now: null, counts: { waiting: 1 } });
    await call('/enabled', { enabled: true });
    await finished();
    expect(states()).toEqual(['DSVR-101/1 done']);
  });

  it('puts a title first, stops at once, and carries on', async () => {
    const w = slow();
    await call('/add', { titles: ['SAVR-271'] });
    await vi.waitFor(() => expect(w.started).toHaveBeenCalledTimes(1));
    await call('/add', { titles: ['DSVR-103'], first: true });
    expect(queue.list().items[0]?.name).toBe('DSVR-103');
    expect(queue.status().now).toMatchObject({ name: 'SAVR-271', part: 1, step: 'transcribing' });
    expect(card('SAVR-271')?.subs).toBe('waiting');

    expect((await call('/stop', {})).stopped).toBe(true);
    await vi.waitFor(() => expect(queue.status().now).toBeNull());
    expect(states()).toEqual(['DSVR-103/1 waiting', 'SAVR-271/1 waiting', 'SAVR-271/2 waiting']);
    // Another start of the app leaves it stopped.
    queue.resume();
    expect(queue.status().now).toBeNull();

    tools.transcribe = f.subtitleTools.transcribe;
    await call('/carry-on', {});
    await finished();
    expect(queue.status().counts.done).toBe(3);
  });

  it('goes on after a restart with the video it was working on', async () => {
    const w = slow();
    await call('/add', { titles: ['DSVR-101'] });
    await vi.waitFor(() => expect(w.started).toHaveBeenCalled());
    await queue.halt();
    expect(states()).toEqual(['DSVR-101/1 waiting']);
    const next = new SubtitleQueue({ ...f.deps, jobs, tools: f.subtitleTools });
    next.resume();
    await vi.waitFor(() => expect(next.status().counts.done).toBe(1));
  });

  it('clears the working files of a run that JavVault didn’t survive', async () => {
    const { storage } = f.deps;
    await storage.writeFile('subtitles/0123/work/out/sound.wav', 'big');
    await storage.writeFile('subtitles/0123/ja.srt', 'kept');
    await call('/add', { titles: ['DSVR-101'] });
    await finished();
    expect(storage.list('subtitles/0123')).toEqual(['ja.srt']);
  });

  it('says what went wrong with a video and tries it again', async () => {
    const { transcribe } = tools;
    tools.transcribe = async () => ({ code: 1, log: 'boom' });
    await call('/add', { titles: ['DSVR-101'] });
    await finished();
    const [item] = queue.list().items;
    expect(item).toMatchObject({ state: 'look', reason: expect.stringMatching(/code 1/) });
    expect(card('DSVR-101')?.subs).toBe('look');
    tools.transcribe = transcribe;
    await call('/retry', { ids: [item?.id] });
    await finished();
    expect(states()).toEqual(['DSVR-101/1 done']);
  });

  it('waits when something is missing, instead of failing every video', async () => {
    let ollama = false;
    tools.checkTranslator = async () => {
      if (!ollama) throw new WaitError('Ollama isn’t running.');
    };
    await call('/add', { titles: ['SAVR-271', 'DSVR-101'] });
    await vi.waitFor(() => expect(queue.status().problem).toBe('Ollama isn’t running.'));
    expect(queue.status().counts).toMatchObject({ waiting: 3, look: 0 });
    ollama = true;
    await finished();
    expect(queue.status()).toMatchObject({ problem: null, counts: { done: 3 } });
  });

  it('goes on with the next video when a translation keeps failing', async () => {
    const { translate } = tools;
    const why = [new ToolError('Ollama answered 500'), new WaitError('Ollama isn’t running.')];
    for (const err of why) {
      let tries = 0;
      tools.translate = async (...args) => {
        const { now } = queue.status();
        if (now?.name !== 'DSVR-101') return translate(...args);
        tries++;
        throw err;
      };
      await call('/remove', {});
      await call('/add', {
        titles: ['DSVR-101', err instanceof WaitError ? 'DSVR-103' : 'DSVR-102'],
      });
      await finished();
      expect(queue.status().counts).toMatchObject({ look: 1, done: 1 });
      // Ollama can have been restarted, so then it gets a few chances.
      expect(tries).toBe(err instanceof WaitError ? 3 : 1);
    }
  });

  it('forgets what waits in a folder that isn’t allowed any more', async () => {
    await call('/stop', {});
    await call('/add', { titles: ['SAVR-271', 'DSVR-101'] });
    const [folder] = f.deps.cfg.folders;
    if (folder) folder.addSubtitles = false;
    queue.resume();
    expect(states()).toEqual([]);
  });

  it('waits when a drive is full or goes away while it works', async () => {
    let what = 'full';
    const { translate } = tools;
    const away = vi.spyOn(f.deps.src, 'awayRoot');
    tools.translate = async (...args) => {
      if (what === 'full') throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
      if (what === 'away') {
        away.mockResolvedValue('E:\\');
        throw new Error('gone');
      }
      return translate(...args);
    };
    await call('/add', { titles: ['DSVR-101'] });
    await vi.waitFor(() => expect(queue.status().problem).toBe('A drive is full.'));
    what = 'away';
    await vi.waitFor(() => expect(queue.status().problem).toMatch(/E:.* isn’t available/));
    expect(queue.status().counts).toMatchObject({ waiting: 1, look: 0 });
    what = 'fine';
    away.mockRestore();
    await finished();
    expect(states()).toEqual(['DSVR-101/1 done']);
  });

  it('stops when WhisperJAV keeps failing', async () => {
    for (const id of ['DSVR-104', 'DSVR-105']) f.put(`sett/JAV/${id}/${id}.mp4`, 7000);
    await runSync(f.deps, { frames: false, scrape: false });
    tools.transcribe = async () => ({ code: 1, log: '' });
    await call('/add', { titles: ['DSVR-101', 'DSVR-102', 'DSVR-103', 'DSVR-104', 'DSVR-105'] });
    await vi.waitFor(() => expect(queue.status().stopped).toBe(true));
    expect(queue.status().counts).toMatchObject({ look: 3, waiting: 2 });
    expect(queue.status().problem).toMatch(/3 videos in a row/);
  });

  it('removes one, or everything, also what is being made', async () => {
    const w = slow();
    await call('/add', { titles: ['SAVR-271', 'DSVR-101'] });
    await vi.waitFor(() => expect(w.started).toHaveBeenCalled());
    const last = queue.list().items.at(-1);
    expect((await call('/remove', { ids: [last?.id] })).items).toHaveLength(2);
    expect((await call('/remove', {})).items).toHaveLength(0);
    await vi.waitFor(() => expect(queue.status().now).toBeNull());
    expect(card('SAVR-271')?.noEnglish).toBe(2);
  });

  it('forgets what is done when a new round starts', async () => {
    await call('/add', { titles: ['DSVR-101'] });
    await finished();
    await call('/add', { titles: ['DSVR-103'] });
    await finished();
    expect(states()).toEqual(['DSVR-103/1 done']);
  });
});

describe('How long it takes', () => {
  const times = () =>
    f.deps.db.prepare('SELECT count(*) FROM subtitle_times').pluck().get() as number;

  it('is known after one video, also in a new round and after a restart', async () => {
    expect(queue.status().speed).toBeNull();
    await call('/add', { titles: ['DSVR-101'] });
    await finished();
    const { speed } = queue.status();
    expect(speed).toBeGreaterThan(0);
    await queue.halt();
    queue = new SubtitleQueue({ ...f.deps, jobs, tools });
    expect(queue.status().speed).toBe(speed);
    const w = slow();
    queue.resume();
    queue.add(['DSVR-103']);
    await vi.waitFor(() => expect(w.started).toHaveBeenCalled());
    expect(queue.status()).toMatchObject({ speed, now: { elapsed: expect.any(Number) } });
    w.finish();
    await finished();
    expect(times()).toBe(2);
  });

  it('is measured again for another translator, model or command', async () => {
    await call('/add', { titles: ['DSVR-101'] });
    await finished();
    const { speed } = queue.status();
    for (const how of [
      { model: 'gemma3:4b' },
      { provider: 'deepl' as const },
      { command: 'whisperjav\n--other' },
    ]) {
      await queue.change(how);
      expect(queue.status().speed).toBeNull();
      await queue.change({ model: undefined, provider: undefined, command: undefined });
      expect(queue.status().speed).toBe(speed);
    }
  });

  it('doesn’t count a video that only had to be translated, or that failed', async () => {
    const { translate } = tools;
    tools.translate = async () => Promise.reject(new Error('broken'));
    await call('/add', { titles: ['DSVR-101'] });
    await finished();
    tools.translate = translate;
    await call('/retry', {});
    await finished();
    expect(states()).toEqual(['DSVR-101/1 done']);
    expect(times()).toBe(0);
  });

  it('goes by the last 20 videos', () => {
    const { db } = f.deps;
    measured(db, 'a', 100, 9000);
    measured(db, 'b', 100, 50);
    measured(db, 'a', 0, 10); // its length isn't known
    for (let i = 0; i < 20; i++) measured(db, 'a', 100, 10);
    expect(subtitleSpeed(db, 'a')).toBeCloseTo(0.1);
    expect(subtitleSpeed(db, 'b')).toBe(0.5);
    expect(times()).toBe(21);
  });
});

describe('Taking turns with an update', () => {
  it('lets an update go between two videos', async () => {
    const w = slow();
    await call('/add', { titles: ['SAVR-271'] });
    await vi.waitFor(() => expect(w.started).toHaveBeenCalledTimes(1));
    jobs.startSync();
    expect(jobs.get()).toMatchObject({ running: 'sync', step: expect.stringMatching(/subtitles/) });
    w.finish();
    await jobs.idle();
    expect(jobs.get().error).toBeNull();
    await vi.waitFor(() => expect(w.started).toHaveBeenCalledTimes(2));
    w.finish();
    await finished();
    expect(queue.status().counts.done).toBe(2);
  });

  it('an update takes over from the previews of an opened title', async () => {
    const w = slow();
    await call('/add', { titles: ['DSVR-101'] });
    await vi.waitFor(() => expect(w.started).toHaveBeenCalled());
    jobs.requestFrames('DSVR-103');
    expect(jobs.get().running).toBe('frames');
    jobs.startSync();
    expect(jobs.get().running).toBe('sync');
    expect(() => jobs.startSync()).toThrow(/already running/);
    w.finish();
    await jobs.idle();
    expect(jobs.get()).toMatchObject({ error: null, summary: expect.stringMatching(/./) });
    await finished();
  });

  it('can stop an update that hasn’t begun', async () => {
    const w = slow();
    await call('/add', { titles: ['DSVR-101'] });
    await vi.waitFor(() => expect(w.started).toHaveBeenCalled());
    jobs.startSync();
    jobs.stop();
    await jobs.idle();
    expect(jobs.get().summary).toMatch(/Stopped/);
    expect(queue.status().now).not.toBeNull();
    w.finish();
    await finished();
  });

  it('waits for an update that is running', async () => {
    jobs.startSync();
    await call('/add', { titles: ['DSVR-101'] });
    expect(queue.status()).toMatchObject({ now: null, problem: expect.stringMatching(/update/) });
    await finished();
    expect(jobs.get().error).toBeNull();
    expect(queue.status().counts.done).toBe(1);
  });
});

it('says which programs are missing', async () => {
  expect(await call<SubtitlePrograms>('/programs')).toMatchObject({
    translator: 'missing',
    download: null,
  });
});

describe('How they are made', () => {
  const saved = () => readSettings(f.deps.storage.dataDir).subtitles;

  it('takes another translator, and goes back', async () => {
    type P = SubtitlePrograms;
    expect(await call<P>('/change', { model: ' gemma3:4b ' })).toMatchObject({
      model: 'gemma3:4b',
      models: ['gemma3:4b'],
      translator: 'ready',
    });
    expect(saved()).toEqual({ enabled: true, stopped: false, model: 'gemma3:4b' });
    expect(await call('/test', {})).toMatchObject({ lines: [{ en: 'Hello.' }, {}, {}] });
    const back = await call<P>('/change', { model: null });
    expect(back).toMatchObject({ translator: 'missing', model: back.defaults.model });
    expect(saved()).toEqual({ enabled: true, stopped: false });
  });

  it('takes another command, unless WhisperJAV doesn’t know it', async () => {
    const send = (command: string | null) =>
      app.request('http://127.0.0.1/api/subtitles/change', {
        method: 'POST',
        headers: { 'x-jav-vr': '1' },
        body: JSON.stringify({ command }),
      });
    const res = await send('whisperjav "x.mp4" --mode fast --output-dir source');
    expect(await res.json()).toMatchObject({
      command: 'whisperjav\n--mode fast',
      leftOut: ['--output-dir'],
    });
    for (const bad of ['whisperjav --nope', 'format c:'])
      expect((await send(bad)).status).toBe(400);
    expect(saved()?.command).toBe('whisperjav\n--mode fast');
    // Turning it off and on keeps the choice; the status of the app doesn't carry it around.
    await queue.stop();
    expect(saved()).toMatchObject({ stopped: true, command: 'whisperjav\n--mode fast' });
    expect(queue.status()).not.toHaveProperty('command');
    await send(null);
    expect(saved()?.command).toBeUndefined();
  });

  it('takes a cloud service, checks its key and never hands the key out', async () => {
    type P = SubtitlePrograms;
    const send = (body: object) =>
      app.request('http://127.0.0.1/api/subtitles/change', {
        method: 'POST',
        headers: { 'x-jav-vr': '1' },
        body: JSON.stringify(body),
      });
    const mine = (p: P) => p.cloud.find((c) => c.id === 'groq');
    const chosen = await call<P>('/change', { provider: 'groq' });
    expect(chosen).toMatchObject({ provider: 'groq', translator: 'no-key' });
    const account = (more: object) => ({ account: { provider: 'groq', ...more } });
    for (const bad of [
      { provider: 'skynet' },
      { account: { provider: 'skynet', key: 'gsk-12345678' } },
      account({ key: 'a b' }),
      account({ key: 'refused-key' }),
      account({ model: 'no-key-yet' }),
    ]) {
      expect((await send(bad)).status).toBe(400);
    }
    expect(saved()).toEqual({ enabled: true, stopped: false, provider: 'groq' });
    const res = await send(account({ key: ' gsk-12345678 ' }));
    const text = await res.text();
    expect(text).not.toContain('gsk-');
    expect(JSON.parse(text)).toMatchObject({ translator: 'ready' });
    const other = await call<P>('/change', account({ model: 'llama' }));
    expect(mine(other)).toMatchObject({ hasKey: true, model: 'llama' });
    expect(await call('/cloud-models')).toEqual({ models: ['llama', 'other'], usage: null });
    expect(await call('/test', {})).toMatchObject({ lines: [{ en: 'Cloud.' }, {}, {}] });
    // The key stays for the next time.
    await call('/change', { provider: null, model: 'gemma3:4b' });
    expect(saved()).toMatchObject({ cloud: { groq: { key: 'gsk-12345678', model: 'llama' } } });
    expect(saved()?.provider).toBeUndefined();
    expect(mine(await call<P>('/change', account({ key: null })))?.hasKey).toBe(false);
    expect(saved()?.cloud).toEqual({});
    const damaged = { provider: 'gone', cloud: { gpt: { key: 1 }, glm: { key: 'glm-12345678' } } };
    const text2 = JSON.stringify({ subtitles: { enabled: true, ...damaged } });
    writeFileSync(path.join(f.deps.storage.dataDir, 'settings.json'), text2);
    expect(saved()).toEqual({
      enabled: true,
      stopped: false,
      cloud: { glm: { key: 'glm-12345678' } },
    });
  });

  it('doesn’t test the translator while subtitles are being made', async () => {
    const w = slow();
    await call('/add', { titles: ['DSVR-101'] });
    await vi.waitFor(() => expect(w.started).toHaveBeenCalled());
    const res = await app.request('http://127.0.0.1/api/subtitles/test', {
      method: 'POST',
      headers: { 'x-jav-vr': '1' },
      body: '{}',
    });
    expect(res.status).toBe(409);
    w.finish();
    await finished();
  });
});

it('follows a video that was moved', async () => {
  await call('/stop', {});
  await call('/add', { titles: ['DSVR-101'] });
  const { db } = f.deps;
  mkdirSync(path.join(f.lib, 'sett/NEW'));
  const { renameSync } = await import('node:fs');
  renameSync(path.join(f.lib, 'sett/JAV/DSVR-101'), path.join(f.lib, 'sett/NEW/DSVR-101'));
  await runSync(f.deps, { frames: false, scrape: false });
  expect(db.prepare('SELECT path FROM subtitle_queue').get()).toEqual({
    path: path.join(f.lib, 'sett/NEW/DSVR-101/DSVR-101.mp4'),
  });
});
