/**
 * Japanese → English with a cloud service, by whisperjav-translate: it knows how to ask each of
 * them. Only DeepL is asked by JavVault itself. The Japanese text goes to that service; the name of the video doesn't.
 */
import type { AppStorage } from '../fs/app-storage.js';
import type { SubtitleSettings } from '../fs/settings.js';
import { runTranslate } from '../media/whisperjav.js';
import { type Cue, parseCues } from '../server/media.js';
import type { WhisperCommand } from './command.js';
import { deeplKeyCheck, deeplUsage, translateWithDeepl, USED_UP } from './deepl.js';
import { PROVIDERS, type ProviderId } from './providers.js';
import { formatSrt } from './srt.js';
import { ToolError, WaitError } from './wait-error.js';

type Http = typeof fetch;

/** The chosen service. `key` is null until the user entered one. */
export interface Cloud {
  id: ProviderId;
  key: string | null;
  model: string;
}

/** null: a model in Ollama does it. */
export function chosenCloud(s: SubtitleSettings | undefined): Cloud | null {
  if (!s?.provider) return null;
  const { key = null, model = PROVIDERS[s.provider].model } = s.cloud?.[s.provider] ?? {};
  return { id: s.provider, key, model };
}

/** Where a key can be tried without translating anything (as WhisperJAV's own test does). */
function keyChecks(id: ProviderId, key: string): [url: string, headers: Record<string, string>][] {
  const bearer = { Authorization: `Bearer ${key}` };
  switch (id) {
    case 'deepseek':
      return [['https://api.deepseek.com/models', bearer]];
    case 'gemini':
      return [
        [
          'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
          { 'x-goog-api-key': key },
        ],
      ];
    case 'claude':
      return [
        [
          'https://api.anthropic.com/v1/models?limit=1000',
          { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        ],
      ];
    case 'gpt':
      return [['https://api.openai.com/v1/models', bearer]];
    case 'openrouter':
      // Its list of models is open to everyone, so that says nothing about the key.
      return [['https://openrouter.ai/api/v1/key', bearer]];
    case 'glm':
      return [['https://open.bigmodel.cn/api/paas/v4/models', bearer]];
    case 'groq':
      return [['https://api.groq.com/openai/v1/models', bearer]];
    case 'opencode':
      // A key belongs to one of its two plans.
      return ['zen/go/v1', 'zen/v1'].map((plan) => [
        `https://opencode.ai/${plan}/models`,
        { ...bearer, 'x-opencode-session': 'whisperjav-translate' },
      ]);
    case 'deepl':
      return [deeplKeyCheck(key)];
  }
}

const get = (http: Http, url: string, headers: Record<string, string>) =>
  http(url, { headers, signal: AbortSignal.timeout(15_000) });

/** 'offline': nobody answered, so nothing is known about the key. */
export async function tryKey(
  id: ProviderId,
  key: string,
  http: Http = fetch,
): Promise<'ok' | 'refused' | 'offline'> {
  let refused = false;
  for (const [url, headers] of keyChecks(id, key)) {
    try {
      const res = await get(http, url, headers);
      // Google calls it a bad request.
      const bad =
        res.status === 401 ||
        (id === 'deepl' && res.status === 403) ||
        (res.status === 400 && /API_KEY_INVALID|API key not valid/.test(await res.text()));
      if (!bad) return 'ok';
      refused = true;
    } catch {
      // Maybe the next one answers.
    }
  }
  return refused ? 'refused' : 'offline';
}

export const refusedKey = (id: ProviderId): string =>
  `${PROVIDERS[id].name} doesn’t accept this API key.`;

/** Fails when the service can't be used, before the long work starts. */
export async function checkCloud({ id, key }: Cloud, http: Http = fetch): Promise<void> {
  const { name } = PROVIDERS[id];
  if (!key) throw new WaitError(`${name} needs an API key. Enter it in Settings.`);
  const state = await tryKey(id, key, http);
  if (state === 'refused') {
    throw new WaitError(`${refusedKey(id)} Enter another one in Settings.`);
  }
  if (state === 'offline') throw new WaitError(`${name} can’t be reached. Is this PC online?`);
  const usage = id === 'deepl' ? await deeplUsage(key, http) : null;
  if (usage && usage.used >= usage.limit) throw new WaitError(USED_UP);
}

/** In the lists of some services, but not for text. */
const NO_CHAT =
  /embed|tts|whisper|dall-e|moderation|transcribe|realtime|image|audio|search|guard|davinci|babbage/i;

/** The models this key can use; none when the service doesn't say. */
export async function cloudModels({ id, key }: Cloud, http: Http = fetch): Promise<string[]> {
  if (!key || id === 'deepl') return [];
  const lists =
    id === 'openrouter'
      ? [['https://openrouter.ai/api/v1/models', {}] as const]
      : keyChecks(id, key);
  const out = new Set<string>();
  for (const [url, headers] of lists) {
    try {
      const res = await get(http, url, headers);
      if (!res.ok) continue;
      const list = (await res.json()) as {
        data?: { id?: string }[];
        models?: { name?: string; supportedGenerationMethods?: string[] }[];
      };
      for (const m of list.data ?? []) if (m.id) out.add(m.id);
      for (const m of list.models ?? []) {
        const chat = m.supportedGenerationMethods?.includes('generateContent') ?? true;
        if (m.name && chat) out.add(m.name.replace(/^models\//, ''));
      }
    } catch {
      // It is only a help to choose.
    }
  }
  return [...out].filter((m) => !NO_CHAT.test(m)).sort();
}

/**
 * The lines one after another, without overlap: then the times of a translation tell which line it
 * belongs to. The silences between them stay, because WhisperJAV finds the scenes with those.
 */
function apart(cues: readonly Cue[]): Cue[] {
  let free = 0;
  return cues.map(([from, to, text], i): Cue => {
    const start = Math.max(from, free);
    free = Math.max(start + 0.1, Math.min(to, cues[i + 1]?.[0] ?? to));
    return [start, free, text.replace(/\s+/g, ' ').trim()];
  });
}

/** For every line its translation. WhisperJAV can cut a long one in pieces, and leaves out others. */
function matched(lines: readonly Cue[], english: readonly Cue[]): (string | null)[] {
  const out = lines.map((): string[] => []);
  for (const [from, to, text] of english) {
    // Still Japanese, or marks of the format it is asked in.
    if (/[\u3041-\u30fa\u4e00-\u9fff]|\b(?:Original|Translation)>/.test(text)) continue;
    let best = -1;
    let most = 0;
    for (const [i, line] of lines.entries()) {
      const shared = Math.min(to, line[1]) - Math.max(from, line[0]);
      if (shared > most) [best, most] = [i, shared];
    }
    out[best]?.push(text);
  }
  return out.map((texts) => texts.join(' ') || null);
}

/** What it says when its last try failed as well; why is in the lines about the tries before. */
const VAGUE = /Failed to communicate|Error communicating|Unable to translate/;

/** The last thing that went wrong, in the words of the service. */
export function whatWentWrong(log: string): string | null {
  const last = (what: RegExp) => [...log.matchAll(what)].at(-1)?.[1]?.trim();
  const error = last(/(?:Error translating [^:\n]+|\berror): (.+)$/gim);
  if (!error) return null;
  const tried = VAGUE.test(error) ? last(/(?:error:|failure) (.+), retrying in/gim) : undefined;
  return (tried ?? error).slice(0, 300);
}

/** Refused because of what is said in it: that is about this video. */
const REFUSED =
  /moderation|flagged|safety|recitation|prohibited|blocked by|content.?(filter|policy|management)/i;
/** Nothing is wrong with the video: the key, the money, the pace, the connection or the service. */
const LATER =
  /\b(401|402|403|429|50[0234]|529)\b|api key|authentication|quota|balance|credit|billing|usage limit|rate.?limit|connect|network|time(d )?.?out|overloaded|unavailable|server error|communicat/i;

/** With more lines lost than this, what went wrong matters more than what came back. */
const MAX_LOST = 0.1;

export interface CloudOptions {
  cloud: Cloud;
  /** whisperjav-translate is beside its program. */
  command: Pick<WhisperCommand, 'exe'>;
  storage: AppStorage;
  /** The folder in the data folder for this video. */
  home: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Replaced in tests. */
  run?: typeof runTranslate;
  http?: Http;
}

/** One entry per line; null where no usable translation came back. */
export async function translateInCloud(
  cues: readonly Cue[],
  { cloud, command, storage, home, signal, onProgress, run = runTranslate, http }: CloudOptions,
): Promise<(string | null)[]> {
  const { id, key } = cloud;
  if (!key) throw new WaitError(`${PROVIDERS[id].name} needs an API key. Enter it in Settings.`);
  if (id === 'deepl') {
    const texts = cues.map((c) => c[2]);
    return translateWithDeepl(texts, { key, storage, home, signal, onProgress, http });
  }
  const { name, env } = PROVIDERS[id];
  const rel = `${home}/translate`;
  const file = (n: string) => `${rel}/${n}`;
  const lines = apart(cues);
  const ja = formatSrt(lines);
  // WhisperJAV keeps what it has after every request. A run that was broken off goes on from there,
  // so nothing is paid for twice; but only with the same text and the same model.
  const job = JSON.stringify({ provider: cloud.id, model: cloud.model, ja });
  if ((await storage.readText(file('job.json'))) !== job) {
    await storage.removeCacheEntry(rel).catch(() => {
      throw new WaitError('WhisperJAV is still busy from last time.');
    });
    await storage.writeFile(file('ja.srt'), ja);
    await storage.writeFile(file('job.json'), job);
  }
  const dir = await storage.mkdir(rel);
  let done = 0;
  onProgress?.(0, cues.length);
  const args = ['-i', 'ja.srt', '-o', 'en.srt', '--provider', cloud.id, '--model', cloud.model];
  const { log } = await run({
    command,
    args: [...args, '--source', 'japanese', '--target', 'english'],
    // The key is not among the options: other programs can see those.
    // The other one: else it takes out "Ah…" and "Hmm?", and those lines with them.
    env: { [env]: key, REMOVE_FILLER_WORDS: 'false' },
    cwd: dir,
    ...(signal ? { signal } : {}),
    onLine: (line) => {
      const m =
        /^Scene \d+ batch \d+: (\d+) lines and (\d+) untranslated/.exec(line) ??
        /^Scene \d+(?: batch \d+)? already translated (\d+) lines/.exec(line);
      if (!m) return;
      done = Math.min(cues.length, done + Number(m[1]) + Number(m[2] ?? 0));
      onProgress?.(done, cues.length);
    },
  }).catch((err: unknown) => {
    if (err instanceof WaitError || signal?.aborted) throw err;
    throw new ToolError(err instanceof Error ? err.message : String(err));
  });
  const clean = log.replaceAll(key, '***');
  await storage.writeFile(`${home}/translate.log`, clean);
  const srt = await storage.readText(file('en.srt'));
  const english = srt ? matched(lines, parseCues(Buffer.from(srt))) : cues.map(() => null);
  const lost = english.filter((en) => en === null).length;
  const problem = whatWentWrong(clean);
  // The money can run out just before the end, so then every line counts.
  const later = problem !== null && LATER.test(problem) && !REFUSED.test(problem);
  if (lost && later) throw new WaitError(`${name}: ${problem}`);
  if (lost > cues.length * MAX_LOST && (problem || !srt)) {
    const where = storage.path(home, 'translate.log');
    throw new ToolError(
      `${name}: ${problem ?? `nothing came back. What WhisperJAV said is in ${where}`}`,
    );
  }
  // Another time it has to be made anew.
  await storage.removeCacheEntry(rel).catch(() => undefined);
  return english;
}
