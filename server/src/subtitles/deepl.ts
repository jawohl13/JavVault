/**
 * Japanese → English with DeepL, which WhisperJAV doesn't know: so JavVault asks it itself. Keys of
 * its free plan end in ":fx" and have an address of their own.
 */
import type { AppStorage } from '../fs/app-storage.js';
import { ToolError, WaitError } from './wait-error.js';

type Http = typeof fetch;

export interface DeeplUsage {
  /** Characters of this month. */
  used: number;
  limit: number;
}

const address = (key: string, path: string): string =>
  `https://${key.endsWith(':fx') ? 'api-free' : 'api'}.deepl.com/v2/${path}`;
const auth = (key: string) => ({ Authorization: `DeepL-Auth-Key ${key}` });

export const deeplKeyCheck = (key: string): [url: string, headers: Record<string, string>] => [
  address(key, 'usage'),
  auth(key),
];

export const USED_UP = 'DeepL: the characters of this month are used up.';

/** null when it doesn't say. */
export async function deeplUsage(key: string, http: Http = fetch): Promise<DeeplUsage | null> {
  try {
    const [url, headers] = deeplKeyCheck(key);
    const res = await http(url, { headers, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const u = (await res.json()) as { character_count?: number; character_limit?: number };
    if (typeof u.character_count !== 'number' || typeof u.character_limit !== 'number') return null;
    return { used: u.character_count, limit: u.character_limit };
  } catch {
    return null;
  }
}

/** It takes 50 at most. Fewer, so that the lines around them say more about each. */
const BATCH = 25;
/** Lines before and after a batch that are sent as context: DeepL doesn't count those. */
const BEFORE = 10;
const AFTER = 5;
const TRIES = 4;

export interface DeeplOptions {
  key: string;
  storage: AppStorage;
  /** The folder in the data folder for this video. */
  home: string;
  signal?: AbortSignal | undefined;
  onProgress?: ((done: number, total: number) => void) | undefined;
  http?: Http | undefined;
  /** How long to wait after "too many requests", the first time. */
  pauseMs?: number;
}

const pause = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error('Stopped'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

async function ask(
  text: readonly string[],
  context: string,
  { key, signal, http = fetch, pauseMs = 2000 }: DeeplOptions,
): Promise<string[]> {
  const body = JSON.stringify({ text, context, source_lang: 'JA', target_lang: 'EN-US' });
  for (let attempt = 1; ; attempt++) {
    const limit = AbortSignal.timeout(60_000);
    let res: Response;
    try {
      res = await http(address(key, 'translate'), {
        method: 'POST',
        headers: { ...auth(key), 'Content-Type': 'application/json' },
        body,
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    } catch {
      if (signal?.aborted) throw new Error('Stopped');
      throw new WaitError('DeepL can’t be reached. Is this PC online?');
    }
    if (res.ok) {
      const answer = (await res.json().catch(() => null)) as {
        translations?: { text?: string }[];
      } | null;
      if (signal?.aborted) throw new Error('Stopped');
      const out = answer?.translations?.map((t) => t.text ?? '');
      if (out?.length !== text.length) throw new ToolError('DeepL’s answer can’t be read.');
      return out;
    }
    if (res.status === 456) throw new WaitError(USED_UP);
    if (res.status === 401 || res.status === 403) {
      throw new WaitError('DeepL doesn’t accept this API key. Enter another one in Settings.');
    }
    const busy = res.status === 429 || res.status >= 500;
    if (busy && attempt < TRIES) {
      await pause(pauseMs * 2 ** (attempt - 1), signal);
      continue;
    }
    const said = `DeepL answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`;
    throw busy ? new WaitError(said) : new ToolError(said);
  }
}

/** One entry per line; null where no usable translation came back. */
export async function translateWithDeepl(
  lines: readonly string[],
  options: DeeplOptions,
): Promise<(string | null)[]> {
  const { storage, home, onProgress } = options;
  // What came back is kept, so a video that was broken off doesn't use up characters twice.
  const file = `${home}/translate/deepl.json`;
  const ja = lines.map((l) => l.replace(/\s+/g, ' ').trim());
  const kept = await storage
    .readText(file)
    .then((t) => JSON.parse(t ?? 'null') as { ja: string[]; en: string[] } | null)
    .catch(() => null);
  const same = JSON.stringify(kept?.ja) === JSON.stringify(ja) && Array.isArray(kept?.en);
  const en = same && kept ? kept.en.slice(0, ja.length) : [];
  onProgress?.(en.length, ja.length);
  while (en.length < ja.length) {
    const from = en.length;
    const to = Math.min(ja.length, from + BATCH);
    const context = ja.slice(Math.max(0, from - BEFORE), to + AFTER).join('\n');
    en.push(...(await ask(ja.slice(from, to), context, options)));
    await storage.writeFile(file, JSON.stringify({ ja, en }));
    onProgress?.(en.length, ja.length);
  }
  // Another time it has to be made anew.
  await storage.removeCacheEntry(`${home}/translate`).catch(() => undefined);
  return en.map((t) => (/[\u3041-\u30fa\u4e00-\u9fff]/.test(t) ? null : t.trim() || null));
}
