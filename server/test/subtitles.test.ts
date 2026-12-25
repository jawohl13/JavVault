import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { open, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStorage, UnsafeWriteError } from '../src/fs/app-storage.js';
import { type LibraryFolder, readFolders } from '../src/fs/config.js';
import { OutsideLibraryError, ReadonlySource } from '../src/fs/readonly-source.js';
import type { SubtitleSettings } from '../src/fs/settings.js';
import { SubtitleWriteError, saveSubtitles } from '../src/fs/subtitle-writer.js';
import { makeSubtitles, type SubtitleTools } from '../src/pipeline/subtitles.js';
import { parseCues } from '../src/server/media.js';
import { languageOf } from '../src/subtitles/language.js';
import { formatSrt } from '../src/subtitles/srt.js';
import {
  buildPrompt,
  checkTranslator,
  MODEL,
  readAnswer,
  translateLines,
  wordList,
} from '../src/subtitles/translate.js';
import { ToolError, WaitError } from '../src/subtitles/wait-error.js';

let tmp: string;
let library: string;
let dir: string;
let video: string;

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-subtitles-'));
  library = path.join(tmp, 'library');
  dir = path.join(library, 'GAG-001');
  video = path.join(dir, 'GAG-001.mp4');
  mkdirSync(dir, { recursive: true });
  writeFileSync(video, 'video');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const folder = (more: Partial<LibraryFolder> = {}): LibraryFolder => ({
  path: library,
  name: '',
  type: 'auto',
  skip: [],
  sameDrive: true,
  addSubtitles: true,
  ...more,
});
const config = (more: Partial<LibraryFolder> = {}) => ({
  folders: [folder(more)],
  videoExtensions: ['.mp4'],
});

describe('Adding subtitles to the library', () => {
  it('adds one new file, named after the video', async () => {
    expect(await saveSubtitles(config(), video, 'text')).toBe(path.join(dir, 'GAG-001.srt'));
    expect(readdirSync(dir).sort()).toEqual(['GAG-001.mp4', 'GAG-001.srt']);
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toBe('text');
    expect(readFileSync(video, 'utf8')).toBe('video');
  });

  it('never writes over a file nobody has looked at', async () => {
    const srt = path.join(dir, 'GAG-001.srt');
    writeFileSync(srt, 'mine');
    await expect(saveSubtitles(config(), video, 'text')).rejects.toThrow(/already a file/);
    await expect(saveSubtitles(config(), video, 'text', Buffer.from('mime'))).rejects.toThrow(
      /was changed/,
    );
    expect(readFileSync(srt, 'utf8')).toBe('mine');
  });

  it.each(['old', 'a much longer old text'])('replaces a file it was shown: %s', async (old) => {
    writeFileSync(path.join(dir, 'GAG-001.srt'), old);
    await saveSubtitles(config(), video, 'new text', Buffer.from(old));
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toBe('new text');
    expect(readdirSync(dir).sort()).toEqual(['GAG-001.mp4', 'GAG-001.srt']);
  });

  it('does not bring back a file that was to be replaced and is gone', async () => {
    await expect(saveSubtitles(config(), video, 'x', Buffer.from('old'))).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['GAG-001.mp4']);
  });

  it('only one of two at the same moment gets the name', async () => {
    const both = await Promise.allSettled([
      saveSubtitles(config(), video, 'one'),
      saveSubtitles(config(), video, 'two'),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('refuses folders where it is not allowed, and it is off unless turned on', async () => {
    const off = readFolders({ libraryRoots: [library] }, tmp);
    const cfg = { folders: off, videoExtensions: ['.mp4'] };
    await expect(saveSubtitles(cfg, video, 'text')).rejects.toThrow(/not allowed/);
    const on = readFolders({ libraryRoots: [{ path: library, addSubtitles: true }] }, tmp);
    expect(on[0]?.addSubtitles).toBe(true);
  });

  it.each([
    ['a file that is not a video', () => path.join(dir, 'GAG-001.txt')],
    ['a video that is not there', () => path.join(dir, 'GAG-002.mp4')],
    ['a folder', () => path.join(dir, 'folder.mp4')],
    ['a video outside the library', () => path.join(tmp, 'other.mp4')],
    ['a way out of the library', () => path.join(library, '..', 'other.mp4')],
  ])('refuses %s', async (_, target) => {
    writeFileSync(path.join(dir, 'GAG-001.txt'), '');
    writeFileSync(path.join(tmp, 'other.mp4'), '');
    mkdirSync(path.join(dir, 'folder.mp4'));
    const before = [readdirSync(dir), readdirSync(tmp)];
    await expect(saveSubtitles(config(), target(), 'x')).rejects.toBeInstanceOf(SubtitleWriteError);
    expect([readdirSync(dir), readdirSync(tmp)]).toEqual(before);
  });

  // The same folder through Windows' own share of the drive, the way a NAS is reached.
  const share = `\\\\localhost\\${os.tmpdir().replace(':', '$')}`;
  it.skipIf(!existsSync(share))('saves and replaces on a network drive', async () => {
    const root = library.replace(os.tmpdir(), share);
    const there = path.join(root, path.relative(library, video));
    const cfg = config({ path: root });
    const srt = await saveSubtitles(cfg, there, 'text');
    expect(srt.startsWith(share)).toBe(true);
    await saveSubtitles(cfg, there, 'new', Buffer.from('text'));
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toBe('new');
    expect(readdirSync(dir).sort()).toEqual(['GAG-001.mp4', 'GAG-001.srt']);
  });

  it('says so when it may not write there', async () => {
    const srt = path.join(dir, 'GAG-001.srt');
    writeFileSync(srt, 'old');
    chmodSync(srt, 0o444);
    const save = saveSubtitles(config(), video, 'new', Buffer.from('old'));
    await expect(save).rejects.toMatchObject({
      message: expect.stringContaining('doesn’t let JavVault save files in'),
      code: expect.stringMatching(/^E(PERM|ACCES)$/),
    });
    expect(readFileSync(srt, 'utf8')).toBe('old');
    chmodSync(srt, 0o666);
  });

  describe('when the drive fails halfway', () => {
    const srt = () => path.join(dir, 'GAG-001.srt');
    /** The next `times` writes fail, after having written something. */
    async function failing(times: number) {
      const file = await open(video, 'r');
      const proto = Object.getPrototypeOf(file) as typeof file;
      await file.close();
      const write = proto.write;
      let left = times;
      return vi.spyOn(proto, 'write').mockImplementation(async function (
        this: typeof file,
        ...args: unknown[]
      ) {
        if (left-- <= 0) return Reflect.apply(write, this, args);
        await Reflect.apply(write, this, [Buffer.from('half'), 0, 4, 0]);
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      } as never);
    }
    afterEach(() => vi.restoreAllMocks());

    it('puts back what was there', async () => {
      writeFileSync(srt(), 'the old text');
      await failing(1);
      const save = saveSubtitles(config(), video, 'new', Buffer.from('the old text'));
      await expect(save).rejects.toMatchObject({ code: 'EIO' });
      expect(readFileSync(srt(), 'utf8')).toBe('the old text');
    });

    it('says so when that doesn’t work either', async () => {
      writeFileSync(srt(), 'the old text');
      await failing(2);
      const save = saveSubtitles(config(), video, 'new', Buffer.from('the old text'));
      await expect(save).rejects.toMatchObject({
        damaged: true,
        code: 'EIO',
        message: expect.stringMatching(/GAG-001.srt couldn’t be replaced, and is damaged now/),
      });
      expect(readFileSync(srt(), 'utf8')).toBe('');
    });
  });

  it('refuses to go through a link', async () => {
    const outside = path.join(tmp, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'A.mp4'), '');
    await symlink(outside, path.join(library, 'link'), 'junction');
    await expect(
      saveSubtitles(config(), path.join(library, 'link', 'A.mp4'), 'text'),
    ).rejects.toThrow(/link/);
    expect(readdirSync(outside)).toEqual(['A.mp4']);
  });

  it('refuses an empty file', async () => {
    await expect(saveSubtitles(config(), video, '')).rejects.toThrow(/0 bytes/);
    expect(readdirSync(dir)).toEqual(['GAG-001.mp4']);
  });
});

describe('Translating', () => {
  const answer = (response: string, done_reason = 'stop') =>
    Response.json({ response, done_reason });

  it('writes what PLaMo was trained on', () => {
    expect(buildPrompt('はい', [['ねえ', 'Hey']], [['お客様', 'sir']])).toBe(
      [
        '<|plamo:tag|>dataset<|plamo:msg|>translation',
        '<|plamo:tag|>context<|plamo:msg|>Subtitles of a Japanese adult video. A woman is talking to a man.',
        '<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>ja<|plamo:msg|>ねえ',
        '<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>en<|plamo:msg|>Hey',
        '<|plamo:tag|>glossary<|plamo:msg|><|plamo:index|>お客様<|plamo:item|>sir',
        '<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>ja<|plamo:msg|>はい',
        '<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>en<|plamo:msg|>',
      ].join(''),
    );
  });

  it.each([
    ['お客様', 'sir'],
    ['お客様、こちらへどうぞ', 'sir'],
    ['気持ちいいですか、お客様？', 'sir'],
    ['お客様の体はすごいですね', 'you'],
  ])('%s → %s', (ja, en) => expect(wordList(ja)).toEqual([['お客様', en]]));

  it('has no word list for other lines', () => expect(wordList('はい')).toEqual([]));

  it('drops answers that are no translation', () => {
    expect(readAnswer('はい', { response: ' yes,\nsir ' })).toBe('Yes, sir');
    expect(readAnswer('はい', { response: '' })).toBeNull();
    expect(readAnswer('はい', { response: 'Yes はい' })).toBeNull();
    expect(readAnswer('はい', { response: 'Yes', done_reason: 'length' })).toBeNull();
    expect(readAnswer('はい', { response: 'yes '.repeat(50) })).toBeNull();
  });

  it('keeps every line in its place, tries again without history, then gives up on that line', async () => {
    const prompts: string[] = [];
    const http = vi.fn(async (_: unknown, init?: RequestInit) => {
      const { prompt } = JSON.parse(String(init?.body)) as { prompt?: string };
      if (!prompt) return answer(''); // frees the memory
      prompts.push(prompt);
      if (prompt.includes('<|plamo:msg|>二<|plamo:tag|>output')) return answer('二');
      return answer(prompt.includes('一') && !prompt.includes('三') ? 'one' : 'three');
    });
    expect(await translateLines(['一', '二', '三'], { http: http as typeof fetch })).toEqual([
      'One',
      null,
      'Three',
    ]);
    expect(prompts).toHaveLength(4);
    expect(prompts[1]).toContain('One');
    expect(prompts[2]).not.toContain('One');
    expect(http).toHaveBeenCalledTimes(5);
  });

  it('talks to any other model, with what came before', async () => {
    const said: { path: string; model: string; messages?: { content: string }[] }[] = [];
    const replies = ['"Welcome."', '<think>hm</think>\nYou are leaving?\n\nNote: informal.'];
    const http = (async (url: string, init?: RequestInit) => {
      said.push({ path: new URL(url).pathname, ...JSON.parse(String(init?.body)) });
      return Response.json({ message: { content: replies.shift() }, done_reason: 'stop' });
    }) as typeof fetch;
    const lines = ['いらっしゃい', '帰るの？'];
    const en = await translateLines(lines, { model: 'translategemma:4b', http });
    expect(en).toEqual(['Welcome.', 'You are leaving?']);
    expect(said.map((s) => `${s.path} ${s.model}`)).toEqual([
      '/api/chat translategemma:4b',
      '/api/chat translategemma:4b',
      '/api/generate translategemma:4b', // frees the memory
    ]);
    expect(said[1]?.messages?.map((m) => m.content.split('\n').at(-1))).toEqual([
      'いらっしゃい',
      'Welcome.',
      '帰るの？',
    ]);
  });

  it('knows how CAT wants to be asked', async () => {
    const http = vi.fn(async (_: unknown, _init?: RequestInit) => answer('Yes'));
    await translateLines(['はい'], {
      model: 'hf.co/x/CAT-Translate-3.3b',
      http: http as typeof fetch,
    });
    expect(JSON.parse(String(http.mock.calls[0]?.[1]?.body))).toMatchObject({
      raw: true,
      prompt: expect.stringMatching(/^<\|user\|>.*はい<\/s><\|assistant\|>$/s),
    });
  });

  describe('when Ollama fails on a line', () => {
    const lines = ['一', '二', '三', '四', '五'];
    /** Fails for these lines in the given way. */
    const http = (bad: string, fail: () => Response | Promise<Response>) =>
      vi.fn(async (_: unknown, init?: RequestInit) => {
        const { prompt = '' } = JSON.parse(String(init?.body)) as { prompt?: string };
        const line =
          /ja<\|plamo:msg\|>([^<]*)<\|plamo:tag\|>output<\|plamo:key\|>lang<\|plamo:val\|>en<\|plamo:msg\|>$/;
        return bad.includes(line.exec(prompt)?.[1] ?? '-') ? fail() : answer('fine');
      }) as unknown as typeof fetch;
    const dropped = () =>
      Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }));

    it.each([
      ['an error', () => new Response('crashed', { status: 500 })],
      ['a broken connection', dropped],
      ['nonsense', () => new Response('<html>')],
    ])('loses only that line: %s', async (_, fail) => {
      expect(await translateLines(lines, { http: http('二四', fail) })).toEqual([
        'Fine',
        null,
        'Fine',
        null,
        'Fine',
      ]);
    });

    it('gives up on the video after three in a row, or when it has no others', async () => {
      const fail = () => new Response('crashed', { status: 500 });
      const all = translateLines(lines, { http: http('二三四', fail) });
      await expect(all).rejects.toThrow(ToolError);
      await expect(all).rejects.toThrow('Ollama answered 500: crashed');
      await expect(translateLines(['一'], { http: http('一', fail) })).rejects.toThrow(ToolError);
    });

    it('doesn’t wait for a line forever', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      timeout.mockImplementation(() => AbortSignal.abort(new DOMException('', 'TimeoutError')));
      const late = async (_: unknown, init?: RequestInit) => {
        init?.signal?.throwIfAborted();
        return answer('never');
      };
      await expect(translateLines(lines, { http: late as typeof fetch })).rejects.toThrow(
        /took too long/,
      );
      // The two lines before, this one, and freeing the memory: that may not take long.
      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([120_000, 120_000, 120_000, 5000]);
      timeout.mockRestore();
    });

    it('waits when the model or Ollama is gone', async () => {
      const gone = () => new Response('no such model', { status: 404 });
      await expect(translateLines(lines, { http: http('二', gone) })).rejects.toThrow(WaitError);
      const off = () =>
        Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }));
      await expect(translateLines(lines, { http: http('二', off) })).rejects.toThrow(WaitError);
    });
  });

  it('says what is wrong with Ollama', async () => {
    const off = async () => Promise.reject(new Error('refused'));
    await expect(checkTranslator(MODEL, off)).rejects.toThrow(/isn’t running/);
    await expect(translateLines(['一'], { http: off })).rejects.toThrow(/isn’t running/);
    await expect(checkTranslator(MODEL, async () => Response.json({ models: [] }))).rejects.toThrow(
      /isn’t on this PC yet/,
    );
    const models = [{ name: MODEL }, { name: 'gemma3:latest' }];
    await checkTranslator(MODEL, async () => Response.json({ models }));
    await checkTranslator('Gemma3', async () => Response.json({ models }));
  });
});

describe('Subtitles of a video', () => {
  const JA = formatSrt([
    [1, 2.5, 'はい'],
    [3661.25, 3662, 'お客様'],
  ]);
  let storage: AppStorage;
  let tools: SubtitleTools;

  /** WhisperJAV as it leaves its files behind. */
  const whisper =
    (file: { state: string; detail?: string }, output = 'GAG-001.ja.merged.whisperjav.srt') =>
    async (run: { outputDir: string }) => {
      const at = path.join(run.outputDir, output);
      writeFileSync(at, JA);
      writeFileSync(
        path.join(run.outputDir, 'whisperjav_run.json'),
        JSON.stringify({ files: [{ ...file, output: at }] }),
      );
      return { code: 0, log: 'log' };
    };
  let how: Partial<SubtitleSettings>;
  const make = (more: Partial<LibraryFolder> = {}, again = false) => {
    const cfg = { ...config(more), subtitles: { enabled: true, stopped: false, ...how } };
    return makeSubtitles({ cfg, src: new ReadonlySource([library]), storage, tools, again }, video);
  };

  beforeEach(() => {
    how = {};
    storage = new AppStorage(path.join(tmp, 'data'), [library], { requireSeparateVolume: false });
    tools = {
      transcribe: vi.fn(whisper({ state: 'done' })),
      checkTranslator: vi.fn(async () => undefined),
      translate: vi.fn(async (lines: readonly string[]) => lines.map((_, i) => `Line ${i + 1}`)),
      checkCloud: vi.fn(async () => undefined),
      translateInCloud: vi.fn(async (cues: readonly unknown[]) => cues.map(() => 'Cloud')),
    };
  });

  it('makes a new file with the times of the Japanese one', async () => {
    expect(await make()).toMatchObject({ status: 'done', lines: 2, warnings: [] });
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toBe(
      '1\r\n00:00:01,000 --> 00:00:02,500\r\nLine 1\r\n\r\n' +
        '2\r\n01:01:01,250 --> 01:01:02,000\r\nLine 2\r\n',
    );
    expect(readdirSync(dir).sort()).toEqual(['GAG-001.mp4', 'GAG-001.srt']);
    const [id = ''] = readdirSync(path.join(tmp, 'data', 'subtitles'));
    expect(readdirSync(path.join(tmp, 'data', 'subtitles', id)).sort()).toEqual([
      'ja.srt',
      'made-with.txt',
      'state.json',
      'translated-by.txt',
      'warnings.json',
      'whisperjav.log',
    ]);
  });

  /** The drive goes away in the middle of saving: only the start of the text gets there. */
  const cutOff = async (bytes: number) => {
    const file = await open(video, 'r');
    const proto = Object.getPrototypeOf(file) as typeof file;
    await file.close();
    const { write, truncate } = proto;
    const gone = () => Object.assign(new Error('EIO'), { code: 'EIO' });
    const { translate } = tools;
    const spies: { mockRestore(): void }[] = [];
    tools.translate = async (...args) => {
      const out = await translate(...args);
      let away = false;
      spies.push(
        // Only the file in the library is written with a position.
        vi.spyOn(proto, 'write').mockImplementation(async function (
          this: typeof file,
          ...a: unknown[]
        ) {
          if (a.length !== 4) return Reflect.apply(write, this, a);
          if (!away) await Reflect.apply(write, this, [a[0], 0, bytes, 0]);
          away = true;
          throw gone();
        } as never),
        vi.spyOn(proto, 'truncate').mockImplementation(async function (
          this: typeof file,
          n?: number,
        ) {
          if (away) throw gone();
          return Reflect.apply(truncate, this, [n]);
        } as never),
      );
      return out;
    };
    await expect(make()).rejects.toThrow(/damaged now \(EIO\)/);
    for (const spy of spies) spy.mockRestore();
    tools.translate = translate;
  };

  it.each([
    ['a new file', null],
    ['one it replaced', JA],
  ])('finishes %s that was cut off half way, without transcribing again', async (_, old) => {
    const srt = path.join(dir, 'GAG-001.srt');
    if (old) writeFileSync(srt, old);
    await cutOff(50);
    // It begins like English subtitles, so it would pass for them.
    expect(readFileSync(srt, 'utf8')).toContain('Line 1');
    expect(readFileSync(srt, 'utf8')).not.toContain('Line 2');
    expect(await make()).toMatchObject({ status: 'done', lines: 2 });
    expect(readFileSync(srt, 'utf8')).toMatch(/Line 1[\s\S]*Line 2\r\n$/);
    expect(tools.transcribe).toHaveBeenCalledTimes(1);
    expect(await make()).toMatchObject({ status: 'skipped' });
  });

  it('leaves English alone that someone put in place of a file that was cut off', async () => {
    await cutOff(50);
    writeFileSync(path.join(dir, 'GAG-001.srt'), EN);
    expect(await make()).toMatchObject({ status: 'skipped' });
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toBe(EN);
  });

  it('listens to the video again when someone wants other subtitles', async () => {
    await make();
    expect(await make({}, true)).toMatchObject({ status: 'done' });
    expect(tools.transcribe).toHaveBeenCalledTimes(2);
    // But not when it only has to be translated once more.
    const { translate } = tools;
    tools.translate = async () => Promise.reject(new Error('Ollama stopped'));
    await expect(make({}, true)).rejects.toThrow('Ollama stopped');
    expect(tools.transcribe).toHaveBeenCalledTimes(3);
    tools.translate = translate;
    expect(await make({}, true)).toMatchObject({ status: 'done' });
    expect(tools.transcribe).toHaveBeenCalledTimes(3);
  });

  const EN = JA.replace('はい', 'Yes').replace('お客様', 'Sir');
  const ASS = 'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,';

  it.each([
    ['GAG-001.srt', EN],
    ['gag-001.SRT', EN],
    ['GAG-001.en.srt', EN],
    ['GAG-001.ass', `${ASS}{\\i1}Hello, you\n`],
    ['GAG-001.srt', JA.replace('はい', 'はい\r\nYes').replace('お客様', 'お客様\r\nSir')],
  ])('skips a video that has English in %s', async (name, text) => {
    writeFileSync(path.join(dir, name), text);
    expect(await make()).toMatchObject({ status: 'skipped' });
    expect(tools.transcribe).not.toHaveBeenCalled();
    expect(readFileSync(path.join(dir, name), 'utf8')).toBe(text);
  });

  it.each([
    ['Japanese', JA],
    ['empty', ''],
  ])('replaces a file that is %s, and keeps a copy', async (_, text) => {
    writeFileSync(path.join(dir, 'GAG-001.srt'), text);
    expect(await make()).toMatchObject({ status: 'done' });
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toContain('Line 1');
    const kept = readdirSync(path.join(tmp, 'data', 'subtitles'), { recursive: true })
      .map(String)
      .filter((n) => n.includes('replaced'));
    expect(kept).toHaveLength(text ? 1 : 0);
    if (kept[0]) {
      expect(readFileSync(path.join(tmp, 'data', 'subtitles', kept[0]), 'utf8')).toBe(text);
    }
  });

  it('replaces English when asked to, keeps a copy, and leaves other names alone', async () => {
    writeFileSync(path.join(dir, 'GAG-001.srt'), EN);
    writeFileSync(path.join(dir, 'GAG-001.en.srt'), EN);
    expect(await make({}, true)).toMatchObject({ status: 'done' });
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toContain('Line 1');
    expect(readFileSync(path.join(dir, 'GAG-001.en.srt'), 'utf8')).toBe(EN);
    const own = path.join(tmp, 'data', 'subtitles');
    const kept = readdirSync(own, { recursive: true })
      .map(String)
      .filter((n) => n.includes('replaced'));
    expect(kept.map((n) => readFileSync(path.join(own, n), 'utf8'))).toEqual([EN]);
  });

  it.each([false, true])('leaves a file alone that it can’t read (again: %s)', async (again) => {
    writeFileSync(path.join(dir, 'GAG-001.srt'), 'my notes about this video');
    await expect(make({}, again)).rejects.toThrow(/left alone/);
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toMatch(/my notes/);
  });

  it('leaves English alone that appeared while it was busy', async () => {
    tools.translate = async (lines) => {
      writeFileSync(path.join(dir, 'GAG-001.srt'), EN);
      return lines.map(() => 'New');
    };
    expect(await make()).toMatchObject({ status: 'skipped' });
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toBe(EN);
  });

  it('is not held up by Japanese in another name, or by another video', async () => {
    writeFileSync(path.join(dir, 'GAG-001.ja.srt'), JA);
    writeFileSync(path.join(dir, 'GAG-0012.srt'), EN);
    expect(await make()).toMatchObject({ status: 'done' });
    expect(readFileSync(path.join(dir, 'GAG-001.ja.srt'), 'utf8')).toBe(JA);
  });

  it('is not held up by the English of a video with a longer name', async () => {
    writeFileSync(path.join(dir, 'GAG-001.B.mp4'), 'video');
    writeFileSync(path.join(dir, 'GAG-001.B.en.srt'), EN);
    expect(await make()).toMatchObject({ status: 'done' });
  });

  it('knows German from English, and leaves what it isn’t sure about', () => {
    const srt = (...lines: string[]) =>
      Buffer.from(formatSrt(lines.map((l, i): [number, number, string] => [i, i + 1, l])));
    const says = (...lines: string[]) => languageOf('a.srt', srt(...lines));
    expect(says('Ich bin nicht müde.', 'Das ist gut, und du?')).toBe('other');
    expect(says('¿Qué es una más?', 'Está muy bien, pero no.')).toBe('other');
    expect(says('Je suis avec vous.', 'C’est pas grave, mais bon.')).toBe('other');
    expect(says('Hello', 'Sir', 'Yes!')).toBe('english');
    expect(says('Ich liebe dich', 'is what the man said to you')).toBe('english');
    expect(says('Oh, the die was cast', 'You sin, my son.')).toBe('english');
  });

  it('says where the copy is when the old file got damaged', async () => {
    writeFileSync(path.join(dir, 'GAG-001.srt'), JA);
    const file = await open(video, 'r');
    const proto = Object.getPrototypeOf(file) as typeof file;
    await file.close();
    const { translate } = tools;
    let spy: { mockRestore(): void } | undefined;
    tools.translate = async (...args) => {
      const out = await translate(...args);
      // Only the file in the library is written with a position.
      const write = proto.write;
      spy = vi.spyOn(proto, 'write').mockImplementation(async function (
        this: typeof file,
        ...a: unknown[]
      ) {
        if (a.length === 4) throw Object.assign(new Error('EIO'), { code: 'EIO' });
        return Reflect.apply(write, this, a);
      } as never);
      return out;
    };
    await expect(make()).rejects.toThrow(
      /damaged now \(EIO\)\. A copy of how it was is in .*replaced-\d+\.srt/,
    );
    spy?.mockRestore();
  });

  it('starts nothing in a folder where it may not add the result', async () => {
    await expect(make({ addSubtitles: false })).rejects.toThrow(/not allowed/);
    expect(tools.transcribe).not.toHaveBeenCalled();
  });

  it('starts nothing without the translator', async () => {
    tools.checkTranslator = async () => Promise.reject(new Error('no Ollama'));
    await expect(make()).rejects.toThrow('no Ollama');
    expect(tools.transcribe).not.toHaveBeenCalled();
  });

  it('does not take the first pass for the result', async () => {
    tools.transcribe = whisper(
      { state: 'suspect', detail: 'pass 2 failed' },
      'GAG-001.ja.pass1.srt',
    );
    await expect(make()).rejects.toThrow(/pass 2 failed/);
    expect(readdirSync(dir)).toEqual(['GAG-001.mp4']);
  });

  it('says so when nobody speaks', async () => {
    tools.transcribe = whisper({ state: 'empty' });
    await expect(make()).rejects.toThrow(/No speech/);
    expect(readdirSync(dir)).toEqual(['GAG-001.mp4']);
  });

  it.each(['failed', 'skipped'])('adds nothing when WhisperJAV says "%s"', async (state) => {
    tools.transcribe = whisper({ state });
    await expect(make()).rejects.toBeInstanceOf(ToolError);
    expect(readdirSync(dir)).toEqual(['GAG-001.mp4']);
  });

  it.each([
    [1, ToolError],
    [3, WaitError],
    [4, WaitError],
  ])('tells a broken WhisperJAV from a video it can’t do (code %i)', async (code, kind) => {
    tools.transcribe = async () => ({ code, log: '' });
    await expect(make()).rejects.toBeInstanceOf(kind);
    expect(readdirSync(dir)).toEqual(['GAG-001.mp4']);
  });

  it('transcribes only once when the translation fails, and keeps the warning', async () => {
    tools.transcribe = vi.fn(whisper({ state: 'suspect', detail: 'gaps' }));
    const { translate } = tools;
    tools.translate = async (lines) => lines.map(() => null);
    await expect(make()).rejects.toThrow('Only 0 of 2 lines');
    expect(readdirSync(dir)).toEqual(['GAG-001.mp4']);
    tools.translate = translate;
    expect(await make()).toMatchObject({
      status: 'done',
      warnings: [expect.stringMatching('gaps')],
    });
    expect(tools.transcribe).toHaveBeenCalledTimes(1);
  });

  it('uses the chosen model and command, and transcribes again after another command', async () => {
    tools.transcribe = vi.fn(whisper({ state: 'done' }, 'GAG-001.ja.whisperjav.srt'));
    await expect(make()).rejects.toThrow(/no .merged.whisperjav.srt file/);
    how = { command: 'whisperjav --mode fast', model: 'gemma3' };
    expect(await make()).toMatchObject({ status: 'done' });
    expect(tools.transcribe).toHaveBeenLastCalledWith(
      expect.objectContaining({ command: expect.objectContaining({ args: ['--mode', 'fast'] }) }),
    );
    expect(tools.checkTranslator).toHaveBeenLastCalledWith('gemma3');
    expect(tools.translate).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ model: 'gemma3' }),
    );
    const again = async (command: string) => {
      rmSync(path.join(dir, 'GAG-001.srt'));
      how = { command };
      await make();
    };
    await again('whisperjav --mode fast');
    expect(tools.transcribe).toHaveBeenCalledTimes(2);
    await again('whisperjav --mode faster');
    expect(tools.transcribe).toHaveBeenCalledTimes(3);
  });

  it('lets the chosen cloud service translate', async () => {
    how = { provider: 'gemini', cloud: { gemini: { key: 'secret-key' } } };
    expect(await make()).toMatchObject({ status: 'done', lines: 2 });
    const cloud = { id: 'gemini', key: 'secret-key', model: 'gemini-3.6-flash' };
    expect(tools.checkCloud).toHaveBeenCalledWith(cloud);
    expect(tools.translateInCloud).toHaveBeenCalledWith(
      [expect.anything(), expect.anything()],
      expect.objectContaining({ cloud }),
    );
    expect(tools.checkTranslator).not.toHaveBeenCalled();
    expect(tools.translate).not.toHaveBeenCalled();
    expect(readFileSync(path.join(dir, 'GAG-001.srt'), 'utf8')).toContain('Cloud');
    // Another translator can use the same Japanese; the same one gets new.
    how = {};
    await make({}, true);
    expect(tools.transcribe).toHaveBeenCalledTimes(1);
    await make({}, true);
    expect(tools.transcribe).toHaveBeenCalledTimes(2);
  });

  it('may only delete the working files', async () => {
    for (const rel of ['subtitles', 'subtitles/x', 'subtitles/x/ja.srt', 'subtitles/../work']) {
      await expect(storage.removeCacheEntry(rel)).rejects.toBeInstanceOf(UnsafeWriteError);
    }
  });

  it('lists files inside the library only', async () => {
    const src = new ReadonlySource([library]);
    expect(await src.list(dir)).toEqual(['GAG-001.mp4']);
    await expect(src.list(tmp)).rejects.toBeInstanceOf(OutsideLibraryError);
  });
});

it('reads back what it writes', () => {
  const cues = parseCues(Buffer.from(formatSrt([[59.9996, 3600, 'a\nb']])));
  expect(cues).toEqual([[60, 3600, 'a\nb']]);
});
