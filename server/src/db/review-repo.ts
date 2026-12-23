/** What still needs the user's eye (Review), and what the scraper and previews are up to (Queue). */
import path from 'node:path';
import { extractId } from '../scan/id-matcher.js';
import { isUnder } from '../scan/scanner.js';
import type { DB } from './db.js';
import { duplicates } from './extras-repo.js';
import { filesNeedingFrames } from './frames-repo.js';
import { titleId } from './library-repo.js';

export type ReviewReason = 'conflict' | 'no-id' | 'not-found' | 'cover-only';

export interface IdCandidate {
  dvdId: string;
  key: string;
  from: 'file' | 'folder' | 'current';
  /** The piece of the name it was read from. */
  token: string | null;
}

/** Everything needed to decide on a title's ID. */
export interface IdentityInfo {
  id: string;
  kind: 'jav' | 'other';
  dvdId: string | null;
  /** Null when nothing is wrong with it. */
  reason: ReviewReason | null;
  file: string;
  folder: string;
  parts: number;
  size: number;
  status: string;
  /** Set or confirmed by the user. */
  manual: boolean;
  candidates: IdCandidate[];
}

interface Row {
  key: string;
  kind: 'jav' | 'other';
  dvd_id: string | null;
  conflict: string | null;
  scrape_status: string;
  scraped_at: number | null;
  part_count: number;
  total_size: number;
  folders: string;
  fixed_at: number | null;
}

const COLS = `t.key, t.kind, t.dvd_id, t.conflict, t.scrape_status, t.scraped_at, t.part_count,
  t.total_size, t.folders,
  (SELECT max(i.updated_at) FROM identities i JOIN files f ON f.path = i.path
   WHERE f.title_key = t.key) fixed_at`;

function reasonFor(r: Row, otherShelves: string[]): ReviewReason | null {
  if (r.kind === 'other') {
    const folder = (JSON.parse(r.folders) as string[])[0] ?? '';
    return r.fixed_at || otherShelves.some((s) => isUnder(folder, s)) ? null : 'no-id';
  }
  if (r.conflict) return 'conflict';
  if (r.scrape_status !== 'not-found' && r.scrape_status !== 'cover-only') return null;
  // Confirmed after the last attempt: the user knows there is nothing more to find.
  return r.fixed_at && r.fixed_at > (r.scraped_at ?? 0) ? null : r.scrape_status;
}

function describe(db: DB, r: Row, otherShelves: string[]): IdentityInfo {
  const rels = (
    db.prepare('SELECT rel FROM files WHERE title_key = ? ORDER BY part, rel').all(r.key) as {
      rel: string;
    }[]
  ).map((x) => x.rel);
  const candidates: IdCandidate[] = [];
  const add = (text: string, from: 'file' | 'folder') => {
    const m = extractId(text);
    if (m && !candidates.some((c) => c.key === m.key)) {
      candidates.push({ dvdId: m.dvdId, key: m.key, from, token: m.token });
    }
  };
  for (const rel of rels) add(path.posix.basename(rel), 'file');
  for (const rel of rels) add(path.posix.basename(path.posix.dirname(rel)), 'folder');
  if (r.dvd_id && !candidates.some((c) => c.key === r.key)) {
    candidates.unshift({ dvdId: r.dvd_id, key: r.key, from: 'current', token: null });
  }
  const first = rels[0] ?? '';
  const dir = path.posix.dirname(first);
  return {
    id: titleId(r.key),
    kind: r.kind,
    dvdId: r.dvd_id,
    reason: reasonFor(r, otherShelves),
    file: path.posix.basename(first),
    folder: dir === '.' ? '' : dir,
    parts: r.part_count,
    size: r.total_size,
    status: r.scrape_status,
    manual: r.fixed_at !== null,
    candidates: candidates.slice(0, 3),
  };
}

export function identityInfo(db: DB, key: string, otherShelves: string[]): IdentityInfo | null {
  const r = db.prepare(`SELECT ${COLS} FROM titles t WHERE t.key = ? AND t.missing = 0`).get(key);
  return r ? describe(db, r as Row, otherShelves) : null;
}

function rowsToReview(db: DB, otherShelves: string[]): Row[] {
  const rows = db
    .prepare(
      `SELECT ${COLS} FROM titles t WHERE t.missing = 0 AND
         (t.conflict IS NOT NULL OR t.kind = 'other' OR t.scrape_status IN ('not-found','cover-only'))
       ORDER BY t.kind, t.display_name`,
    )
    .all() as Row[];
  return rows.filter((r) => reasonFor(r, otherShelves));
}

export const reviewItems = (db: DB, otherShelves: string[]): IdentityInfo[] =>
  rowsToReview(db, otherShelves).map((r) => describe(db, r, otherShelves));

export function reviewCount(db: DB, otherShelves: string[]): number {
  const d = duplicates(db);
  return rowsToReview(db, otherShelves).length + d.titles.length + d.sameSize.length;
}

export interface QueueTitle {
  id: string;
  name: string;
  status: string;
  error: string | null;
}

export interface QueuePart {
  id: string;
  name: string;
  /** Unique among the parts listed. */
  file: string;
  part: number;
  error: string | null;
}

export interface QueueState {
  waiting: QueueTitle[];
  problems: QueueTitle[];
  previewsWaiting: number;
  previewsNext: QueuePart[];
  previewsFailed: QueuePart[];
}

export function queueState(db: DB): QueueState {
  const titles = db
    .prepare(
      `SELECT key, display_name name, scrape_status status, scrape_error error FROM titles
       WHERE kind = 'jav' AND missing = 0 AND scrape_status != 'scraped' ORDER BY display_name`,
    )
    .all() as { key: string; name: string; status: string; error: string | null }[];
  const all = titles.map(({ key, ...t }): QueueTitle => ({ id: titleId(key), ...t }));
  const part = (f: { title_key: string; rel: string; part: number }, error: string | null) => ({
    id: titleId(f.title_key),
    name: f.title_key,
    file: f.rel,
    part: f.part,
    error,
  });
  const next = filesNeedingFrames(db);
  const failed = db
    .prepare(
      `SELECT f.title_key, f.rel, f.part, f.frames_error FROM files f
       JOIN titles t ON t.key = f.title_key
       WHERE t.missing = 0 AND t.kind = 'jav' AND f.frames_status = 'failed' ORDER BY t.display_name, f.part`,
    )
    .all() as { title_key: string; rel: string; part: number; frames_error: string | null }[];
  return {
    waiting: all.filter((t) => t.status === 'pending'),
    problems: all.filter((t) => t.status !== 'pending'),
    previewsWaiting: next.length,
    previewsNext: next.slice(0, 8).map((f) => part(f, null)),
    previewsFailed: failed.map((f) => part(f, f.frames_error)),
  };
}
