/** Which videos have English subtitles, and the queue of those that will get them. */
import path from 'node:path';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { readSubtitle } from '../server/media.js';
import { languageOf } from '../subtitles/language.js';
import type { DB } from './db.js';

/** "C:\x\GAG-001.mp4" → "c:\x\gag-001" */
const stem = (file: string) => file.slice(0, -path.extname(file).length).toLowerCase();

/** The video a subtitle file is named after: with "A.mp4" and "A.B.mp4", "A.B.en.srt" is of the second. */
function ownerOf(file: string, videos: ReadonlySet<string>): string | null {
  const from = file.lastIndexOf(path.sep);
  for (let dot = file.lastIndexOf('.'); dot > from; dot = file.lastIndexOf('.', dot - 1)) {
    if (videos.has(file.slice(0, dot))) return file.slice(0, dot);
  }
  return null;
}

/**
 * Does an English subtitle file belong to each video: next to it and named after it, so that every
 * player finds it. Only reads files that are new or were changed.
 */
export async function lookForEnglish(
  db: DB,
  src: ReadonlySource,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  const known = new Map(
    (
      db.prepare('SELECT path, size, mtime_ms, english FROM subtitle_texts').all() as {
        path: string;
        size: number;
        mtime_ms: number;
        english: number;
      }[]
    ).map((r) => [r.path, r]),
  );
  const paths = (db.prepare('SELECT path FROM subtitles').all() as { path: string }[]).map(
    (r) => r.path,
  );
  const fresh: [path: string, size: number, mtime: number, english: number][] = [];
  for (const p of paths) {
    if (shouldStop() || !db.open) return;
    const old = known.get(p);
    try {
      const st = await src.stat(p);
      const mtime = Math.round(st.mtimeMs);
      if (old?.size !== st.size || old.mtime_ms !== mtime) {
        const is = languageOf(p, await readSubtitle(src, p)) === 'english';
        fresh.push([p, st.size, mtime, is ? 1 : 0]);
      }
    } catch {
      // Its drive is away: what was known still holds.
    }
  }
  if (!db.open) return;
  const now = db.prepare('SELECT size, mtime_ms FROM subtitle_texts WHERE path = ?');
  const save = db.prepare(
    'INSERT OR REPLACE INTO subtitle_texts (path, size, mtime_ms, english) VALUES (?, ?, ?, ?)',
  );
  const set = db.prepare('UPDATE files SET english = ? WHERE path = ? AND english IS NOT ?');
  db.transaction(() => {
    for (const f of fresh) {
      const old = known.get(f[0]);
      const row = now.get(f[0]) as { size: number; mtime_ms: number } | undefined;
      // Subtitles that were made while the others were being read: that is newer.
      if (row?.size === old?.size && row?.mtime_ms === old?.mtime_ms) save.run(...f);
    }
    db.exec('DELETE FROM subtitle_texts WHERE path NOT IN (SELECT path FROM subtitles)');
    const files = db.prepare('SELECT path FROM files').pluck().all() as string[];
    const english = db.prepare('SELECT path FROM subtitle_texts WHERE english = 1').pluck().all();
    const videos = new Set(files.map(stem));
    const names = new Set((english as string[]).map((p) => ownerOf(p.toLowerCase(), videos)));
    for (const f of files) {
      const has = names.has(stem(f)) ? 1 : 0;
      set.run(has, f, has);
    }
  })();
}

/** Not looked at yet: a new video, or a library from before this was kept. */
export const englishUnknown = (db: DB): boolean =>
  db.prepare('SELECT 1 FROM files WHERE english IS NULL LIMIT 1').get() !== undefined;

/** English subtitles were just saved next to a video: it shows without a scan. */
export function englishMade(
  db: DB,
  video: string,
  file: { path: string; rel: string; size: number; mtimeMs: number },
): void {
  const row = db.prepare('SELECT title_key key FROM files WHERE path = ?').get(video) as
    | { key: string }
    | undefined;
  if (!row) return;
  db.transaction(() => {
    db.prepare('UPDATE files SET english = 1 WHERE path = ?').run(video);
    // An earlier file with this name can be spelled differently ("X.SRT").
    db.prepare('DELETE FROM subtitles WHERE lower(path) = lower(?)').run(file.path);
    db.prepare('INSERT INTO subtitles (path, rel, title_key, lang) VALUES (?, ?, ?, ?)').run(
      file.path,
      file.rel,
      row.key,
      'en',
    );
    db.prepare(
      'INSERT OR REPLACE INTO subtitle_texts (path, size, mtime_ms, english) VALUES (?, ?, ?, 1)',
    ).run(file.path, file.size, Math.round(file.mtimeMs));
    db.prepare(
      `UPDATE titles SET subtitle_count = (SELECT count(*) FROM subtitles WHERE title_key = key)
       WHERE key = ?`,
    ).run(row.key);
  })();
}

// ── The queue ──────────────────────────────────────────────────────────────────────────────

/** 'look': it didn't work out, and the reason is for the user. */
export type QueuedState = 'waiting' | 'done' | 'look' | 'skipped';

export interface QueuedVideo {
  id: number;
  path: string;
  state: QueuedState;
  /** Why it didn't work, or what to look at in the result. */
  reason: string | null;
  /** 1: chosen although it had English subtitles, so those are replaced. */
  again: 0 | 1;
  /** Of the title it belongs to; null when it left the library. */
  key: string | null;
  dvdId: string | null;
  part: number;
  parts: number;
  /** Length of the video. */
  seconds: number;
}

const SELECT = `
  SELECT q.id, q.path, q.state, q.reason, q.again, t.key, t.dvd_id dvdId, coalesce(f.part, 1) part,
         coalesce(t.part_count, 1) parts, coalesce(f.duration_s, 0) seconds
  FROM subtitle_queue q LEFT JOIN files f ON f.path = q.path
    LEFT JOIN titles t ON t.key = f.title_key`;

export const queued = (db: DB): QueuedVideo[] =>
  db.prepare(`${SELECT} ORDER BY q.position, q.id`).all() as QueuedVideo[];

export const nextQueued = (db: DB): QueuedVideo | undefined =>
  db.prepare(`${SELECT} WHERE q.state = 'waiting' ORDER BY q.position, q.id LIMIT 1`).get() as
    | QueuedVideo
    | undefined;

export function queueCounts(db: DB): Record<QueuedState, number> {
  const out = { waiting: 0, done: 0, look: 0, skipped: 0 };
  const rows = db.prepare('SELECT state, count(*) n FROM subtitle_queue GROUP BY state').all();
  for (const r of rows as { state: QueuedState; n: number }[]) out[r.state] = r.n;
  return out;
}

/** Puts videos in the queue, at the end or at the front. Those that are waiting already stay one. */
export function enqueue(
  db: DB,
  videos: readonly Pick<QueuedVideo, 'path' | 'again'>[],
  first = false,
): void {
  db.transaction(() => {
    // A new round: what the last one finished is no longer news.
    if (!queueCounts(db).waiting) {
      db.exec("DELETE FROM subtitle_queue WHERE state IN ('done', 'skipped')");
    }
    const { lo, hi } = db
      .prepare(
        'SELECT coalesce(min(position), 0) lo, coalesce(max(position), 0) hi FROM subtitle_queue',
      )
      .get() as { lo: number; hi: number };
    const put = db.prepare(
      `INSERT INTO subtitle_queue (path, position, state, again) VALUES (@path, @position, 'waiting', @again)
       ON CONFLICT(path) DO UPDATE SET position = @position, state = 'waiting', reason = NULL,
         took_s = NULL, again = @again
       WHERE state != 'waiting' OR @first`,
    );
    videos.forEach(({ path, again }, i) => {
      const position = first ? lo - videos.length + i : hi + 1 + i;
      put.run({ path, again, position, first: first ? 1 : 0 });
    });
  })();
}

export function settle(
  db: DB,
  id: number,
  r: { state: Exclude<QueuedState, 'waiting'>; reason?: string | null; tookS?: number },
): void {
  db.prepare('UPDATE subtitle_queue SET state = ?, reason = ?, took_s = ? WHERE id = ?').run(
    r.state,
    r.reason ?? null,
    r.tookS ?? null,
    id,
  );
}

export function dequeue(db: DB, ids: readonly number[] | 'all'): void {
  if (ids === 'all') db.exec('DELETE FROM subtitle_queue');
  const del = db.prepare('DELETE FROM subtitle_queue WHERE id = ?');
  db.transaction(() => {
    for (const id of ids === 'all' ? [] : ids) del.run(id);
  })();
}

/** Only this many count: a PC, or a driver, gets faster or slower. */
const MEASURED = 20;

/** Keeps how long a video took, from the start to the end. */
export function measured(db: DB, setup: string, videoSeconds: number, tookSeconds: number): void {
  if (!(videoSeconds > 0 && tookSeconds > 0)) return;
  db.transaction(() => {
    db.prepare('INSERT INTO subtitle_times (setup, video_s, took_s) VALUES (?, ?, ?)').run(
      setup,
      videoSeconds,
      tookSeconds,
    );
    db.prepare(
      `DELETE FROM subtitle_times WHERE setup = @setup AND id NOT IN (
         SELECT id FROM subtitle_times WHERE setup = @setup ORDER BY id DESC LIMIT ${MEASURED})`,
    ).run({ setup });
  })();
}

/** Seconds of work per second of video on this PC; null until a video was made with this setup. */
export function subtitleSpeed(db: DB, setup: string): number | null {
  return db
    .prepare('SELECT sum(took_s) / sum(video_s) FROM subtitle_times WHERE setup = ?')
    .pluck()
    .get(setup) as number | null;
}

/** What the library shows about a video in the queue. */
export const queueStates = (db: DB): Map<string, 'waiting' | 'look'> =>
  new Map(
    (
      db
        .prepare("SELECT path, state FROM subtitle_queue WHERE state IN ('waiting', 'look')")
        .all() as { path: string; state: 'waiting' | 'look' }[]
    ).map((r) => [r.path, r.state]),
  );
