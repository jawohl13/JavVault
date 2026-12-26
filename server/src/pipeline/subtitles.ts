/**
 * English subtitles for one video: WhisperJAV (Japanese .srt) → PLaMo, another model in Ollama or a
 * cloud service (English) → an .srt next to
 * the video, named after it. One that is there already is replaced; English only with `again`.
 *
 * Everything on the way stays in data/subtitles/<id>/. The Japanese subtitles are kept there, so
 * when only the translation failed nothing has to be transcribed again.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { AppStorage } from '../fs/app-storage.js';
import type { AppConfig } from '../fs/config.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { checkSubtitleTarget, SubtitleWriteError, saveSubtitles } from '../fs/subtitle-writer.js';
import { runWhisperjav } from '../media/whisperjav.js';
import { type Cue, parseCues, readSubtitle } from '../server/media.js';
import { type Cloud, checkCloud, chosenCloud, translateInCloud } from '../subtitles/cloud.js';
import {
  DEFAULT_COMMAND,
  formatCommand,
  parseCommand,
  type WhisperCommand,
} from '../subtitles/command.js';
import { languageOf } from '../subtitles/language.js';
import { PROVIDERS } from '../subtitles/providers.js';
import { formatSrt } from '../subtitles/srt.js';
import { checkTranslator, MODEL, translateLines } from '../subtitles/translate.js';
import { ToolError, WaitError } from '../subtitles/wait-error.js';

export type SubtitleStep = 'transcribing' | 'translating' | 'saving';

/** Replaced in tests. */
export interface SubtitleTools {
  transcribe: typeof runWhisperjav;
  checkTranslator: (model: string) => Promise<void>;
  translate: typeof translateLines;
  checkCloud: (cloud: Cloud) => Promise<void>;
  translateInCloud: typeof translateInCloud;
}

const TOOLS: SubtitleTools = {
  transcribe: runWhisperjav,
  checkTranslator,
  translate: translateLines,
  checkCloud,
  translateInCloud,
};

export interface SubtitleDeps {
  cfg: Pick<AppConfig, 'folders' | 'videoExtensions' | 'subtitles'>;
  src: ReadonlySource;
  storage: AppStorage;
  signal?: AbortSignal;
  /** Also when it has English subtitles. */
  again?: boolean;
  onStep?: (step: SubtitleStep) => void;
  /** Lines translated. */
  onProgress?: (done: number, total: number) => void;
  tools?: SubtitleTools;
}

export type SubtitleResult =
  | { status: 'skipped'; reason: string }
  /** `warnings`: made, but someone should have a look at it. */
  | { status: 'done'; file: string; lines: number; warnings: string[] };

/** What is next to the video: English subtitles, or else what the new ones will replace. */
async function whatIsThere(
  src: ReadonlySource,
  video: string,
  again: boolean,
  videoExtensions: readonly string[],
): Promise<{ english?: string; replaces?: Buffer }> {
  const stem = path.parse(video).name.toLowerCase();
  const dir = path.dirname(video);
  const names = await src.list(dir);
  // "A.B.srt" belongs to "A.B.mp4" when that is there too, not to "A.mp4".
  const others = names
    .map((name) => path.parse(name.toLowerCase()))
    .filter((p) => videoExtensions.includes(p.ext) && p.name.startsWith(`${stem}.`))
    .map((p) => `${p.name}.`);
  let replaces: Buffer | undefined;
  for (const name of names) {
    const n = name.toLowerCase();
    if (!n.startsWith(`${stem}.`) || !/\.(srt|ass|vtt)$/.test(n)) continue;
    if (others.some((o) => n.startsWith(o))) continue;
    const file = await readSubtitle(src, path.join(dir, name));
    const language = languageOf(name, file);
    if (language === 'english' && !again) return { english: name };
    if (n !== `${stem}.srt`) continue;
    if (!file || language === 'unreadable') {
      throw new Error(`There is a ${name} that can’t be read as subtitles. It was left alone.`);
    }
    replaces = file;
  }
  return replaces ? { replaces } : {};
}

/**
 * How far this video is, in state.json. `saving`: the text that is being put in the library, so
 * that a part of it is recognised when the drive went away, or JavVault ended, in the middle.
 */
type Saved = { saving: string } | { done: true } | null;

/** undefined: from before this was kept. */
async function stateOf(storage: AppStorage, home: string): Promise<Saved | undefined> {
  const text = await storage.readText(`${home}/state.json`).catch(() => null);
  try {
    return text === null ? undefined : (JSON.parse(text) as Saved);
  } catch {
    return null;
  }
}
const setState = (storage: AppStorage, home: string, state: Saved) =>
  storage.writeFile(`${home}/state.json`, JSON.stringify(state));

/** Is the .srt next to the video what is left of an earlier try to save this text there? */
async function isUnfinished(src: ReadonlySource, video: string, text: string): Promise<boolean> {
  const { dir, name } = path.parse(video);
  const file = await readSubtitle(src, path.join(dir, `${name}.srt`)).catch(() => null);
  if (!file?.length) return false; // none, or an empty one: that is made again anyway
  const whole = Buffer.from(text, 'utf8');
  if (file.equals(whole)) return false;
  // Written from the start, so it begins like it; or Windows only reserved the room (zeros).
  const n = Math.min(64, file.length, whole.length);
  return file.subarray(0, n).equals(whole.subarray(0, n)) || file.every((b) => b === 0);
}

/** What decides how long a video takes, besides the PC. */
export function setupOf(s: AppConfig['subtitles']): string {
  const cloud = chosenCloud(s);
  const translator = cloud ? [cloud.id, cloud.model] : ['ollama', s?.model ?? MODEL];
  return JSON.stringify([s?.command ?? DEFAULT_COMMAND, ...translator]);
}

const SILENT = 'No speech was found in this video.';

/** The parts of whisperjav_run.json that matter here. */
interface RunReport {
  files?: { state?: string; output?: string | null; detail?: string }[];
}

async function transcribe(
  { storage, signal }: SubtitleDeps,
  tools: SubtitleTools,
  command: WhisperCommand,
  video: string,
  home: string,
): Promise<{ cues: Cue[]; warnings: string[] }> {
  const work = `${home}/work`;
  try {
    await storage.removeCacheEntry(work);
  } catch {
    throw new WaitError('WhisperJAV is still busy from last time.');
  }
  try {
    const run = {
      command,
      video,
      outputDir: await storage.mkdir(`${work}/out`),
      tempDir: await storage.mkdir(`${work}/temp`),
      ...(signal ? { signal } : {}),
    };
    const { code, log } = await tools.transcribe(run).catch((err: unknown) => {
      if (err instanceof WaitError || signal?.aborted) throw err;
      // It took too long, or Windows didn't let it start.
      throw new ToolError(err instanceof Error ? err.message : String(err));
    });
    await storage.writeFile(`${home}/whisperjav.log`, log);
    const report = await storage.readText(`${work}/out/whisperjav_run.json`);
    const file = report ? (JSON.parse(report) as RunReport).files?.[0] : undefined;
    if (!file) {
      if (code === 3) throw new WaitError('WhisperJAV can’t use the graphics card.');
      if (code === 4) throw new WaitError('WhisperJAV isn’t installed completely.');
      const where = storage.path(home, 'whisperjav.log');
      throw new ToolError(`WhisperJAV stopped (code ${code}). What it said is in ${where}`);
    }
    if (file.state === 'empty') throw new Error(SILENT);
    // When the second pass failed it hands over the first one, as if that were the result.
    const ending = twoPasses(command) ? '.merged.whisperjav.srt' : '.srt';
    const name = path.basename(file.output ?? '');
    if (!name.endsWith(ending) || !/^(done|suspect)$/.test(file.state ?? '')) {
      throw new ToolError(
        `WhisperJAV couldn’t transcribe this video: ${file.detail || `there is no ${ending} file`}`,
      );
    }
    const cues = parseCues(Buffer.from((await storage.readText(`${work}/out/${name}`)) ?? ''));
    if (!cues.length) throw new Error(SILENT);
    const warnings = file.state === 'suspect' ? [`Some may be missing: ${file.detail}`] : [];
    await storage.writeFile(`${home}/warnings.json`, JSON.stringify(warnings));
    await storage.writeFile(`${home}/made-with.txt`, formatCommand(command));
    await storage.writeFile(`${home}/ja.srt`, formatSrt(cues));
    await setState(storage, home, null);
    return { cues, warnings };
  } finally {
    // Something still in use is cleared by the next run.
    await storage.removeCacheEntry(work).catch(() => undefined);
  }
}

const twoPasses = ({ args }: WhisperCommand): boolean =>
  args.some((a) => a.startsWith('--pass2-pipeline'));

/** WhisperJAV puts the sound of the video there. */
const ROOM = 2 * 1024 ** 3;

/** With more lines lost than this, the file is not worth having. */
const MAX_LOST = 0.1;

export async function makeSubtitles(deps: SubtitleDeps, video: string): Promise<SubtitleResult> {
  const { cfg, src, storage, signal, tools = TOOLS } = deps;
  const away = await src.awayRoot(video);
  if (away) throw new WaitError(`${away} isn’t available right now.`);
  const st = await src.stat(video).catch(() => {
    throw new Error('The video isn’t there any more.');
  });
  // Another video that takes this name later gets subtitles of its own.
  const id = createHash('sha256')
    .update(`${video.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`)
    .digest('hex')
    .slice(0, 16);
  const home = `subtitles/${id}`;
  const state = await stateOf(storage, home);
  const unfinished = !!state && 'saving' in state && (await isUnfinished(src, video, state.saving));
  const again = deps.again === true || unfinished;
  const { english: has } = await whatIsThere(src, video, again, cfg.videoExtensions);
  if (has) return { status: 'skipped', reason: `It has English subtitles already: ${has}` };
  await checkSubtitleTarget(cfg, video);
  if (storage.free() < ROOM) {
    throw new WaitError('The drive with JavVault’s own data is almost full.');
  }
  const { command: text = DEFAULT_COMMAND, model = MODEL } = cfg.subtitles ?? {};
  const command = parseCommand(text);
  const cloud = chosenCloud(cfg.subtitles);
  await (cloud ? tools.checkCloud(cloud) : tools.checkTranslator(model));

  // Made with another command: again. Also when the result of this one was used, and someone wants
  // another: from the same Japanese the same translator would make the same English.
  const by = cloud ? `${PROVIDERS[cloud.id].name}${cloud.model && ` (${cloud.model})`}` : model;
  const before = (await storage.readText(`${home}/translated-by.txt`)) ?? MODEL;
  const madeWith = (await storage.readText(`${home}/made-with.txt`)) ?? DEFAULT_COMMAND;
  const used = state === undefined || (state !== null && 'done' in state);
  const same = madeWith === formatCommand(command) && !(deps.again && used && before === by);
  const kept = same ? await storage.readText(`${home}/ja.srt`) : null;
  if (!kept) deps.onStep?.('transcribing');
  const { cues, warnings } = kept
    ? {
        cues: parseCues(Buffer.from(kept)),
        warnings: JSON.parse((await storage.readText(`${home}/warnings.json`)) ?? '[]') as string[],
      }
    : await transcribe(deps, tools, command, video, home);

  deps.onStep?.('translating');
  const options = {
    ...(signal ? { signal } : {}),
    ...(deps.onProgress ? { onProgress: deps.onProgress } : {}),
  };
  const english = cloud
    ? await tools.translateInCloud(cues, { cloud, command, storage, home, ...options })
    : await tools.translate(
        cues.map((c) => c[2]),
        { model, ...options },
      );
  const out = cues.flatMap(([from, to], i): Cue[] => {
    const text = english[i];
    return text ? [[from, to, text]] : [];
  });
  const lost = cues.length - out.length;
  if (lost > cues.length * MAX_LOST) {
    throw new ToolError(
      `Only ${out.length} of ${cues.length} lines were translated by ${by}. Nothing was saved.`,
    );
  }
  if (lost) warnings.push(`${lost} of ${cues.length} lines couldn’t be translated.`);

  deps.onStep?.('saving');
  // Looked at again: transcribing took minutes.
  const { english: now, replaces } = await whatIsThere(src, video, again, cfg.videoExtensions);
  if (now) return { status: 'skipped', reason: `It has English subtitles already: ${now}` };
  const copy = `${home}/replaced-${Date.now()}.srt`;
  if (replaces?.length) await storage.writeFile(copy, replaces);
  const srt = formatSrt(out);
  await setState(storage, home, { saving: srt });
  const file = await saveSubtitles(cfg, video, srt, replaces).catch((err: unknown) => {
    if (err instanceof SubtitleWriteError && err.damaged && replaces?.length) {
      err.message += ` A copy of how it was is in ${storage.path(copy)}`;
    }
    throw err;
  });
  await storage.writeFile(`${home}/translated-by.txt`, by);
  await setState(storage, home, { done: true });
  return { status: 'done', file, lines: out.length, warnings };
}
