import type { SavedCovers } from '../scrape/images.js';
import type { Person, ScrapedMetadata } from '../scrape/types.js';
import type { DB } from './db.js';

export type ScrapeStatus = 'pending' | 'scraped' | 'cover-only' | 'not-found' | 'failed';

export interface ScrapeTarget {
  key: string;
  dvd_id: string;
  label: string;
  number: number;
  scrape_status: ScrapeStatus;
  scrape_attempts: number;
  file_names: string;
  /** The exact product found before, or picked by the user. */
  content_id?: string | null;
}

export interface TargetQuery {
  /** Include titles that failed before (transient errors). */
  retryFailed?: boolean;
  /** Re-scrape everything, including already scraped titles. */
  force?: boolean;
  /** Only these title keys or DVD ids. */
  only?: string[];
  limit?: number;
  maxAttempts?: number;
}

export function titlesToScrape(db: DB, q: TargetQuery = {}): ScrapeTarget[] {
  const where = ["t.kind = 'jav'", 't.missing = 0', 't.label IS NOT NULL'];
  const params: unknown[] = [];
  if (q.only?.length) {
    where.push(
      `(t.key IN (${q.only.map(() => '?').join(',')}) OR t.dvd_id IN (${q.only.map(() => '?').join(',')}))`,
    );
    params.push(...q.only, ...q.only);
  } else if (!q.force) {
    const statuses = q.retryFailed ? "('pending','failed')" : "('pending')";
    where.push(`t.scrape_status IN ${statuses}`);
    if (q.retryFailed) {
      where.push('t.scrape_attempts < ?');
      params.push(q.maxAttempts ?? 5);
    }
  }
  const sql = `
    SELECT t.key, t.dvd_id, t.label, t.number, t.scrape_status, t.scrape_attempts, t.content_id,
           group_concat(f.rel, char(10)) AS file_names
    FROM titles t JOIN files f ON f.title_key = t.key
    WHERE ${where.join(' AND ')}
    GROUP BY t.key ORDER BY t.key
    ${q.limit ? `LIMIT ${Math.max(1, Math.floor(q.limit))}` : ''}`;
  return db.prepare(sql).all(...params) as ScrapeTarget[];
}

export function markScrape(
  db: DB,
  key: string,
  status: ScrapeStatus,
  error: string | null = null,
): void {
  db.prepare(
    `UPDATE titles SET scrape_status = ?, scrape_error = ?, scraped_at = ?,
       scrape_attempts = CASE WHEN ? = 'failed' THEN scrape_attempts + 1 ELSE scrape_attempts END
     WHERE key = ?`,
  ).run(status, error, Date.now(), status, key);
}

/** Forgets saved details and cover when they are from another product than `contentId`. */
export function dropOtherProduct(db: DB, key: string, contentId: string | null): void {
  const saved = db.prepare('SELECT content_id c FROM metadata WHERE title_key = ?').get(key) as
    | { c: string }
    | undefined;
  if (!saved || saved.c === contentId) return;
  db.transaction(() => {
    for (const table of ['metadata', 'title_actresses', 'title_genres']) {
      db.prepare(`DELETE FROM ${table} WHERE title_key = ?`).run(key);
    }
    db.prepare(
      `UPDATE titles SET cover_dir = NULL, cover_w = NULL, cover_h = NULL, cover_color = NULL
       WHERE key = ?`,
    ).run(key);
  })();
}

/** DMM's numbers are positive; what only other sites know gets one below zero. */
const ownId = (db: DB, table: 'actresses' | 'genres'): number =>
  (db.prepare(`SELECT min(0, coalesce(min(id), 0)) - 1 id FROM ${table}`).get() as { id: number })
    .id;

/** The actress with this name. The other sites don't have DMM's number for her. */
function knownActress(db: DB, a: Person, where = '1 = 1'): number | null {
  const row = db
    .prepare(
      `SELECT id FROM actresses WHERE ${where} AND
         (name_kanji = @kanji OR name_romaji = @romaji COLLATE NOCASE) ORDER BY id DESC LIMIT 1`,
    )
    .get({ kanji: a.nameKanji, romaji: a.nameRomaji }) as { id: number } | undefined;
  return row?.id ?? null;
}

/** DMM's number is known now: titles that had her under a number of our own move along. */
function adoptActress(db: DB, id: number, a: Person): void {
  const own = knownActress(db, a, 'id < 0');
  if (own === null || own === id) return;
  db.prepare('UPDATE OR IGNORE title_actresses SET actress_id = ? WHERE actress_id = ?').run(
    id,
    own,
  );
  db.prepare('DELETE FROM title_actresses WHERE actress_id = ?').run(own);
  db.prepare('DELETE FROM actresses WHERE id = ?').run(own);
}

export function saveMetadata(
  db: DB,
  key: string,
  md: ScrapedMetadata,
  covers: SavedCovers | null,
  status: ScrapeStatus,
): void {
  const tx = db.transaction(() => {
    dropOtherProduct(db, key, md.contentId);
    db.prepare(
      `INSERT OR REPLACE INTO metadata (title_key, source, content_id, dvd_id, title_en, title_en_machine,
         title_ja, description, release_date, runtime_mins, maker_id, maker_en, maker_ja, label_id,
         label_en, label_ja, series_id, series_en, series_ja, directors, gallery, jacket_full_url,
         jacket_thumb_url, sample_url, raw, updated_at)
       VALUES (@key, @source, @contentId, @dvdId, @titleEn, @titleEnMachine, @titleJa, @description,
         @releaseDate, @runtimeMins, @makerId, @makerEn, @makerJa, @labelId, @labelEn, @labelJa,
         @seriesId, @seriesEn, @seriesJa, @directors, @gallery, @jacketFullUrl, @jacketThumbUrl,
         @sampleUrl, @raw, @now)`,
    ).run({
      key,
      source: md.source,
      contentId: md.contentId,
      dvdId: md.dvdId,
      titleEn: md.titleEn,
      titleEnMachine: md.titleEnMachine ? 1 : 0,
      titleJa: md.titleJa,
      description: md.description,
      releaseDate: md.releaseDate,
      runtimeMins: md.runtimeMins,
      makerId: md.maker?.id ?? null,
      makerEn: md.maker?.nameEn ?? null,
      makerJa: md.maker?.nameJa ?? null,
      labelId: md.label?.id ?? null,
      labelEn: md.label?.nameEn ?? null,
      labelJa: md.label?.nameJa ?? null,
      seriesId: md.series?.id ?? null,
      seriesEn: md.series?.nameEn ?? null,
      seriesJa: md.series?.nameJa ?? null,
      directors: JSON.stringify(md.directors),
      gallery: JSON.stringify(md.gallery),
      jacketFullUrl: md.jacketFullUrl,
      jacketThumbUrl: md.jacketThumbUrl,
      sampleUrl: md.sampleUrl,
      raw: JSON.stringify(md.raw),
      now: Date.now(),
    });

    db.prepare('DELETE FROM title_actresses WHERE title_key = ?').run(key);
    const upA = db.prepare(
      `INSERT INTO actresses (id, name_romaji, name_kanji, name_kana, image_url) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name_romaji = excluded.name_romaji, name_kanji = excluded.name_kanji,
         name_kana = excluded.name_kana, image_url = COALESCE(excluded.image_url, image_url)`,
    );
    const link = db.prepare(
      'INSERT OR IGNORE INTO title_actresses (title_key, actress_id, ord) VALUES (?, ?, ?)',
    );
    md.actresses.forEach((a, i) => {
      let id = a.id;
      if (id !== null) {
        upA.run(id, a.nameRomaji, a.nameKanji, a.nameKana, a.imageUrl);
        adoptActress(db, id, a);
      } else {
        id = knownActress(db, a);
        if (id === null) {
          if (!a.nameRomaji && !a.nameKanji) return;
          id = ownId(db, 'actresses');
          upA.run(id, a.nameRomaji, a.nameKanji, a.nameKana, a.imageUrl);
        }
      }
      link.run(key, id, i);
    });

    db.prepare('DELETE FROM title_genres WHERE title_key = ?').run(key);
    const upG = db.prepare(
      `INSERT INTO genres (id, name_en, name_ja) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name_en = excluded.name_en, name_ja = excluded.name_ja`,
    );
    const linkG = db.prepare(
      'INSERT OR IGNORE INTO title_genres (title_key, genre_id) VALUES (?, ?)',
    );
    for (const g of md.genres) {
      let id = g.id;
      if (id === null) {
        if (!g.nameEn) continue;
        const known = db
          .prepare('SELECT id FROM genres WHERE name_en = ? COLLATE NOCASE ORDER BY id DESC')
          .get(g.nameEn) as { id: number } | undefined;
        id = known?.id ?? ownId(db, 'genres');
        if (!known) upG.run(id, g.nameEn, g.nameJa);
      } else {
        upG.run(id, g.nameEn, g.nameJa);
      }
      linkG.run(key, id);
    }

    db.prepare(
      // COALESCE: a re-scrape whose cover download failed keeps the cover we already had. (One of
      // another product is gone by now.)
      `UPDATE titles SET content_id = ?, cover_dir = COALESCE(?, cover_dir), cover_w = COALESCE(?, cover_w),
         cover_h = COALESCE(?, cover_h), cover_color = COALESCE(?, cover_color),
         scrape_status = ?, scrape_error = NULL, scraped_at = ? WHERE key = ?`,
    ).run(
      md.contentId,
      covers?.dir ?? null,
      covers?.width ?? null,
      covers?.height ?? null,
      covers?.color ?? null,
      status,
      Date.now(),
      key,
    );
  });
  tx();
}

export function actressesNeedingImage(db: DB): { id: number; image_url: string }[] {
  return db
    .prepare(
      'SELECT id, image_url FROM actresses WHERE image_url IS NOT NULL AND image_path IS NULL',
    )
    .all() as { id: number; image_url: string }[];
}

export function setActressImage(db: DB, id: number, path: string | null): void {
  // '' marks "tried, no image" so we don't retry forever.
  db.prepare('UPDATE actresses SET image_path = ? WHERE id = ?').run(path ?? '', id);
}

export function scrapeSummary(db: DB): Record<string, number> {
  const rows = db
    .prepare(
      "SELECT scrape_status s, count(*) n FROM titles WHERE kind = 'jav' AND missing = 0 GROUP BY s",
    )
    .all() as { s: string; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.s, r.n]));
}
