import { folderOf, type LibraryFolder, needsId } from '../fs/config.js';
import { coverDirFor } from '../scrape/images.js';
import type { DB } from './db.js';
import { vrLeftOut } from './vr-filter.js';

export interface MissingTitle {
  key: string;
  display_name: string;
  kind: string;
}

/** Titles whose files now belong to another title (a corrected ID): nothing is really missing. */
export function replacedTitles(db: DB): string[] {
  const rows = db
    .prepare(
      'SELECT key FROM titles WHERE missing = 1 AND key NOT IN (SELECT title_key FROM files)',
    )
    .all() as { key: string }[];
  return rows.map((r) => r.key);
}

/** Titles a complete scan no longer found on disk. */
export function missingTitles(db: DB): MissingTitle[] {
  return db
    .prepare('SELECT key, display_name, kind FROM titles WHERE missing = 1 ORDER BY display_name')
    .all() as MissingTitle[];
}

/**
 * Titles that were listed before their folder was set to ignore them: videos without an ID, and VR
 * titles in a non-VR folder. Those with details are not in here, so that changing the type of a
 * big folder by mistake can't throw much away without a question.
 */
export function ignoredTitles(db: DB, folders: readonly LibraryFolder[]): string[] {
  const rows = db
    .prepare(
      `SELECT f.path, f.title_key, t.kind, t.label, t.scrape_status FROM files f
       JOIN titles t ON t.key = f.title_key WHERE t.missing = 1`,
    )
    .all() as {
    path: string;
    title_key: string;
    kind: string;
    label: string | null;
    scrape_status: string;
  }[];
  const leftOut = vrLeftOut(db, folders);
  const ignored = (r: (typeof rows)[number]) =>
    (r.kind === 'other' && needsId(folders, r.path)) ||
    (r.scrape_status === 'pending' && leftOut(r.path, { key: r.title_key, label: r.label }));
  const wanted = new Set(rows.filter((r) => !ignored(r)).map((r) => r.title_key));
  return [...new Set(rows.map((r) => r.title_key))].filter((k) => !wanted.has(k));
}

/** Missing titles whose videos are all in folders that aren't in the list. */
export function outsideTitles(db: DB, folders: readonly LibraryFolder[]): string[] {
  const rows = db
    .prepare(
      'SELECT f.path, f.title_key FROM files f JOIN titles t ON t.key = f.title_key WHERE t.missing = 1',
    )
    .all() as { path: string; title_key: string }[];
  const inside = new Set(rows.filter((r) => folderOf(folders, r.path)).map((r) => r.title_key));
  return [...new Set(rows.map((r) => r.title_key))].filter((k) => !inside.has(k));
}

/** Library folders that had some of these missing titles, and where no title is left. */
export function emptiedFolders(
  db: DB,
  folders: readonly LibraryFolder[],
  missing: ReadonlySet<string>,
): string[] {
  if (!missing.size) return [];
  const rows = db
    .prepare(
      'SELECT f.path, f.title_key, t.missing FROM files f JOIN titles t ON t.key = f.title_key',
    )
    .all() as { path: string; title_key: string; missing: number }[];
  const gone = new Set<string>();
  const alive = new Set<string>();
  for (const r of rows) {
    const folder = folderOf(folders, r.path)?.path;
    if (!folder) continue;
    if (!r.missing) alive.add(folder);
    else if (missing.has(r.title_key)) gone.add(folder);
  }
  return [...gone].filter((f) => !alive.has(f));
}

export function presentTitleCount(db: DB): number {
  return (db.prepare('SELECT count(*) n FROM titles WHERE missing = 0').get() as { n: number }).n;
}

/**
 * Deletes titles and everything hanging off them (files, subtitles, metadata, actress/genre links
 * cascade via foreign keys), then actresses/genres no longer used by any title.
 */
export function deleteTitles(db: DB, keys: string[]): void {
  const del = db.prepare('DELETE FROM titles WHERE key = ?');
  db.transaction(() => {
    for (const k of keys) del.run(k);
    db.exec(`
      DELETE FROM actresses WHERE id NOT IN (SELECT actress_id FROM title_actresses);
      DELETE FROM genres WHERE id NOT IN (SELECT genre_id FROM title_genres);`);
  })();
}

/** Videos that aren't listed need no preview pictures: forget them, so the files are cleaned up. */
export function dropUnlistedFrames(db: DB): void {
  db.exec(`
    UPDATE files SET frames_status = 'none', frames_dir = NULL, frames_json = NULL,
      frames_error = NULL, frames_size = NULL, frames_mtime = NULL
    WHERE frames_status != 'none' AND title_key IN (SELECT key FROM titles WHERE kind = 'other')`);
}

/**
 * Every cache entry the DB still points at: covers/<key>, frames/<hash>, actresses/<id>.jpg. The
 * cover folder of every title counts, because covers are written just before the DB row is.
 */
export function referencedCacheEntries(db: DB): Set<string> {
  const rows = db
    .prepare(
      `SELECT cover_dir p FROM titles WHERE cover_dir IS NOT NULL
       UNION SELECT frames_dir FROM files WHERE frames_dir IS NOT NULL
       UNION SELECT image_path FROM actresses WHERE image_path IS NOT NULL AND image_path != ''`,
    )
    .all() as { p: string }[];
  const keys = db.prepare('SELECT key FROM titles').all() as { key: string }[];
  return new Set([
    ...rows.map((r) => r.p.replace(/\\/g, '/')),
    ...keys.map((r) => coverDirFor(r.key)),
  ]);
}
