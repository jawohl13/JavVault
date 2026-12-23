import type { FramesResult } from '../frames/generator.js';
import type { DB } from './db.js';

export interface FramesTarget {
  path: string;
  rel: string;
  title_key: string;
  part: number;
  size: number;
  mtime_ms: number;
  duration_s: number | null;
  width: number | null;
  height: number | null;
}

export interface FramesQuery {
  only?: string[];
  limit?: number;
  retryFailed?: boolean;
  /** With `only`: skip parts whose frames are already up to date. */
  pendingOnly?: boolean;
}

const STALE =
  "f.frames_status = 'none' OR f.frames_size IS NOT f.size OR f.frames_mtime IS NOT f.mtime_ms";

/** Parts without up-to-date frames (missing, failed, or the file changed since). */
export function filesNeedingFrames(db: DB, q: FramesQuery = {}): FramesTarget[] {
  const where = ['t.missing = 0', "t.kind = 'jav'", 'f.duration_s > 0'];
  const params: unknown[] = [];
  if (q.only?.length) {
    const ph = q.only.map(() => '?').join(',');
    where.push(`(t.key IN (${ph}) OR t.dvd_id IN (${ph}))`);
    params.push(...q.only, ...q.only);
    if (q.pendingOnly) where.push(`(${STALE} OR f.frames_status = 'failed')`);
  } else {
    // Failed parts record the size/mtime they failed at, so a changed file is retried automatically.
    where.push(`(${STALE}${q.retryFailed ? " OR f.frames_status = 'failed'" : ''})`);
  }
  const sql = `
    SELECT f.path, f.rel, f.title_key, f.part, f.size, f.mtime_ms, f.duration_s, f.width, f.height
    FROM files f JOIN titles t ON t.key = f.title_key
    WHERE ${where.join(' AND ')}
    ORDER BY t.display_name, f.part
    ${q.limit ? `LIMIT ${Math.max(1, Math.floor(q.limit))}` : ''}`;
  return db.prepare(sql).all(...params) as FramesTarget[];
}

/** True when the part already has up-to-date frames (another request may have made them). */
export function hasFrames(db: DB, path: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM files f WHERE f.path = ? AND f.frames_status = 'done' AND NOT (${STALE})`,
      )
      .get(path) !== undefined
  );
}

export function saveFrames(
  db: DB,
  f: Pick<FramesTarget, 'path' | 'size' | 'mtime_ms'>,
  r: FramesResult,
): void {
  db.prepare(
    `UPDATE files SET frames_status = 'done', frames_dir = ?, frames_json = ?, frames_error = NULL,
       frames_size = ?, frames_mtime = ? WHERE path = ?`,
  ).run(r.dir, JSON.stringify({ layout: r.layout, frames: r.frames }), f.size, f.mtime_ms, f.path);
}

export function markFramesFailed(
  db: DB,
  f: Pick<FramesTarget, 'path' | 'size' | 'mtime_ms'>,
  error: string,
): void {
  db.prepare(
    `UPDATE files SET frames_status = 'failed', frames_error = ?, frames_size = ?, frames_mtime = ?
     WHERE path = ?`,
  ).run(error.slice(0, 500), f.size, f.mtime_ms, f.path);
}

export function framesSummary(db: DB): Record<string, number> {
  const rows = db
    .prepare(
      `SELECT f.frames_status s, count(*) n FROM files f JOIN titles t ON t.key = f.title_key
       WHERE t.missing = 0 AND t.kind = 'jav' GROUP BY s`,
    )
    .all() as { s: string; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.s, r.n]));
}
