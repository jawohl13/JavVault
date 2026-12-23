/**
 * Fixing a title's ID. Changes JavVault's own records only (data/library.db): nothing in the
 * library is read or renamed. The stored files are grouped into titles again exactly as a scan
 * would, so the next scan agrees with the result.
 */
import path from 'node:path';
import { type DB, writeTitles } from '../db/db.js';
import {
  deleteIdentities,
  type IdentityRow,
  identitiesFor,
  matchIdentities,
  saveIdentities,
  settleIdentities,
} from '../db/identity-repo.js';
import type { IdMatch } from '../scan/id-matcher.js';
import { groupTitles, type ScannedFile } from '../scan/scanner.js';

export type IdentityChange =
  | { action: 'id'; id: IdMatch; contentId?: string | null }
  | { action: 'other' }
  /** Back to whatever the file and folder names say. */
  | { action: 'reset' };

/** The DMM entry a title points at, and how far getting its details is. */
interface Product {
  key: string;
  content_id: string | null;
  scrape_status: string;
  scrape_attempts: number;
}

export interface IdentityUndo {
  paths: string[];
  rows: IdentityRow[];
  /** How it was, when the fix pointed a title at another entry. */
  product: Product | null;
  /** The title that was given the user's VR choice of the old one. */
  vrChoice?: string;
}

export interface IdentityResult {
  /** Key of the title that now holds the files. */
  key: string;
  undo: IdentityUndo;
  /** The title now points at another DMM entry, so its details are out of date. */
  contentChanged: boolean;
}

interface FileRow {
  path: string;
  rel: string;
  title_key: string;
  size: number;
  mtime_ms: number;
}

const scanned = (r: Pick<FileRow, 'path' | 'rel' | 'size' | 'mtime_ms'>): ScannedFile => {
  const name = path.posix.basename(r.rel);
  const dir = path.posix.dirname(r.rel);
  return {
    path: r.path,
    rel: r.rel,
    dir: dir === '.' ? '' : dir,
    name,
    ext: path.posix.extname(name).toLowerCase(),
    size: r.size,
    mtimeMs: r.mtime_ms,
  };
};

/** The files of the library as the last scan saw them. */
const storedFiles = (db: DB) =>
  db
    .prepare(
      `SELECT f.path, f.rel, f.title_key, f.size, f.mtime_ms
       FROM files f JOIN titles t ON t.key = f.title_key WHERE t.missing = 0`,
    )
    .all() as FileRow[];

/** Saved fixes onto the files they belong to now, so they can be found by path. */
const settle = (db: DB) => settleIdentities(db, storedFiles(db).map(scanned));

/** Regroups the stored files after the identities of `paths` changed. */
export function regroup(db: DB, paths: string[], otherShelves: string[]): string {
  const now = Date.now();
  const files = storedFiles(db);
  const subs = db
    .prepare(
      `SELECT s.path, s.rel, s.title_key, 0 AS size, 0 AS mtime_ms
       FROM subtitles s JOIN titles t ON t.key = s.title_key WHERE t.missing = 0`,
    )
    .all() as FileRow[];
  const changed = new Set(paths);
  const from = [...new Set(files.filter((f) => changed.has(f.path)).map((f) => f.title_key))];
  const videos = files.map(scanned);
  const titles = groupTitles(videos, subs.map(scanned), {
    otherShelves,
    identities: matchIdentities(db, videos),
  });
  const keys = new Set(titles.map((t) => t.key));
  const affected = titles.filter(
    (t) => from.includes(t.key) || t.parts.some((p) => changed.has(p.path)),
  );
  const firstSeen = db.prepare('SELECT first_seen n FROM titles WHERE key = ?');
  const seen = Math.min(
    now,
    ...from.map((k) => (firstSeen.get(k) as { n: number } | undefined)?.n ?? now),
  );
  const exists = db.prepare('SELECT 1 FROM titles WHERE key = ?');
  const fresh = affected.filter((t) => !exists.get(t.key)).map((t) => t.key);
  writeTitles(db, affected, now);
  const setSeen = db.prepare('UPDATE titles SET first_seen = ? WHERE key = ?');
  for (const k of fresh) setSeen.run(seen, k);
  // Kept (without files) until the next update, so an undo gets its details and cover back.
  const hide = db.prepare('UPDATE titles SET missing = 1 WHERE key = ?');
  for (const k of from) if (!keys.has(k)) hide.run(k);
  return titles.find((t) => t.parts.some((p) => p.path === paths[0]))?.key ?? (from[0] as string);
}

/** The saved details are from another entry: an update gets new ones if that doesn't work now. */
const NOT_FETCHED = { scrape_status: 'pending', scrape_attempts: 0 };

function setProduct(db: DB, p: Product): void {
  db.prepare(
    `UPDATE titles SET content_id = @content_id, scrape_status = @scrape_status,
       scrape_attempts = @scrape_attempts WHERE key = @key`,
  ).run(p);
}

export function changeIdentity(
  db: DB,
  key: string,
  change: IdentityChange,
  otherShelves: string[],
): IdentityResult {
  return db.transaction((): IdentityResult => {
    settle(db);
    const files = db
      .prepare(
        'SELECT path, rel, title_key, size, mtime_ms FROM files WHERE title_key = ? ORDER BY part',
      )
      .all(key) as FileRow[];
    if (!files.length) throw new Error('This title has no files.');
    const paths = files.map((f) => f.path);
    const undo: IdentityUndo = { paths, rows: identitiesFor(db, paths), product: null };
    if (change.action === 'reset') {
      deleteIdentities(db, paths);
    } else {
      const id = change.action === 'id' ? change.id : null;
      saveIdentities(
        db,
        files.map((f) => ({
          path: f.path,
          size: f.size,
          mtime_ms: f.mtime_ms,
          kind: id ? 'jav' : 'other',
          // One key for all parts, so a multi-part title stays one title.
          key: id?.key ?? (key.startsWith('other:') ? key : `other:manual:${key}`),
          dvd_id: id?.dvdId ?? null,
          label: id?.label ?? null,
          number: id?.number ?? null,
          updated_at: Date.now(),
        })),
      );
    }
    const to = regroup(db, paths, otherShelves);
    // What the user said about VR is about these videos, so it goes along.
    const copied = db
      .prepare(
        `INSERT OR IGNORE INTO vr_choices (title_key, choice, updated_at)
         SELECT ?, choice, ? FROM vr_choices WHERE title_key = ?`,
      )
      .run(to, Date.now(), key);
    if (copied.changes) undo.vrChoice = to;
    const contentId = change.action === 'id' ? change.contentId : null;
    if (!contentId) return { key: to, undo, contentChanged: false };
    const was = db
      .prepare('SELECT key, content_id, scrape_status, scrape_attempts FROM titles WHERE key = ?')
      .get(to) as Product;
    if (was.content_id === contentId) return { key: to, undo, contentChanged: false };
    undo.product = was;
    setProduct(db, { ...was, ...NOT_FETCHED, content_id: contentId });
    return { key: to, undo, contentChanged: true };
  })();
}

/** Points a title at its old entry again. Needs new details if those of the other were saved. */
function restoreProduct(db: DB, was: Product): void {
  const now = db
    .prepare(
      `SELECT t.content_id, m.content_id saved FROM titles t
       LEFT JOIN metadata m ON m.title_key = t.key WHERE t.key = ? AND t.missing = 0`,
    )
    .get(was.key) as { content_id: string | null; saved: string | null } | undefined;
  if (!now || now.content_id === was.content_id) return;
  setProduct(db, now.saved === was.content_id ? was : { ...was, ...NOT_FETCHED });
}

/** Returns the title that holds the files again. */
export function undoIdentity(db: DB, undo: IdentityUndo, otherShelves: string[]): string {
  return db.transaction((): string => {
    settle(db);
    // A file that moved or went away meanwhile has nothing to restore.
    const known = db.prepare('SELECT 1 FROM files WHERE path = ?');
    const paths = undo.paths.filter((p) => known.get(p));
    if (!paths.length) throw new Error('Those files have moved since, so this can’t be undone.');
    deleteIdentities(db, paths);
    saveIdentities(
      db,
      undo.rows.filter((r) => paths.includes(r.path)),
    );
    if (undo.vrChoice) db.prepare('DELETE FROM vr_choices WHERE title_key = ?').run(undo.vrChoice);
    const back = regroup(db, paths, otherShelves);
    if (undo.product) restoreProduct(db, undo.product);
    return back;
  })();
}
