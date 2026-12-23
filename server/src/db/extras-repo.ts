/** Possible duplicates, shown in Review, and the videos that aren't listed. API contract. */
import { createHash } from 'node:crypto';
import { isUnder } from '../scan/scanner.js';
import type { DB } from './db.js';
import { cleanTitle, partId, titleId } from './library-repo.js';

export interface DuplicateCopy {
  /** Root-relative folder. */
  folder: string;
  /** A part in that folder, for "Open folder" (PartDetail.id). */
  part: string;
  /** Part numbers kept in this folder (1-based, in play order). */
  parts: number[];
  size: number;
}

export interface DuplicateTitle {
  /** This group, for keepDuplicate. */
  group: string;
  id: string;
  dvdId: string | null;
  title: string;
  copies: DuplicateCopy[];
}

export interface SameSizeFile {
  titleId: string;
  dvdId: string | null;
  title: string;
  name: string;
  folder: string;
  part: string;
}

export interface Duplicates {
  /** The same ID in more than one folder. */
  titles: DuplicateTitle[];
  /** Videos of exactly the same size in different titles: very likely the same file twice. */
  sameSize: { group: string; size: number; files: SameSizeFile[] }[];
}

/** Smaller videos are never counted as "the same file": short clips can match by chance. */
export const SAME_SIZE_MIN = 100 * 1024 * 1024;

interface Named {
  title_en: string | null;
  title_ja: string | null;
  display_name: string;
}
const nameOf = (r: Named) => cleanTitle(r.title_en) ?? cleanTitle(r.title_ja) ?? r.display_name;
const dirOf = (rel: string) => rel.split('/').slice(0, -1).join('/');

/** Changes when another copy turns up, so that one is asked about again. */
const groupId = (kind: 'id' | 'size', what: string, places: string[]) =>
  `${kind}:${what}:${createHash('sha1')
    .update([...places].sort().join('\n'))
    .digest('hex')
    .slice(0, 12)}`;

/** The user wants both copies: don't ask again (or do, after an undo). */
export function keepDuplicate(db: DB, group: string, keep: boolean): void {
  if (keep) {
    db.prepare('INSERT OR REPLACE INTO kept_duplicates (id, kept_at) VALUES (?, ?)').run(
      group,
      Date.now(),
    );
  } else {
    db.prepare('DELETE FROM kept_duplicates WHERE id = ?').run(group);
  }
}

export function duplicates(db: DB): Duplicates {
  const kept = new Set(
    (db.prepare('SELECT id FROM kept_duplicates').all() as { id: string }[]).map((r) => r.id),
  );
  const dupRows = db
    .prepare(
      `SELECT t.key, t.dvd_id, t.folders, t.display_name, m.title_en, m.title_ja
       FROM titles t LEFT JOIN metadata m ON m.title_key = t.key
       WHERE t.missing = 0 AND t.kind = 'jav' AND json_array_length(t.folders) > 1 ORDER BY t.key`,
    )
    .all() as ({ key: string; dvd_id: string | null; folders: string } & Named)[];
  const filesOf = db.prepare('SELECT rel, size FROM files WHERE title_key = ? ORDER BY part, rel');
  const titles = dupRows.map((t) => {
    const files = (filesOf.all(t.key) as { rel: string; size: number }[]).map((f, i) => ({
      ...f,
      n: i + 1,
    }));
    return {
      group: groupId('id', t.key, JSON.parse(t.folders) as string[]),
      id: titleId(t.key),
      dvdId: t.dvd_id,
      title: nameOf(t),
      copies: (JSON.parse(t.folders) as string[]).map((folder) => {
        const inside = files.filter((f) => dirOf(f.rel) === folder);
        return {
          folder,
          part: partId(inside[0]?.rel ?? ''),
          parts: inside.map((f) => f.n),
          size: inside.reduce((s, f) => s + f.size, 0),
        };
      }),
    };
  });

  const same = db
    .prepare(
      `SELECT f.size, f.rel, f.title_key, t.dvd_id, t.display_name, m.title_en, m.title_ja
       FROM files f JOIN titles t ON t.key = f.title_key AND t.missing = 0 AND t.kind = 'jav'
       LEFT JOIN metadata m ON m.title_key = t.key
       WHERE f.size >= ? AND f.size IN (
         SELECT f2.size FROM files f2 JOIN titles t2
           ON t2.key = f2.title_key AND t2.missing = 0 AND t2.kind = 'jav'
         GROUP BY f2.size HAVING count(DISTINCT f2.title_key) > 1
       )
       ORDER BY f.size DESC, f.rel`,
    )
    .all(SAME_SIZE_MIN) as ({
    size: number;
    rel: string;
    title_key: string;
    dvd_id: string | null;
  } & Named)[];
  const sameSize: Duplicates['sameSize'] = [];
  for (const r of same) {
    let g = sameSize.at(-1);
    if (g?.size !== r.size) {
      g = { group: '', size: r.size, files: [] };
      sameSize.push(g);
    }
    g.files.push({
      titleId: titleId(r.title_key),
      dvdId: r.dvd_id,
      title: nameOf(r),
      name: r.rel.split('/').pop() ?? r.rel,
      folder: dirOf(r.rel),
      part: partId(r.rel),
    });
  }

  for (const g of sameSize) {
    g.group = groupId(
      'size',
      String(g.size),
      g.files.map((f) => `${f.folder}/${f.name}`),
    );
  }
  return {
    titles: titles.filter((t) => !kept.has(t.group)),
    sameSize: sameSize.filter((g) => !kept.has(g.group)),
  };
}

export interface UnlistedVideo {
  id: string;
  name: string;
  folder: string;
  size: number;
  /** In a skipped folder, or because the user said it isn't JAV. */
  why: 'skipped' | 'choice';
}

/** Videos the library leaves out on purpose. (Those still to be decided on are in Review.) */
export function unlisted(db: DB, skipped: string[]): UnlistedVideo[] {
  const rows = db
    .prepare(
      `SELECT f.rel, f.size, f.title_key,
         EXISTS (SELECT 1 FROM identities i WHERE i.path = f.path) fixed
       FROM files f JOIN titles t ON t.key = f.title_key
       WHERE t.missing = 0 AND t.kind = 'other' ORDER BY f.rel`,
    )
    .all() as { rel: string; size: number; title_key: string; fixed: number }[];
  return rows.flatMap((r) => {
    const why = r.fixed
      ? ('choice' as const)
      : skipped.some((s) => isUnder(dirOf(r.rel), s))
        ? ('skipped' as const)
        : null;
    if (!why) return [];
    const name = r.rel.split('/').pop() ?? r.rel;
    return [{ id: titleId(r.title_key), name, folder: dirOf(r.rel), size: r.size, why }];
  });
}
