/** Read queries behind the web UI. Shapes here are the API contract (web/src/api/types.ts). */
import { createHash } from 'node:crypto';
import { folderOf, type LibraryFolder, takesSubtitles } from '../fs/config.js';
import { isVr, type VrReason } from '../media/is-vr.js';
import { coverDirFor } from '../scrape/images.js';
import type { DB } from './db.js';
import { queueStates } from './subtitle-repo.js';

export interface PersonRef {
  id: number;
  name: string;
  ja: string | null;
}

export interface TitleCard {
  /** The title's key: its DVD id. */
  id: string;
  dvdId: string | null;
  label: string | null;
  number: number | null;
  title: string;
  titleJa: string | null;
  shelf: string;
  maker: string | null;
  labelName: string | null;
  series: string | null;
  genres: string[];
  actresses: PersonRef[];
  release: string | null;
  added: number;
  parts: number;
  size: number;
  duration: number;
  /** Widest video in the title, in pixels. */
  width: number;
  srt: number;
  /** Videos without English subtitles, and how long those are together. */
  noEnglish: number;
  noEnglishSeconds: number;
  /** Its subtitles: 'waiting' or being made, or they need a look. */
  subs: 'waiting' | 'look' | null;
  /** JavVault may save subtitles next to its videos. */
  subsAllowed: boolean;
  status: string;
  vr: boolean;
  cover: { small: string; large: string } | null;
  color: string | null;
  /** Up to 6 frames spread over the whole title, for hover scrubbing. */
  scrub: string[];
}

export interface FrameRef {
  i: number;
  t: number;
  tile: string;
  view: string;
  w: number;
  h: number;
}

export interface PartDetail {
  /** Unique within the title (two copies of a title can hold files with the same name). */
  id: string;
  part: number;
  name: string;
  size: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  vcodec: string | null;
  acodec: string | null;
  bitrate: number | null;
  layout: string | null;
  framesStatus: 'none' | 'done' | 'failed';
  framesError: string | null;
  /** Null: not looked at yet. */
  english: boolean | null;
  frames: FrameRef[];
}

export interface TitleDetail extends TitleCard {
  directors: string[];
  folders: string[];
  subtitles: { name: string; lang: string }[];
  files: PartDetail[];
  gallery: number;
  source: string | null;
  scrapedAt: number | null;
  jacket: string | null;
  conflict: string | null;
  /** The user picked the cover from the preview pictures. */
  customCover: boolean;
  /** What decided whether this is VR. */
  vrReason: VrReason;
}

interface TitleRow {
  key: string;
  vr_choice: 'vr' | 'nonvr' | null;
  dvd_id: string | null;
  label: string | null;
  number: number | null;
  display_name: string;
  shelf: string;
  folders: string;
  conflict: string | null;
  part_count: number;
  total_size: number;
  subtitle_count: number;
  first_seen: number;
  scrape_status: string;
  scraped_at: number | null;
  cover_dir: string | null;
  cover_color: string | null;
  cover_frame: string | null;
  title_en: string | null;
  title_ja: string | null;
  release_date: string | null;
  maker: string | null;
  label_name: string | null;
  series: string | null;
  source: string | null;
  directors: string | null;
  gallery: string | null;
}

interface FileRow {
  path: string;
  rel: string;
  title_key: string;
  part: number;
  size: number;
  duration_s: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  vcodec: string | null;
  acodec: string | null;
  bitrate: number | null;
  frames_status: 'none' | 'done' | 'failed';
  frames_dir: string | null;
  frames_json: string | null;
  frames_error: string | null;
  frames_mtime: number | null;
  added_ms: number | null;
  english: number | null;
}

const SELECT_TITLES = `
  SELECT t.key, v.choice vr_choice, t.dvd_id, t.label, t.number, t.display_name, t.shelf, t.folders, t.conflict,
         t.part_count, t.total_size, t.subtitle_count, t.first_seen, t.scrape_status, t.scraped_at,
         t.cover_dir, t.cover_color, t.cover_frame, m.title_en, m.title_ja, m.release_date,
         COALESCE(m.maker_en, m.maker_ja) maker, COALESCE(m.label_en, m.label_ja) label_name,
         COALESCE(m.series_en, m.series_ja) series, m.source, m.directors, m.gallery
  FROM titles t LEFT JOIN metadata m ON m.title_key = t.key
    LEFT JOIN vr_choices v ON v.title_key = t.key
  WHERE t.missing = 0 AND t.kind = 'jav'`;

const shortHash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12);

/** A part's id within its title (PartDetail.id), from its root-relative path. */
export const partId = shortHash;

/** URL-safe id: the key itself, or a short hash for videos without an ID (only in Review). */
export const titleId = (key: string): string =>
  key.startsWith('other:') ? `o-${shortHash(key)}` : key;

/** The app shows what is VR in its own way, so the "[VR]" DMM puts in front is just noise. */
export function cleanTitle(s: string | null): string | null {
  if (!s) return null;
  const out = s.replace(/^\s*(?:[[(【]?\s*VR\s*[\])】]|VR\s+-)\s*/i, '').trim();
  return out || null;
}

const img = (rel: string, version: number | null) =>
  `/img/${rel.split('/').map(encodeURIComponent).join('/')}?v=${version ?? 0}`;

interface StoredFrames {
  layout: string | null;
  frames: { i: number; t: number; w: number; h: number }[];
}

function storedFrames(f: FileRow): StoredFrames {
  if (f.frames_status !== 'done' || !f.frames_json || !f.frames_dir) {
    return { layout: null, frames: [] };
  }
  return JSON.parse(f.frames_json) as StoredFrames;
}

const frameImg = (f: FileRow, i: number, size: 480 | 1080): string =>
  img(`${f.frames_dir}/${String(i).padStart(2, '0')}-${size}.webp`, f.frames_mtime);

function parseFrames(f: FileRow): { layout: string | null; frames: FrameRef[] } {
  const { layout, frames } = storedFrames(f);
  return {
    layout,
    frames: frames.map(({ i, t, w, h }) => ({
      ...{ i, t, w, h },
      tile: frameImg(f, i, 480),
      view: frameImg(f, i, 1080),
    })),
  };
}

/** `n` items evenly spread over the list (all of them when there are fewer). */
export function spread<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items;
  return Array.from(
    { length: n },
    (_, i) => items[Math.floor(((i + 0.5) / n) * items.length)] as T,
  );
}

function vrOf(t: TitleRow, files: FileRow[], genres: string[], folders: readonly LibraryFolder[]) {
  return isVr({
    choice: t.vr_choice,
    folder: folderOf(folders, files[0]?.path ?? '')?.type ?? 'auto',
    genres,
    label: t.label,
    files: files.map((f) => ({ ...f, name: fileName(f.rel) })),
  });
}

function toCard(
  t: TitleRow,
  files: FileRow[],
  actresses: PersonRef[],
  genres: string[],
  folders: readonly LibraryFolder[],
  queue: Map<string, 'waiting' | 'look'>,
): TitleCard {
  // One nobody has looked at yet counts too: making them looks for itself.
  const without = files.filter((f) => f.english !== 1);
  const states = files.map((f) => queue.get(f.path));
  // Addresses are only made for the few pictures a card shows: with thousands of videos that is
  // the difference between a blink and a second in which nothing else is answered.
  const all = files.flatMap((f) => storedFrames(f).frames.map(({ i }) => ({ f, i })));
  // Without a jacket: the picture the user chose, or one about 30% into the first part.
  const start = all.filter((x) => x.f === files[0]);
  // The day its first part was put on the drive: a part added later doesn't make it new again.
  const dates = files.flatMap((f) => (f.added_ms ? [f.added_ms] : []));
  const chosen = t.cover_frame && all.find((x) => `${x.f.frames_dir}/${x.i}` === t.cover_frame);
  const still = t.cover_dir ? null : chosen || start[Math.floor(start.length * 0.3)];
  const stillImg = still ? frameImg(still.f, still.i, 480) : null;
  return {
    id: titleId(t.key),
    dvdId: t.dvd_id,
    label: t.label,
    number: t.number,
    title: cleanTitle(t.title_en) ?? cleanTitle(t.title_ja) ?? t.display_name,
    titleJa: cleanTitle(t.title_ja),
    shelf: t.shelf,
    maker: t.maker,
    labelName: t.label_name,
    series: t.series,
    genres,
    actresses,
    release: t.release_date,
    added: Math.min(...dates, dates.length ? Number.POSITIVE_INFINITY : t.first_seen),
    parts: t.part_count,
    size: t.total_size,
    duration: files.reduce((s, f) => s + (f.duration_s ?? 0), 0),
    width: files.reduce((w, f) => Math.max(w, f.width ?? 0), 0),
    srt: t.subtitle_count,
    noEnglish: without.length,
    noEnglishSeconds: without.reduce((s, f) => s + (f.duration_s ?? 0), 0),
    subs: states.includes('waiting') ? 'waiting' : states.includes('look') ? 'look' : null,
    subsAllowed: (without.length ? without : files).some((f) =>
      takesSubtitles(folderOf(folders, f.path)),
    ),
    status: t.scrape_status,
    vr: vrOf(t, files, genres, folders).vr,
    cover: t.cover_dir
      ? {
          small: img(`${t.cover_dir}/poster-240.webp`, t.scraped_at),
          large: img(`${t.cover_dir}/poster.webp`, t.scraped_at),
        }
      : stillImg
        ? { small: stillImg, large: stillImg }
        : null,
    color: t.cover_color,
    scrub: spread(all, 6).map((x) => frameImg(x.f, x.i, 480)),
  };
}

const FILE_COLS = `path, rel, title_key, part, size, duration_s, width, height, fps, vcodec, acodec,
  bitrate, frames_status, frames_dir, frames_json, frames_error, frames_mtime,
  added_ms, english`;

function group<T, V>(rows: T[], key: (r: T) => string, value: (r: T) => V): Map<string, V[]> {
  const out = new Map<string, V[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(value(r));
    else out.set(k, [value(r)]);
  }
  return out;
}

function links(db: DB, key?: string) {
  const where = key === undefined ? '' : 'WHERE ta.title_key = ?';
  const args = key === undefined ? [] : [key];
  const people = db
    .prepare(
      `SELECT ta.title_key k, a.id, a.name_romaji, a.name_kanji FROM title_actresses ta
       JOIN actresses a ON a.id = ta.actress_id ${where} ORDER BY ta.title_key, ta.ord`,
    )
    .all(...args) as {
    k: string;
    id: number;
    name_romaji: string | null;
    name_kanji: string | null;
  }[];
  const genres = db
    .prepare(
      `SELECT ta.title_key k, COALESCE(g.name_en, g.name_ja) name FROM title_genres ta
       JOIN genres g ON g.id = ta.genre_id ${where} ORDER BY name`,
    )
    .all(...args) as { k: string; name: string | null }[];
  return {
    people: group(
      people,
      (p) => p.k,
      (p): PersonRef => ({
        id: p.id,
        name: p.name_romaji ?? p.name_kanji ?? `#${p.id}`,
        ja: p.name_kanji,
      }),
    ),
    genres: group(
      genres.filter((g) => g.name),
      (g) => g.k,
      (g) => g.name as string,
    ),
  };
}

export function listTitles(db: DB, folders: readonly LibraryFolder[]): TitleCard[] {
  const rows = db.prepare(SELECT_TITLES).all() as TitleRow[];
  const files = group(
    db.prepare(`SELECT ${FILE_COLS} FROM files ORDER BY title_key, part, rel`).all() as FileRow[],
    (f) => f.title_key,
    (f) => f,
  );
  const l = links(db);
  const queue = queueStates(db);
  return rows.map((t) =>
    toCard(
      t,
      files.get(t.key) ?? [],
      l.people.get(t.key) ?? [],
      l.genres.get(t.key) ?? [],
      folders,
      queue,
    ),
  );
}

/** Resolves a URL id back to the title key. */
export function keyForId(db: DB, id: string): string | null {
  if (!id.startsWith('o-')) {
    const r = db.prepare('SELECT key FROM titles WHERE key = ? AND missing = 0').get(id);
    return (r as { key: string } | undefined)?.key ?? null;
  }
  const rows = db.prepare("SELECT key FROM titles WHERE kind = 'other' AND missing = 0").all();
  return (rows as { key: string }[]).find((r) => titleId(r.key) === id)?.key ?? null;
}

const fileName = (rel: string) => rel.split('/').pop() ?? rel;

export function getTitle(
  db: DB,
  key: string,
  folders: readonly LibraryFolder[],
): TitleDetail | null {
  const t = db.prepare(`${SELECT_TITLES} AND t.key = ?`).get(key) as TitleRow | undefined;
  if (!t) return null;
  const files = db
    .prepare(`SELECT ${FILE_COLS} FROM files WHERE title_key = ? ORDER BY part, rel`)
    .all(key) as FileRow[];
  const subs = db
    .prepare('SELECT rel, lang FROM subtitles WHERE title_key = ? ORDER BY rel')
    .all(key) as { rel: string; lang: string }[];
  const l = links(db, key);
  const directors = (
    JSON.parse(t.directors ?? '[]') as { nameRomaji: string | null; nameKanji: string | null }[]
  )
    .map((d) => d.nameRomaji ?? d.nameKanji)
    .filter((n): n is string => !!n);
  const genres = l.genres.get(key) ?? [];
  return {
    ...toCard(t, files, l.people.get(key) ?? [], genres, folders, queueStates(db)),
    vrReason: vrOf(t, files, genres, folders).reason,
    directors,
    folders: JSON.parse(t.folders) as string[],
    subtitles: subs.map((s) => ({ name: fileName(s.rel), lang: s.lang })),
    files: files.map((f) => {
      const { layout, frames } = parseFrames(f);
      return {
        id: shortHash(f.rel),
        part: f.part,
        name: fileName(f.rel),
        size: f.size,
        duration: f.duration_s,
        width: f.width,
        height: f.height,
        fps: f.fps,
        vcodec: f.vcodec,
        acodec: f.acodec,
        bitrate: f.bitrate,
        layout,
        framesStatus: f.frames_status,
        framesError: f.frames_error,
        english: f.english === null ? null : f.english === 1,
        frames,
      };
    }),
    gallery: (JSON.parse(t.gallery ?? '[]') as unknown[]).length,
    source: t.source,
    scrapedAt: t.scraped_at,
    jacket: t.cover_dir ? img(`${t.cover_dir}/jacket.jpg`, t.scraped_at) : null,
    conflict: t.conflict,
    customCover: !t.cover_dir && t.cover_frame !== null,
  };
}

/**
 * Uses a preview picture as the cover of a title without a jacket (null: back to the default).
 * False when there is no such picture, or the title has a real cover.
 */
export function setCoverFrame(
  db: DB,
  key: string,
  pick: { part: string; frame: number } | null,
): boolean {
  let value: string | null = null;
  if (pick) {
    const file = (
      db.prepare(`SELECT ${FILE_COLS} FROM files WHERE title_key = ?`).all(key) as FileRow[]
    ).find((f) => shortHash(f.rel) === pick.part);
    if (!file || !parseFrames(file).frames.some((f) => f.i === pick.frame)) return false;
    value = `${file.frames_dir}/${pick.frame}`;
  }
  return (
    db
      .prepare('UPDATE titles SET cover_frame = ? WHERE key = ? AND cover_dir IS NULL')
      .run(value, key).changes > 0
  );
}

/** The user's own answer to "is this VR?" (null: decide automatically again). */
export function setVrChoice(db: DB, key: string, choice: 'vr' | 'nonvr' | null): void {
  if (choice) {
    db.prepare(
      'INSERT OR REPLACE INTO vr_choices (title_key, choice, updated_at) VALUES (?, ?, ?)',
    ).run(key, choice, Date.now());
  } else {
    db.prepare('DELETE FROM vr_choices WHERE title_key = ?').run(key);
  }
}

/** Absolute path of one part (by PartDetail.id), or null. */
export function partFile(db: DB, key: string, part: string): string | null {
  const rows = db.prepare('SELECT path, rel FROM files WHERE title_key = ?').all(key) as {
    path: string;
    rel: string;
  }[];
  return rows.find((r) => shortHash(r.rel) === part)?.path ?? null;
}

/** Absolute paths of a title's parts, in play order. */
export function partPaths(db: DB, key: string): string[] {
  return (
    db.prepare('SELECT path FROM files WHERE title_key = ? ORDER BY part, rel').all(key) as {
      path: string;
    }[]
  ).map((r) => r.path);
}

/** Where gallery image `n` comes from and where it is cached, or null. */
export function galleryImage(db: DB, key: string, n: number): { url: string; rel: string } | null {
  const r = db
    .prepare(
      `SELECT m.gallery, t.cover_dir FROM metadata m JOIN titles t ON t.key = m.title_key
       WHERE t.key = ?`,
    )
    .get(key) as { gallery: string; cover_dir: string | null } | undefined;
  const url = r && (JSON.parse(r.gallery) as { full: string }[])[n]?.full;
  if (!r || !url) return null;
  // Named after its address: after an ID fix, picture 1 is another picture.
  return { url, rel: `${r.cover_dir ?? coverDirFor(key)}/gallery-${shortHash(url)}.jpg` };
}

export interface LibraryCounts {
  titles: number;
  scraped: number;
  pending: number;
  failed: number;
  notFound: number;
  parts: number;
  framesDone: number;
  framesFailed: number;
  size: number;
}

export function libraryCounts(db: DB): LibraryCounts {
  const t = db
    .prepare(
      `SELECT count(*) titles,
         total(scrape_status IN ('scraped','cover-only')) scraped,
         total(scrape_status = 'pending') pending,
         total(scrape_status = 'failed') failed, total(scrape_status = 'not-found') notFound,
         total(total_size) size
       FROM titles WHERE missing = 0 AND kind = 'jav'`,
    )
    .get() as Omit<LibraryCounts, 'parts' | 'framesDone' | 'framesFailed'>;
  const f = db
    .prepare(
      `SELECT count(*) parts, total(frames_status = 'done') framesDone,
         total(frames_status = 'failed') framesFailed
       FROM files f JOIN titles t ON t.key = f.title_key
       WHERE t.missing = 0 AND t.kind = 'jav'`,
    )
    .get() as Pick<LibraryCounts, 'parts' | 'framesDone' | 'framesFailed'>;
  return { ...t, ...f };
}

/** Changes whenever the UI's title list would (also when another process updated the DB). */
export function libraryRevision(db: DB, folders: readonly LibraryFolder[]): string {
  const r = db
    .prepare(
      `SELECT (SELECT max(id) FROM scan_runs) a, (SELECT max(scraped_at) FROM titles) b,
         (SELECT count(*) FROM titles WHERE missing = 0) c,
         (SELECT count(added_ms) || '-' || count(duration_s) || '-' || total(frames_status = 'done') || '-' ||
                 total(frames_status = 'failed') FROM files) d,
         (SELECT count(*) || '-' || total(updated_at) FROM identities) e,
         (SELECT group_concat(key || cover_frame) FROM titles WHERE cover_frame IS NOT NULL) f,
         (SELECT group_concat(title_key || choice) FROM vr_choices) g,
         (SELECT count(english) || '-' || total(english) FROM files) h,
         (SELECT group_concat(id || state) FROM subtitle_queue) i`,
    )
    .get() as Record<string, number | string | null>;
  return `${r.a ?? 0}.${r.b ?? 0}.${r.c}.${r.d}.${r.e}.${shortHash(JSON.stringify([r.f, r.g, r.h, r.i, folders]))}`;
}
