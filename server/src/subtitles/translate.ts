/**
 * Japanese → English with a model in Ollama, on this PC: PLaMo 3 Translate 2B, or the one chosen in
 * Settings. One line per request, with the lines before it as context: so every translation belongs
 * to exactly one line.
 */
import { ToolError, WaitError } from './wait-error.js';

export const MODEL = 'hf.co/pfnet/plamo-3-translate-2b-GGUF:Q4_K_M';
const OLLAMA = 'http://127.0.0.1:11434';
const HISTORY = 10;
const CONTEXT = 'Subtitles of a Japanese adult video. A woman is talking to a man.';

type Pair = readonly [ja: string, en: string];

/** One element of PLaMo's own prompt format. */
const tag = (name: string, attrs: Record<string, string>, body: string): string =>
  `<|plamo:tag|>${name}${Object.entries(attrs)
    .map(([k, v]) => `<|plamo:key|>${k}<|plamo:val|>${v}`)
    .join('')}<|plamo:msg|>${body}`;

const CUSTOMER = /お客(?:様|さま|さん)/;
/** He is being called: the word stands apart at the start or the end. */
const CALLED =
  /^お客(?:様|さま|さん)(?:[、。！？!?\s]|$)|[、。！？!?\s]お客(?:様|さま|さん)[。！？!?\s]*$/;

/** Nobody says "customer" to someone: it's "sir" when he is called, else it's about "you". */
export function wordList(ja: string): Pair[] {
  const word = CUSTOMER.exec(ja)?.[0];
  return word ? [[word, CALLED.test(ja) ? 'sir' : 'you']] : [];
}

export function buildPrompt(ja: string, history: readonly Pair[], words: readonly Pair[]): string {
  // Its own marks must not come from the subtitles.
  const clean = (s: string) => s.replaceAll('<|plamo:', '');
  const list = words.map(([a, b]) => `<|plamo:index|>${a}<|plamo:item|>${b}`).join('');
  return [
    tag('dataset', {}, 'translation'),
    tag('context', {}, CONTEXT),
    ...history.map(
      ([a, b]) => tag('input', { lang: 'ja' }, clean(a)) + tag('output', { lang: 'en' }, clean(b)),
    ),
    ...(list ? [tag('glossary', {}, list)] : []),
    tag('input', { lang: 'ja' }, clean(ja)),
    tag('output', { lang: 'en' }, ''),
  ].join('');
}

/** For models without a format of their own. */
const TASK =
  'Translate this Japanese subtitle line into natural English. Answer with the translation only: no notes, no alternatives, no quotation marks.';

function question(ja: string, words: readonly Pair[]): string {
  const hints = words.map(([a, b]) => ` Here “${a}” means “${b}”.`).join('');
  return `${TASK}${hints}\n\n${ja}`;
}

/** Asks for one line, the way the model was made for. */
function request(
  model: string,
  ja: string,
  history: readonly Pair[],
  words: readonly Pair[],
): { path: string; body: object } {
  const options = { temperature: 0, num_ctx: 4096, num_predict: 60 + ja.length * 4 };
  if (/plamo.*translate/i.test(model)) {
    const stop = ['<|plamo:tag|>', '<|plamo:bos|>'];
    const prompt = buildPrompt(ja, history, words);
    return { path: '/api/generate', body: { raw: true, prompt, options: { ...options, stop } } };
  }
  if (/cat-translate/i.test(model)) {
    // Its file for Ollama has no format in it, and it knows no context.
    const text = `Translate the following Japanese text into English.\n\n${ja.replace(/<[|/][^>]*>/g, '')}`;
    const prompt = `<|user|>${text}</s><|assistant|>`;
    return { path: '/api/generate', body: { raw: true, prompt, options } };
  }
  const messages = [
    ...history.flatMap(([a, b]) => [
      { role: 'user', content: question(a, []) },
      { role: 'assistant', content: b },
    ]),
    { role: 'user', content: question(ja, words) },
  ];
  return { path: '/api/chat', body: { think: false, messages, options } };
}

/** What a chat model says around its translation. */
const bare = (text: string): string =>
  (
    text
      .replace(/^[\s\S]*<\/think>/, '')
      .replace(TASK, '')
      .trim()
      .split(/\n\s*\n/)[0] ?? ''
  ).replace(/^["“](.*)["”]$/s, '$1');

interface Answer {
  response?: string;
  message?: { content?: string };
  done_reason?: string;
}

/** The translation, or null when it can't be one: empty, cut off, endless or still Japanese. */
export function readAnswer(ja: string, a: Answer): string | null {
  const en = (a.response ?? bare(a.message?.content ?? '')).replace(/\s+/g, ' ').trim();
  if (!en || a.done_reason === 'length') return null;
  if (/[\u3041-\u30fa\u4e00-\u9fff]/.test(en) || en.length > 60 + ja.length * 8) return null;
  return en.charAt(0).toUpperCase() + en.slice(1);
}

type Http = typeof fetch;

const NO_OLLAMA = 'Ollama isn’t running.';

/** Ollama is there, but this request didn't work out. Another line may well. */
class BrokenAnswer extends Error {}
/** So many lines in a row, and it isn't the line. */
const MAX_BROKEN = 3;

async function ask(
  path: string,
  body: object,
  signal: AbortSignal | undefined,
  http: Http,
  limitMs = 120_000,
): Promise<Answer> {
  const limit = AbortSignal.timeout(limitMs);
  try {
    const res = await http(`${OLLAMA}${path}`, {
      method: 'POST',
      body: JSON.stringify({ stream: false, ...body }),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    if (res.ok) return (await res.json()) as Answer;
    const text = `Ollama answered ${res.status}: ${(await res.text()).slice(0, 300)}`;
    // 404: the model was removed.
    throw res.status === 404 ? new WaitError(text) : new BrokenAnswer(text);
  } catch (err) {
    if (signal?.aborted) throw new Error('Stopped');
    if (err instanceof WaitError || err instanceof BrokenAnswer) throw err;
    if (limit.aborted) throw new BrokenAnswer('Ollama took too long for one line.');
    if (err instanceof SyntaxError) throw new BrokenAnswer('Ollama’s answer can’t be read.');
    const { code } = ((err as Error).cause ?? {}) as NodeJS.ErrnoException;
    if (code && code !== 'ECONNREFUSED') throw new BrokenAnswer(`Ollama broke off (${code}).`);
    throw new WaitError(NO_OLLAMA);
  }
}

/** The models Ollama has that can write text; null when it isn't running. */
export async function installedModels(http: Http = fetch): Promise<string[] | null> {
  try {
    const res = await http(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(5000) });
    const list = (await res.json()) as { models?: { name: string; capabilities?: string[] }[] };
    return (list.models ?? [])
      .filter((m) => m.capabilities?.includes('completion') ?? true)
      .map((m) => m.name);
  } catch {
    return null;
  }
}

/** Without a tag, Ollama means "latest". */
const fullName = (model: string): string =>
  (/:[^/]*$/.test(model) ? model : `${model}:latest`).toLowerCase();

export const hasModel = (models: readonly string[], model: string): boolean =>
  models.some((m) => fullName(m) === fullName(model));

/** Fails when the translator can't be used, before the long work starts. */
export async function checkTranslator(model: string, http: Http = fetch): Promise<void> {
  const models = await installedModels(http);
  if (!models) throw new WaitError(NO_OLLAMA);
  if (!hasModel(models, model)) {
    throw new WaitError(`The translator isn’t on this PC yet: ${model}.`);
  }
}

/** Lets Ollama download the translator (PLaMo: 1.8 GB). */
export async function downloadTranslator(
  model: string,
  onPercent: (n: number) => void,
  http: Http = fetch,
): Promise<void> {
  const res = await http(`${OLLAMA}/api/pull`, {
    method: 'POST',
    body: JSON.stringify({ model }),
  }).catch(() => null);
  if (!res?.ok || !res.body) throw new WaitError(NO_OLLAMA);
  let rest = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines.filter(Boolean)) {
      const s = JSON.parse(line) as { error?: string; total?: number; completed?: number };
      if (s.error) throw new Error(s.error);
      // The small files at the end would make it jump back.
      if (s.total && s.total > 1e8) onPercent(Math.floor(((s.completed ?? 0) / s.total) * 100));
    }
  }
}

export interface TranslateOptions {
  model?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  http?: Http;
}

/** One entry per line; null where no usable translation came back. */
export async function translateLines(
  lines: readonly string[],
  { model = MODEL, signal, onProgress, http = fetch }: TranslateOptions = {},
): Promise<(string | null)[]> {
  const once = async (ja: string, history: readonly Pair[], words: readonly Pair[]) => {
    const { path, body } = request(model, ja, history, words);
    return readAnswer(ja, await ask(path, { model, keep_alive: '2m', ...body }, signal, http));
  };
  const done: Pair[] = [];
  const out: (string | null)[] = [];
  let broken = 0;
  const translate = async (ja: string): Promise<string | null> => {
    const words = wordList(ja);
    try {
      const en =
        (await once(ja, done.slice(-HISTORY), words)) ??
        // What came before can lead it astray.
        (await once(ja, [], words)) ??
        (words.length ? await once(ja, [], []) : null);
      broken = 0;
      return en;
    } catch (err) {
      if (!(err instanceof BrokenAnswer)) throw err;
      if (++broken >= Math.min(MAX_BROKEN, lines.length)) throw new ToolError(err.message);
      return null;
    }
  };
  try {
    for (const line of lines) {
      const ja = line.replace(/\s+/g, ' ').trim();
      const en = await translate(ja);
      out.push(en);
      if (en) done.push([ja, en]);
      onProgress?.(out.length, lines.length);
    }
  } finally {
    // WhisperJAV needs the memory of the graphics card for the next video.
    const free = { model, keep_alive: 0 };
    await ask('/api/generate', free, undefined, http, 5000).catch(() => undefined);
  }
  return out;
}
