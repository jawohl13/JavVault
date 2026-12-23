/** Which videos are left out because their folder is for non-VR titles only. */
import path from 'node:path';
import { folderOf, type LibraryFolder } from '../fs/config.js';
import { hasVrTag } from '../media/vr-format.js';
import { identify } from '../scan/id-matcher.js';
import type { Identity } from '../scan/scanner.js';
import type { DB } from './db.js';

/** DMM's file names for its 8K VR downloads: "aqubl00014_1_8k". */
const DMM_VR_FILE = /[a-z]\d{5}_\d+_(8k|uhq)(?![a-z0-9])/i;

/**
 * Labels DMM calls VR, going by the titles in the other folders. Titles in the non-VR folders
 * don't count: once left out they are forgotten, and the answer must not change because of that.
 */
function vrLabels(db: DB, folders: readonly LibraryFolder[]): Set<string> {
  const rows = db
    .prepare(
      `SELECT t.label, f.path, EXISTS (
         SELECT 1 FROM title_genres tg JOIN genres g ON g.id = tg.genre_id
         WHERE tg.title_key = t.key AND (g.name_en LIKE '%VR%' OR g.name_ja LIKE '%VR%')) vr
       FROM titles t JOIN files f ON f.title_key = t.key
       WHERE t.label IS NOT NULL AND t.scrape_status = 'scraped'`,
    )
    .all() as { label: string; path: string; vr: 0 | 1 }[];
  const known = rows.filter((r) => folderOf(folders, r.path)?.type !== 'nonvr');
  const flat = new Set(known.filter((r) => !r.vr).map((r) => r.label));
  return new Set(known.filter((r) => r.vr && !flat.has(r.label)).map((r) => r.label));
}

type Id = Pick<Identity, 'key' | 'label'>;

/**
 * Tells for each video whether it is VR in a non-VR folder. `known`: its ID, when that isn't
 * read from its name. Only "Shown as Non-VR" keeps it listed: fixing an ID says nothing about VR.
 */
export function vrLeftOut(
  db: DB,
  folders: readonly LibraryFolder[],
): (file: string, known?: Id) => boolean {
  if (!folders.some((f) => f.type === 'nonvr')) return () => false;
  const labels = vrLabels(db, folders);
  const chosen = new Set(
    (
      db.prepare("SELECT title_key FROM vr_choices WHERE choice = 'nonvr'").all() as {
        title_key: string;
      }[]
    ).map((r) => r.title_key),
  );
  return (file, known) => {
    if (folderOf(folders, file)?.type !== 'nonvr') return false;
    const name = path.basename(file);
    const dir = path.basename(path.dirname(file));
    const id = known ?? identify(name, dir).match;
    if (id && chosen.has(id.key)) return false;
    return (
      (!!id && (/VR$/.test(id.label ?? '') || labels.has(id.label ?? ''))) ||
      hasVrTag(name) ||
      /(^|[^a-z0-9])vr([^a-z0-9-]|$)/i.test(dir) ||
      DMM_VR_FILE.test(name)
    );
  };
}
