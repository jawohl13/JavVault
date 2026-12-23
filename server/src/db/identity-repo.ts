/**
 * IDs the user fixed or confirmed. Stored per FILE (path + size + date), not per title: a title's
 * key is worked out again on every scan, while the file stays the same file, also after a move.
 */
import type { Identity, ScannedFile } from '../scan/scanner.js';
import type { DB } from './db.js';

export interface IdentityRow {
  path: string;
  size: number;
  mtime_ms: number;
  kind: 'jav' | 'other';
  key: string;
  dvd_id: string | null;
  label: string | null;
  number: number | null;
  updated_at: number;
}

export function identitiesFor(db: DB, paths: string[]): IdentityRow[] {
  const get = db.prepare('SELECT * FROM identities WHERE path = ?');
  return paths.map((p) => get.get(p) as IdentityRow | undefined).filter((r) => r !== undefined);
}

export function saveIdentities(db: DB, rows: IdentityRow[]): void {
  const put = db.prepare(
    `INSERT OR REPLACE INTO identities (path, size, mtime_ms, kind, key, dvd_id, label, number, updated_at)
     VALUES (@path, @size, @mtime_ms, @kind, @key, @dvd_id, @label, @number, @updated_at)`,
  );
  for (const r of rows) put.run(r);
}

export function deleteIdentities(db: DB, paths: string[]): void {
  const del = db.prepare('DELETE FROM identities WHERE path = ?');
  for (const p of paths) del.run(p);
}

const sig = (size: number, mtime: number) => `${size}:${mtime}`;

type Video = Pick<ScannedFile, 'path' | 'size' | 'mtimeMs'>;

/** Which of the scanned files have a fixed identity: by path, or by size + date after a move. */
export function matchIdentities(db: DB, videos: Video[]): Map<string, Identity> {
  const out = new Map<string, Identity>();
  for (const [p, row] of matchRows(db, videos)) {
    out.set(p, {
      kind: row.kind,
      key: row.key,
      dvdId: row.dvd_id,
      label: row.label,
      number: row.number,
    });
  }
  return out;
}

/**
 * Moves each saved fix to the file it belongs to now (new path after a move, new size and date
 * after a replacement in place). Without this a fix matched only by size and date would keep its
 * old path, and a later file at that path could take it over.
 */
export function settleIdentities(db: DB, videos: Video[], { movesOnly = false } = {}): void {
  const byPath = new Map(videos.map((v) => [v.path, v]));
  const unchanged: IdentityRow[] = [];
  const settled: IdentityRow[] = [];
  const stale = new Set<string>();
  for (const [p, row] of matchRows(db, videos)) {
    const v = byPath.get(p) as Video;
    // movesOnly: after an incomplete scan a changed file at a fixed path may not be the same one.
    if (row.path === p && (movesOnly || (row.size === v.size && row.mtime_ms === v.mtimeMs))) {
      unchanged.push(row);
      continue;
    }
    settled.push({ ...row, path: p, size: v.size, mtime_ms: v.mtimeMs });
    stale.add(row.path).add(p); // where the row was, and an outdated row where it goes
  }
  if (!settled.length) return;
  deleteIdentities(db, [...stale]);
  // A copy that stayed put keeps the row its moved twin was matched by.
  saveIdentities(db, [...unchanged.filter((r) => stale.has(r.path)), ...settled]);
}

function matchRows(db: DB, videos: Video[]): Map<string, IdentityRow> {
  const rows = db.prepare('SELECT * FROM identities').all() as IdentityRow[];
  const out = new Map<string, IdentityRow>();
  if (!rows.length) return out;
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const bySig = new Map<string, IdentityRow | null>();
  for (const r of rows) {
    const s = sig(r.size, r.mtime_ms);
    const same = bySig.get(s);
    bySig.set(s, same === undefined || same?.key === r.key ? r : null); // null = ambiguous
  }
  const scanned = new Set(videos.map((v) => sig(v.size, v.mtimeMs)));
  for (const v of videos) {
    const s = sig(v.size, v.mtimeMs);
    let row = byPath.get(v.path);
    // Another file took this path while the one that was fixed moved elsewhere.
    if (row && sig(row.size, row.mtime_ms) !== s && scanned.has(sig(row.size, row.mtime_ms))) {
      row = undefined;
    }
    row ??= bySig.get(s) ?? undefined;
    if (row) out.set(v.path, row);
  }
  return out;
}
