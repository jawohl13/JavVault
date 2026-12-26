import Database from 'better-sqlite3';
import type { AppStorage } from '../fs/app-storage.js';
import type { ProbeInfo } from '../media/ffprobe.js';
import type { ScanResult, Title } from '../scan/scanner.js';
import { settleIdentities } from './identity-repo.js';

export type DB = Database.Database;

const MIGRATIONS: string[] = [
  `
  CREATE TABLE titles (
    key            TEXT PRIMARY KEY,
    kind           TEXT NOT NULL CHECK (kind IN ('jav','other')),
    dvd_id         TEXT,
    label          TEXT,
    number         INTEGER,
    id_source      TEXT,
    conflict       TEXT,
    display_name   TEXT NOT NULL,
    shelf          TEXT NOT NULL,
    folders        TEXT NOT NULL,          -- JSON array of root-relative dirs
    part_count     INTEGER NOT NULL,
    total_size     INTEGER NOT NULL,
    subtitle_count INTEGER NOT NULL,
    first_seen     INTEGER NOT NULL,       -- first scan that saw it; "date added" is files.added_ms
    last_seen      INTEGER NOT NULL,
    missing        INTEGER NOT NULL DEFAULT 0,
    scrape_status  TEXT NOT NULL DEFAULT 'pending'
  );
  CREATE INDEX titles_shelf ON titles(shelf);
  CREATE INDEX titles_label ON titles(label);

  CREATE TABLE files (
    path        TEXT PRIMARY KEY,          -- absolute, read-only source
    rel         TEXT NOT NULL,
    title_key   TEXT NOT NULL REFERENCES titles(key) ON DELETE CASCADE,
    part        INTEGER NOT NULL,
    size        INTEGER NOT NULL,
    mtime_ms    INTEGER NOT NULL,
    -- ffprobe cache (valid while size+mtime match)
    probe_size  INTEGER,
    probe_mtime INTEGER,
    duration_s  REAL,
    width       INTEGER,
    height      INTEGER,
    vcodec      TEXT,
    fps         REAL,
    bitrate     INTEGER,
    acodec      TEXT,
    probe_json  TEXT
  );
  CREATE INDEX files_title ON files(title_key);

  CREATE TABLE subtitles (
    path      TEXT PRIMARY KEY,
    rel       TEXT NOT NULL,
    title_key TEXT NOT NULL REFERENCES titles(key) ON DELETE CASCADE,
    lang      TEXT NOT NULL
  );
  CREATE INDEX subtitles_title ON subtitles(title_key);

  CREATE TABLE scan_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    stats       TEXT NOT NULL
  );
  `,
  // v2 — scraped metadata, actresses, genres, preview frames
  `
  ALTER TABLE titles ADD COLUMN content_id TEXT;
  ALTER TABLE titles ADD COLUMN scrape_error TEXT;
  ALTER TABLE titles ADD COLUMN scrape_attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE titles ADD COLUMN scraped_at INTEGER;
  ALTER TABLE titles ADD COLUMN cover_dir TEXT;
  ALTER TABLE titles ADD COLUMN cover_w INTEGER;
  ALTER TABLE titles ADD COLUMN cover_h INTEGER;
  ALTER TABLE titles ADD COLUMN cover_color TEXT;

  CREATE TABLE metadata (
    title_key        TEXT PRIMARY KEY REFERENCES titles(key) ON DELETE CASCADE,
    source           TEXT NOT NULL,
    content_id       TEXT NOT NULL,
    dvd_id           TEXT,
    title_en         TEXT,
    title_en_machine INTEGER NOT NULL DEFAULT 0,
    title_ja         TEXT,
    description      TEXT,
    release_date     TEXT,
    runtime_mins     INTEGER,
    maker_id INTEGER, maker_en TEXT, maker_ja TEXT,
    label_id INTEGER, label_en TEXT, label_ja TEXT,
    series_id INTEGER, series_en TEXT, series_ja TEXT,
    directors        TEXT NOT NULL DEFAULT '[]',
    gallery          TEXT NOT NULL DEFAULT '[]',
    jacket_full_url  TEXT,
    jacket_thumb_url TEXT,
    sample_url       TEXT,
    raw              TEXT,
    updated_at       INTEGER NOT NULL
  );
  CREATE INDEX metadata_release ON metadata(release_date);
  CREATE INDEX metadata_maker ON metadata(maker_en);

  CREATE TABLE actresses (
    id          INTEGER PRIMARY KEY,
    name_romaji TEXT,
    name_kanji  TEXT,
    name_kana   TEXT,
    image_url   TEXT,
    image_path  TEXT
  );
  CREATE TABLE title_actresses (
    title_key  TEXT NOT NULL REFERENCES titles(key) ON DELETE CASCADE,
    actress_id INTEGER NOT NULL REFERENCES actresses(id),
    ord        INTEGER NOT NULL,
    PRIMARY KEY (title_key, actress_id)
  );
  CREATE INDEX title_actresses_actress ON title_actresses(actress_id);

  CREATE TABLE genres (id INTEGER PRIMARY KEY, name_en TEXT, name_ja TEXT);
  CREATE TABLE title_genres (
    title_key TEXT NOT NULL REFERENCES titles(key) ON DELETE CASCADE,
    genre_id  INTEGER NOT NULL REFERENCES genres(id),
    PRIMARY KEY (title_key, genre_id)
  );
  CREATE INDEX title_genres_genre ON title_genres(genre_id);

  ALTER TABLE files ADD COLUMN frames_status TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE files ADD COLUMN frames_dir TEXT;
  ALTER TABLE files ADD COLUMN frames_json TEXT;
  ALTER TABLE files ADD COLUMN frames_error TEXT;
  ALTER TABLE files ADD COLUMN frames_size INTEGER;
  ALTER TABLE files ADD COLUMN frames_mtime INTEGER;
  `,
  // v3 — IDs fixed by the user (see identity-repo.ts), chosen cover pictures
  `
  CREATE TABLE identities (
    path       TEXT PRIMARY KEY,           -- not a foreign key: outlives a drive that is away
    size       INTEGER NOT NULL,
    mtime_ms   INTEGER NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('jav','other')),
    key        TEXT NOT NULL,
    dvd_id     TEXT,
    label      TEXT,
    number     INTEGER,
    updated_at INTEGER NOT NULL
  );
  ALTER TABLE titles ADD COLUMN cover_frame TEXT;  -- "<frames_dir>/<frame number>"
  `,
  // v4 — the user's choices about a title, kept when the title itself leaves the library
  `
  CREATE TABLE vr_choices (
    title_key  TEXT PRIMARY KEY,
    choice     TEXT NOT NULL CHECK (choice IN ('vr','nonvr')),
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE kept_duplicates (
    id      TEXT PRIMARY KEY,              -- see extras-repo.ts: changes when another copy appears
    kept_at INTEGER NOT NULL
  );
  `,
  // v5 — when each video was put on the drive
  `
  ALTER TABLE files ADD COLUMN added_ms INTEGER;
  `,
  // v6 — English subtitles: which videos have them, and the queue that makes them (subtitle-repo.ts)
  `
  ALTER TABLE files ADD COLUMN english INTEGER;  -- null: not looked at yet
  CREATE TABLE subtitle_texts (                  -- so a scan only reads what is new
    path     TEXT PRIMARY KEY,
    size     INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    english  INTEGER NOT NULL
  );
  CREATE TABLE subtitle_queue (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    path     TEXT NOT NULL UNIQUE,               -- not a foreign key: outlives a drive that is away
    position INTEGER NOT NULL,                   -- the lowest goes first
    state    TEXT NOT NULL CHECK (state IN ('waiting','done','look','skipped')),
    reason   TEXT,
    took_s   REAL
  );
  `,
  // v7 — videos that have English subtitles can be chosen too: those get replaced
  `
  ALTER TABLE subtitle_queue ADD COLUMN again INTEGER NOT NULL DEFAULT 0;
  `,
  // v8 — videos ffprobe can't read, phones that signed out, and a better look at what is English
  `
  ALTER TABLE files ADD COLUMN probe_failed TEXT;  -- "size:mtime:times"
  CREATE TABLE ended_sessions (id TEXT PRIMARY KEY);
  UPDATE subtitle_texts SET mtime_ms = -1 WHERE english = 1;  -- read again with the next scan
  `,
  // v9 — how long subtitles took on this PC, for the estimates; it outlives the queue
  `
  CREATE TABLE subtitle_times (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    setup   TEXT NOT NULL,                 -- the command and translator they were made with
    video_s REAL NOT NULL,
    took_s  REAL NOT NULL
  );
  CREATE INDEX subtitle_times_setup ON subtitle_times(setup, id);
  `,
];

/** Some other program's file, which happens to have the name of the library. */
export class ForeignDbError extends Error {
  constructor(file: string) {
    super(`${file} isn’t from JavVault.`);
    this.name = 'ForeignDbError';
  }
}

/** Made by a later version, which may keep things this one doesn't know about. */
export class NewerDbError extends Error {
  constructor(file: string) {
    super(`${file} is from a newer version of JavVault. Update JavVault to open it.`);
    this.name = 'NewerDbError';
  }
}

/** Empty (just made), or a library: its tables and columns, and a version number. */
function isOurs(db: DB): boolean {
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all();
    if (!tables.length) return true;
    const has = (table: string, columns: string[]) => {
      const there = db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table);
      return columns.every((c) => there.includes(c));
    };
    return (
      (db.pragma('user_version', { simple: true }) as number) > 0 &&
      has('titles', ['key', 'kind', 'dvd_id', 'missing']) &&
      has('files', ['path', 'rel', 'title_key'])
    );
  } catch (err) {
    if ((err as { code?: string }).code === 'SQLITE_NOTADB') return false;
    db.close();
    throw err;
  }
}

export function openDb(storage: AppStorage, file = 'library.db'): DB {
  const db = new Database(storage.sqliteFile(file), { timeout: 30_000 });
  // Before anything in it is changed.
  if (!isOurs(db)) {
    db.close();
    throw new ForeignDbError(storage.path(file));
  }
  if ((db.pragma('user_version', { simple: true }) as number) > MIGRATIONS.length) {
    db.close();
    throw new NewerDbError(storage.path(file));
  }
  try {
    db.pragma('journal_mode = WAL');
    // Keep SQLite's temp files in memory instead of the OS temp dir.
    db.pragma('temp_store = MEMORY');
    db.pragma('foreign_keys = ON');
    const version = db.pragma('user_version', { simple: true }) as number;
    for (let v = version; v < MIGRATIONS.length; v++) {
      db.transaction(() => {
        db.exec(MIGRATIONS[v] as string);
        db.pragma(`user_version = ${v + 1}`);
      })();
    }
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

export class ScanRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScanRefusedError';
  }
}

export interface SaveScanResult {
  /** Files found at a new path (same size + mtime) whose probe/frames data was carried over. */
  movedFiles: number;
  /** Titles whose key changed because their files moved (Other clips are keyed by path). */
  renamedTitles: { from: string; to: string }[];
}

interface KnownFile {
  path: string;
  rel: string;
  title_key: string;
  size: number;
  mtime_ms: number;
}

const baseName = (rel: string) => (rel.split('/').pop() ?? rel).toLowerCase();

/** Inserts or updates titles with their files and subtitles. Call inside a transaction. */
export function writeTitles(db: DB, titles: Title[], now: number): void {
  const upsertTitle = db.prepare(`
    INSERT INTO titles (key, kind, dvd_id, label, number, id_source, conflict, display_name, shelf,
                        folders, part_count, total_size, subtitle_count, first_seen, last_seen, missing)
    VALUES (@key, @kind, @dvdId, @label, @number, @idSource, @conflict, @displayName, @shelf,
            @folders, @partCount, @totalSize, @subtitleCount, @now, @now, 0)
    ON CONFLICT(key) DO UPDATE SET
      kind=excluded.kind, dvd_id=excluded.dvd_id, label=excluded.label, number=excluded.number,
      id_source=excluded.id_source, conflict=excluded.conflict, display_name=excluded.display_name,
      shelf=excluded.shelf, folders=excluded.folders, part_count=excluded.part_count,
      total_size=excluded.total_size, subtitle_count=excluded.subtitle_count,
      last_seen=excluded.last_seen, missing=0`);
  const upsertFile = db.prepare(`
    INSERT INTO files (path, rel, title_key, part, size, mtime_ms, added_ms)
    VALUES (@path, @rel, @titleKey, @part, @size, @mtimeMs, @addedMs)
    ON CONFLICT(path) DO UPDATE SET rel=excluded.rel, title_key=excluded.title_key,
      part=excluded.part, size=excluded.size, mtime_ms=excluded.mtime_ms,
      -- a file that moved to another drive keeps its first date
      added_ms=coalesce(min(added_ms, excluded.added_ms), added_ms, excluded.added_ms)`);
  const insertSub = db.prepare(
    'INSERT OR REPLACE INTO subtitles (path, rel, title_key, lang) VALUES (?, ?, ?, ?)',
  );
  for (const t of titles) {
    upsertTitle.run(titleRow(t, now));
    for (const p of t.parts) {
      upsertFile.run({
        path: p.path,
        rel: p.rel,
        titleKey: t.key,
        part: p.part,
        size: p.size,
        mtimeMs: p.mtimeMs,
        addedMs: p.addedMs ?? null,
      });
    }
    for (const s of t.subtitles) insertSub.run(s.path, s.rel, t.key, s.lang);
  }
}

/**
 * Persists a scan.
 *
 * Moves are recognised: a file that disappeared from one path and appeared at another with the
 * same size and modification time (what Explorer keeps on a move) is the same file, so its
 * probe data and preview frames follow it — and if its title's key changed (Other clips are keyed
 * by path) the title's scraped data, covers and "date added" are carried over too.
 *
 * Deleting rows for files that weren't seen would also drop their data, so a scan that looks
 * incomplete never deletes anything:
 *  - 0 titles while the DB has titles (drive unplugged / root unreadable) → refused outright;
 *  - any read error → upserts only: no deletes, no "missing" marks and no move detection (an
 *    unread original would look like it had moved to its copy).
 * Titles that weren't found are only MARKED missing and keep their files' data: pruneLibrary
 * decides whether they really go, so a drive that is briefly half-available costs nothing.
 */
export function saveScan(
  db: DB,
  result: ScanResult,
  stats: Record<string, unknown>,
): SaveScanResult {
  const known = (
    db.prepare('SELECT count(*) n FROM titles WHERE missing = 0').get() as { n: number }
  ).n;
  if (result.titles.length === 0 && known > 0) {
    throw new ScanRefusedError(
      `Scan found no titles but the library has ${known}; is the drive connected? Nothing saved.`,
    );
  }
  const complete = result.errors.length === 0;
  const now = Date.now();
  const moveFile = db.prepare('UPDATE files SET path = ?, rel = ? WHERE path = ?');
  const moveIdentity = db.prepare('UPDATE OR REPLACE identities SET path = ? WHERE path = ?');
  const moveQueued = db.prepare('UPDATE OR REPLACE subtitle_queue SET path = ? WHERE path = ?');

  const out: SaveScanResult = { movedFiles: 0, renamedTitles: [] };
  db.transaction(() => {
    const knownFiles = db
      .prepare('SELECT path, rel, title_key, size, mtime_ms FROM files')
      .all() as KnownFile[];
    const knownTitles = new Set(
      (db.prepare('SELECT key FROM titles').all() as { key: string }[]).map((r) => r.key),
    );
    const scanned = result.titles.flatMap((t) => t.parts.map((p) => ({ t, p })));
    const scannedPaths = new Set(scanned.map((x) => x.p.path));
    const knownPaths = new Set(knownFiles.map((f) => f.path));

    // 1. Pair vanished files with new ones by size + mtime (+ file name when ambiguous).
    const pool = new Map<string, KnownFile[]>();
    for (const f of complete ? knownFiles : []) {
      if (scannedPaths.has(f.path)) continue;
      const sig = `${f.size}:${f.mtime_ms}`;
      pool.set(sig, [...(pool.get(sig) ?? []), f]);
    }
    const titleMoves = new Map<string, Map<string, number>>(); // old key → new key → parts
    for (const { t, p } of scanned) {
      if (knownPaths.has(p.path)) continue;
      const candidates = pool.get(`${p.size}:${p.mtimeMs}`);
      if (!candidates?.length) continue;
      const byName = candidates.filter((c) => baseName(c.rel) === baseName(p.rel));
      const match =
        byName.length === 1 ? byName[0] : candidates.length === 1 ? candidates[0] : undefined;
      if (!match) continue; // ambiguous: treat as a new file
      candidates.splice(candidates.indexOf(match), 1);
      moveFile.run(p.path, p.rel, match.path);
      moveIdentity.run(p.path, match.path);
      moveQueued.run(p.path, match.path);
      out.movedFiles++;
      if (match.title_key !== t.key) {
        const m = titleMoves.get(match.title_key) ?? new Map<string, number>();
        m.set(t.key, (m.get(t.key) ?? 0) + 1);
        titleMoves.set(match.title_key, m);
      }
    }

    // 2. Upsert titles, files, subtitles.
    const seenTitles = new Set<string>();
    const seenFiles = new Set<string>();
    if (complete) db.exec('DELETE FROM subtitles');
    for (const t of result.titles) {
      seenTitles.add(t.key);
      for (const p of t.parts) seenFiles.add(p.path);
    }
    writeTitles(db, result.titles, now);
    // Fixes follow their files: moved, or replaced in place by a better version (that one only
    // after a complete scan: an unread folder could hide the file the fix belongs to).
    settleIdentities(
      db,
      scanned.map((x) => x.p),
      { movesOnly: !complete },
    );

    // 3. Carry title-level data over to renamed titles (old key gone, new key brand new).
    for (const [from, targets] of titleMoves) {
      if (seenTitles.has(from)) continue; // old title still exists: only some parts moved
      const to = [...targets].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!to || knownTitles.has(to)) continue; // never overwrite an existing title's data
      migrateTitle(db, from, to);
      out.renamedTitles.push({ from, to });
    }

    if (complete) {
      const delFile = db.prepare('DELETE FROM files WHERE path = ?');
      const saved = db.prepare('SELECT path, title_key FROM files').all() as KnownFile[];
      for (const f of saved) {
        if (!seenFiles.has(f.path) && seenTitles.has(f.title_key)) delFile.run(f.path);
      }
      const markMissing = db.prepare('UPDATE titles SET missing = 1 WHERE key = ?');
      for (const { key } of db.prepare('SELECT key FROM titles').all() as { key: string }[]) {
        if (!seenTitles.has(key)) markMissing.run(key);
      }
    }
    db.prepare('INSERT INTO scan_runs (started_at, duration_ms, stats) VALUES (?, ?, ?)').run(
      now - result.durationMs,
      result.durationMs,
      JSON.stringify({
        ...stats,
        movedFiles: out.movedFiles,
        renamedTitles: out.renamedTitles.length,
      }),
    );
  })();
  return out;
}

/**
 * Moves "date added" and, for path-keyed Other clips, all title data from `from` to the freshly
 * created `to`. When a JAV ID is involved the key change means the ID itself was corrected
 * (AVR-205 → SAVR-205), so the old scrape result belongs to the wrong movie: the new title stays
 * pending and is scraped afresh. (Per-file probe data and previews have already followed the file.)
 */
function migrateTitle(db: DB, from: string, to: string): void {
  if (!from.startsWith('other:') || !to.startsWith('other:')) {
    db.prepare(
      'UPDATE titles SET first_seen = (SELECT first_seen FROM titles WHERE key = ?) WHERE key = ?',
    ).run(from, to);
    db.prepare('DELETE FROM titles WHERE key = ?').run(from);
    return;
  }
  db.prepare(
    `UPDATE titles SET
       (scrape_status, scrape_error, scrape_attempts, scraped_at, content_id,
        cover_dir, cover_w, cover_h, cover_color, cover_frame, first_seen) =
       (SELECT scrape_status, scrape_error, scrape_attempts, scraped_at, content_id,
               cover_dir, cover_w, cover_h, cover_color, cover_frame, first_seen FROM titles WHERE key = @from)
     WHERE key = @to`,
  ).run({ from, to });
  for (const table of ['metadata', 'title_actresses', 'title_genres']) {
    db.prepare(`UPDATE OR IGNORE ${table} SET title_key = ? WHERE title_key = ?`).run(to, from);
  }
  db.prepare('DELETE FROM titles WHERE key = ?').run(from);
}

function titleRow(t: Title, now: number) {
  return {
    key: t.key,
    kind: t.kind,
    dvdId: t.dvdId,
    label: t.label,
    number: t.number,
    idSource: t.idSource,
    conflict: t.conflict,
    displayName: t.displayName,
    shelf: t.shelf,
    folders: JSON.stringify(t.folders),
    partCount: t.parts.length,
    totalSize: t.totalSize,
    subtitleCount: t.subtitles.length,
    now,
  };
}

interface ToProbe {
  path: string;
  size: number;
  mtime_ms: number;
  probe_failed: string | null;
}

const MAX_PROBES = 3;
/** How often reading this very file failed. */
const timesFailed = (f: ToProbe): number => {
  const [size, mtime, times] = (f.probe_failed ?? '').split(':').map(Number);
  return size === f.size && mtime === f.mtime_ms ? (times ?? 0) : 0;
};

/** Files whose probe cache is missing or stale. `all`: also those that failed too often. */
export function filesNeedingProbe(db: DB, all = false): ToProbe[] {
  const rows = db
    .prepare(
      `SELECT f.path, f.size, f.mtime_ms, f.probe_failed FROM files f JOIN titles t ON t.key = f.title_key
       WHERE t.missing = 0 AND (f.probe_size IS NOT f.size OR f.probe_mtime IS NOT f.mtime_ms)
       ORDER BY f.rel`,
    )
    .all() as ToProbe[];
  return all ? rows : rows.filter((f) => timesFailed(f) < MAX_PROBES);
}

/** After a few updates a broken video isn't tried again, until it changes. */
export function probeFailed(db: DB, f: ToProbe): void {
  db.prepare('UPDATE files SET probe_failed = ? WHERE path = ?').run(
    `${f.size}:${f.mtime_ms}:${timesFailed(f) + 1}`,
    f.path,
  );
}

export function saveProbe(
  db: DB,
  file: { path: string; size: number; mtime_ms: number },
  p: ProbeInfo,
): void {
  db.prepare(
    `UPDATE files SET probe_size=@size, probe_mtime=@mtime, duration_s=@duration, width=@width,
       height=@height, vcodec=@vcodec, fps=@fps, bitrate=@bitrate, acodec=@acodec, probe_json=@json
     WHERE path=@path`,
  ).run({
    path: file.path,
    size: file.size,
    mtime: file.mtime_ms,
    duration: p.durationS,
    width: p.width,
    height: p.height,
    vcodec: p.vcodec,
    fps: p.fps,
    bitrate: p.bitrate,
    acodec: p.acodec,
    json: JSON.stringify(p.raw),
  });
}
