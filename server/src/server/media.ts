/** Videos and subtitles as other devices get them. Read-only, through ReadonlySource. */
import { Readable } from 'node:stream';
import type { Context } from 'hono';
import type { DB } from '../db/db.js';
import type { TitleDetail } from '../db/library-repo.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import type { KeepAwake } from '../media/keep-awake.js';
import { videoType } from '../media/vr-format.js';

export const GONE = 'That file isn’t there any more';

/**
 * Keeps the PC awake while the video really moves. A paused player keeps its connection open for
 * hours, and must not keep the PC on all night.
 */
export function holdWhileSending(
  stream: { readonly bytesRead: number; once(event: 'close', done: () => void): unknown },
  awake: Pick<KeepAwake, 'hold'>,
  idleMs = 5 * 60_000,
): void {
  let release: (() => void) | null = awake.hold();
  let seen = 0;
  let idle = 0;
  const timer = setInterval(() => {
    if (stream.bytesRead !== seen) {
      seen = stream.bytesRead;
      idle = 0;
      release ??= awake.hold();
    } else if (++idle >= 5) {
      release?.();
      release = null;
    }
  }, idleMs / 5);
  timer.unref();
  stream.once('close', () => {
    clearInterval(timer);
    release?.();
  });
}

/** One video file with byte ranges, so the player can seek. */
export async function sendVideo(
  c: Context,
  src: ReadonlySource,
  path: string,
  awake?: Pick<KeepAwake, 'hold'>,
): Promise<Response> {
  let size: number;
  try {
    size = (await src.stat(path)).size;
  } catch {
    return c.text(GONE, 410);
  }
  const headers: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    'Content-Type': videoType(path),
    'Cache-Control': 'private, no-transform',
  };
  let start = 0;
  let end = size - 1;
  let status: 200 | 206 = 200;
  // One range only; anything else we can't read is ignored and the whole file is sent.
  const m = /^bytes=(\d*)-(\d*)$/i.exec(c.req.header('range')?.trim() ?? '');
  const valid = m && (m[1] || m[2]) && !(m[1] && m[2] && Number(m[2]) < Number(m[1]));
  if (m && valid) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), size - 1);
    } else {
      start = Math.max(0, size - Number(m[2]));
    }
    if (start >= size) {
      return c.body(null, 416, { ...headers, 'Content-Range': `bytes */${size}` });
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(end - start + 1);
  if (c.req.method === 'HEAD' || size === 0) return c.body(null, status, headers);
  const stream = src.createReadStream(path, { start, end });
  if (awake) holdWhileSending(stream, awake);
  return c.body(Readable.toWeb(stream) as ReadableStream<Uint8Array>, status, headers);
}

export interface TitleSubtitle {
  rel: string;
  lang: string;
  /** Place in the title's own list, which is how links name it. */
  i: number;
  name: string;
  /** Part it is named after, if any. */
  owner: number | undefined;
}

/**
 * Subtitles of one part: those named after it ("<part>.srt", "<part>.en.srt"). When none is
 * named after any part, they all belong to the whole title.
 */
export function subtitlesFor(db: DB, key: string, t: TitleDetail, n: number): TitleSubtitle[] {
  const subs = db
    // Most names say nothing about the language; what is in the file does.
    .prepare(
      `SELECT s.rel, CASE WHEN t.english = 1 THEN 'en' ELSE s.lang END lang
       FROM subtitles s LEFT JOIN subtitle_texts t ON t.path = s.path
       WHERE s.title_key = ? ORDER BY s.rel, s.path`,
    )
    .all(key) as { rel: string; lang: string }[];
  const stems = t.files.map((f) => f.name.replace(/\.[^.]+$/, '').toLowerCase());
  const indexed = subs.map((s, i) => {
    const name = s.rel.split('/').pop() ?? s.rel;
    const lower = name.toLowerCase();
    // The longest matching stem wins: "abp-500-10.srt" is part 10's, not part 1's.
    const owner = stems
      .map((stem, p) => ({ stem, p }))
      .filter((x) => lower.startsWith(`${x.stem}.`))
      .sort((a, b) => b.stem.length - a.stem.length)[0]?.p;
    return { ...s, i, name, owner };
  });
  if (t.files.length === 1 || indexed.every((s) => s.owner === undefined)) return indexed;
  return indexed.filter((s) => s.owner === n);
}

/** Where subtitle `i` of a title is, with its name. */
export const subtitleFile = (db: DB, key: string, i: number) =>
  db
    .prepare(
      'SELECT path, rel FROM subtitles WHERE title_key = ? ORDER BY rel, path LIMIT 1 OFFSET ?',
    )
    .get(key, i) as { path: string; rel: string } | undefined;

/** A whole subtitle file, or null when it is too big to be one. Throws when it isn't there. */
export async function readSubtitle(src: ReadonlySource, path: string): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of src.createReadStream(path)) {
    total += (chunk as Buffer).length;
    if (total > 5_000_000) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Start and end in seconds, and the text. */
export type Cue = [start: number, end: number, text: string];

/** What Windows has at 0x80 to 0x9f. */
const CP1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';

export function decodeText(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    // An older file: Japanese when it reads as that with kana in it, else Western European.
    try {
      const text = new TextDecoder('shift_jis', { fatal: true }).decode(b);
      if (/[\u3041-\u30fe]/.test(text)) return text;
    } catch {
      // not Japanese
    }
    // Not TextDecoder: in Node its windows-1252 leaves out the curly quotes and dashes.
    return b
      .toString('latin1')
      .replace(/[\x80-\x9f]/g, (ch) => CP1252[ch.charCodeAt(0) - 0x80] ?? ch);
  }
}

const TIME = String.raw`(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})`;
const TIMES = new RegExp(`^\\s*${TIME}\\s*-->\\s*${TIME}`);

/** Reads .srt and .vtt: only the times and the plain text matter here. */
export function parseCues(file: Buffer): Cue[] {
  const lines = decodeText(file).split(/\r\n|\r|\n/);
  const out: Cue[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = TIMES.exec(lines[i] ?? '');
    if (!m) continue;
    const at = (o: number) =>
      Number(m[o] ?? 0) * 3600 +
      Number(m[o + 1]) * 60 +
      Number(m[o + 2]) +
      Number((m[o + 3] ?? '').padEnd(3, '0')) / 1000;
    const text: string[] = [];
    while (lines[i + 1]?.trim()) {
      i++;
      text.push(lines[i] ?? '');
    }
    const plain = text
      .join('\n')
      .replace(/<[^<>\n]*>|\{\\[^{}\n]*\}/g, '')
      .trim();
    if (plain && at(5) > at(1)) out.push([at(1), at(5), plain]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}
