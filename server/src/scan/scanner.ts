import path from 'node:path';
import type { ReadonlySource } from '../fs/readonly-source.js';
import type { FolderMemory, RememberedFile, RememberedFolder } from './folder-memory.js';
import { extractId, type IdMatch, identify } from './id-matcher.js';

export interface ScannedFile {
  /** Absolute path (read-only source). */
  path: string;
  /** Root-relative, forward slashes. */
  rel: string;
  /** Root-relative directory. */
  dir: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs: number;
  /** When it was put on the drive (absent when read back from the database). */
  addedMs?: number;
}

export interface Part extends ScannedFile {
  part: number;
}

export type SubtitleLang = 'ja' | 'en' | 'unknown';

export interface SubtitleFile {
  rel: string;
  path: string;
  lang: SubtitleLang;
}

export interface Title {
  /** Stable key: grouping key for JAV ("SAVR-271"), "other:<rel path>" for others. */
  key: string;
  kind: 'jav' | 'other';
  dvdId: string | null;
  label: string | null;
  number: number | null;
  idSource: 'file' | 'folder' | 'manual' | null;
  /** Set when folder name and file name disagree on the ID (goes to the review queue). */
  conflict: string | null;
  /** Display name for "other" titles (cleaned filename). */
  displayName: string;
  /** Shelf = the user's folder taxonomy (root-relative dir), e.g. "sett/GAL/Alice". */
  shelf: string;
  /** Root-relative folders holding the parts; >1 means duplicate copies. */
  folders: string[];
  parts: Part[];
  subtitles: SubtitleFile[];
  totalSize: number;
}

/** What a file is according to the user, instead of its name. */
export interface Identity {
  kind: 'jav' | 'other';
  key: string;
  dvdId: string | null;
  label: string | null;
  number: number | null;
}

export interface ScanOptions {
  videoExtensions: string[];
  subtitleExtensions: string[];
  /** Root-relative folders whose videos are always "other". */
  otherShelves: string[];
  /** Is a video without an ID ignored? By path. A user's own choice for a video still counts. */
  needsId?: (path: string) => boolean;
  /** Is this video ignored, whatever its ID is? By path, and the ID the user gave it. */
  leaveOut?: (path: string, fixed?: Identity) => boolean;
  /** Ignore videos smaller than this (samples, broken downloads). Default 5 MB. */
  minVideoBytes?: number;
  /**
   * IDs fixed by the user, per path. Asked for when the walk is done, so a fix made during a long
   * scan counts.
   */
  identities?: (videos: ScannedFile[]) => Map<string, Identity>;
  /** What folders held last time. Without it every folder is read. */
  memory?: FolderMemory;
  /** Is this video in the library already? Its size and date are then always checked. */
  inLibrary?: (path: string) => boolean;
  /** Called for every file (once per folder that didn't change), with the folder it is in. */
  onProgress?: (filesSeen: number, dir: string) => void;
  /** Ends the walk early. The result is then incomplete and must not be saved. */
  shouldStop?: () => boolean;
}

export interface ScanResult {
  titles: Title[];
  errors: { dir: string; message: string }[];
  filesSeen: number;
  skippedSmall: ScannedFile[];
  durationMs: number;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function guessSubtitleLang(name: string): SubtitleLang {
  const n = name.toLowerCase();
  if (/(english|translated|\.en\.|[._-]en\.srt$|\.eng\.)/.test(n)) return 'en';
  if (/(\.ja\.|\.jp\.|\.jpn\.|japanese)/.test(n)) return 'ja';
  return 'unknown';
}

/** The creation date on this drive; some drives don't have one, then the last change. */
export const addedAt = (st: { birthtimeMs: number; mtimeMs: number }): number =>
  Math.round(st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs);

export function isUnder(rel: string, shelf: string): boolean {
  const a = rel.toLowerCase();
  const b = shelf.toLowerCase();
  return a === b || a.startsWith(`${b}/`);
}

function parentDir(rel: string): string {
  const d = path.posix.dirname(rel);
  return d === '.' ? '' : d;
}

interface Folder {
  root: string;
  dir: string;
  /** Listed from memory in its parent folder, not read there. */
  remembered?: boolean;
}

const isGone = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';

/** Does `work` for every item, also the ones it adds, several at a time (a NAS is slow to answer). */
function workThrough<T>(
  items: T[],
  work: (item: T, add: (item: T) => void) => Promise<void>,
  atOnce = 16,
): Promise<void> {
  const todo = [...items].reverse();
  let busy = 0;
  return new Promise((resolve, reject) => {
    const next = () => {
      while (busy < atOnce && todo.length) {
        busy++;
        work(todo.pop() as T, (item) => todo.push(item)).then(() => {
          busy--;
          next();
        }, reject);
      }
      if (!busy) resolve();
    };
    next();
  });
}

export async function scanLibrary(src: ReadonlySource, opts: ScanOptions): Promise<ScanResult> {
  const started = Date.now();
  const minBytes = opts.minVideoBytes ?? 5 * 1024 * 1024;
  const videoExt = new Set(opts.videoExtensions);
  const subExt = new Set(opts.subtitleExtensions);
  const errors: ScanResult['errors'] = [];
  const videos: ScannedFile[] = [];
  const subs: ScannedFile[] = [];
  const skippedSmall: ScannedFile[] = [];
  let filesSeen = 0;

  /** Can its size or date make a difference? Only then is a video in an unchanged folder asked for them. */
  const matters = (file: string, dir: string, name: string) =>
    !opts.needsId?.(file) ||
    opts.inLibrary?.(file) ||
    extractId(name) !== null ||
    extractId(path.basename(dir)) !== null;

  const readFolder = async (folder: Folder, add: (f: Folder) => void): Promise<void> => {
    const { root, dir } = folder;
    const memory = opts.memory?.covers(root) ? opts.memory : undefined;
    const relDir = dir === root ? '' : src.relListed(root, dir);
    let mtimeMs = 0;
    let known: RememberedFolder | null = null;
    let listed: Awaited<ReturnType<ReadonlySource['listFolder']>> | null = null;
    try {
      if (memory) {
        mtimeMs = (await src.statListed(dir)).mtimeMs;
        known = memory.recall(dir, mtimeMs);
      }
      if (!known) listed = await src.listFolder(root, dir);
    } catch (err) {
      // A tool put the old date back on the parent folder. Is this one really gone? Then that is no
      // read error, and the parent is read again with the next update.
      if (memory && folder.remembered && isGone(err)) {
        const parent = path.dirname(dir);
        const now = await src.listFolder(root, parent).catch(() => null);
        if (now && !now.dirs.includes(path.basename(dir))) {
          memory.forget(parent);
          return;
        }
      }
      errors.push({ dir, message: String(err) });
      return;
    }
    const videosHere: ScannedFile[] = [];
    const smallHere: ScannedFile[] = [];
    const subsHere: ScannedFile[] = [];

    const files: RememberedFile[] = known?.files ?? listed?.files.map((name) => ({ name })) ?? [];
    const found: RememberedFile[] = [];
    let failed = false;
    for (const { name, stat: before } of files) {
      if (opts.shouldStop?.()) return;
      const file = path.join(dir, name);
      const rel = src.relListed(root, file);
      if (!known) {
        filesSeen++;
        opts.onProgress?.(filesSeen, relDir);
      }
      const ext = path.extname(name).toLowerCase();
      const f = { path: file, rel, dir: parentDir(rel), name, ext };
      if (!videoExt.has(ext)) {
        if (!subExt.has(ext)) continue;
        // Only its name counts.
        subsHere.push({ ...f, size: 0, mtimeMs: 0 });
        found.push({ name });
        continue;
      }
      let st = before;
      if (!st || matters(file, dir, name)) {
        try {
          const now = await src.statListed(file);
          st = { size: now.size, mtimeMs: Math.round(now.mtimeMs), addedMs: addedAt(now) };
        } catch (err) {
          if (known && isGone(err)) {
            // Not what it held last time, whatever its date says: read it after all.
            memory?.forget(dir);
            return readFolder(folder, add);
          }
          errors.push({ dir: rel, message: String(err) });
          failed = true;
          continue;
        }
      }
      found.push({ name, stat: st });
      (st.size < minBytes ? smallHere : videosHere).push({ ...f, ...st });
    }
    videos.push(...videosHere);
    skippedSmall.push(...smallHere);
    subs.push(...subsHere);
    for (const name of known?.dirs ?? listed?.dirs ?? []) {
      add({ root, dir: path.join(dir, name), remembered: known !== null });
    }
    if (known?.count) {
      filesSeen += known.count;
      opts.onProgress?.(filesSeen, relDir);
    }
    if (memory && listed && !failed) {
      memory.remember(dir, {
        mtimeMs,
        count: listed.files.length,
        dirs: listed.dirs,
        files: found,
      });
    }
  };
  await workThrough(
    src.roots.map((root) => ({ root, dir: root })),
    async (f, add) => (opts.shouldStop?.() ? undefined : readFolder(f, add)),
  );
  // Folders are read side by side; the result must not depend on which one was first.
  for (const list of [videos, subs, skippedSmall]) list.sort((a, b) => (a.rel < b.rel ? -1 : 1));

  const identities = opts.identities?.(videos) ?? new Map<string, Identity>();
  // Per video, not per title: a copy in another folder must stay.
  const wanted = videos.filter((v) => !opts.leaveOut?.(v.path, identities.get(v.path)));
  const titles = groupTitles(wanted, subs, {
    otherShelves: opts.otherShelves,
    identities,
  }).filter((t) => t.kind === 'jav' || t.idSource || !t.parts.every((p) => opts.needsId?.(p.path)));
  return { titles, errors, filesSeen, skippedSmall, durationMs: Date.now() - started };
}

/** Turns video files into titles, from their names, their folders and the user's own fixes. */
export function groupTitles(
  videos: ScannedFile[],
  subs: ScannedFile[],
  opts: { otherShelves: string[]; identities: Map<string, Identity> },
): Title[] {
  // --- 1. Identify each video -------------------------------------------------------------
  interface Ided {
    file: ScannedFile;
    match: IdMatch | null;
    source: 'file' | 'folder' | 'manual' | null;
    conflict: string | null;
    /** Fixed key, when the user decided. */
    key?: string;
  }
  const ided: Ided[] = videos.map((file) => {
    const fixed = opts.identities.get(file.path);
    if (fixed) {
      const { key, dvdId, label, number } = fixed;
      const match: IdMatch | null =
        fixed.kind === 'jav' && dvdId && label && number !== null
          ? { dvdId, label, number, key, form: 'hyphen', token: dvdId }
          : null;
      return { file, match, source: 'manual', conflict: null, key };
    }
    if (opts.otherShelves.some((s) => isUnder(file.dir, s))) {
      return { file, match: null, source: null, conflict: null };
    }
    return { file, ...identify(file.name, path.posix.basename(file.dir)) };
  });

  // --- 2. Group into titles ---------------------------------------------------------------
  const videosPerDir = new Map<string, number>();
  for (const v of videos) videosPerDir.set(v.dir, (videosPerDir.get(v.dir) ?? 0) + 1);

  const byKey = new Map<string, Ided[]>();
  for (const i of ided) {
    const key = i.key ?? i.match?.key ?? `other:${i.file.rel}`;
    const list = byKey.get(key);
    if (list) list.push(i);
    else byKey.set(key, [i]);
  }

  const titles: Title[] = [];
  for (const [key, items] of byKey) {
    items.sort(
      (a, b) =>
        collator.compare(a.file.dir, b.file.dir) || collator.compare(a.file.name, b.file.name),
    );
    const first = items[0] as Ided;
    // Prefer the "3DSVR" spelling (or whichever has the longest label) as display ID.
    const best = items
      .map((i) => i.match)
      .filter((m): m is IdMatch => m !== null)
      .sort((a, b) => b.label.length - a.label.length)[0];
    const folders = [...new Set(items.map((i) => i.file.dir))];
    const firstFolder = folders[0] ?? '';
    const shelf = isTitleFolder(firstFolder, videosPerDir, opts.otherShelves)
      ? parentDir(firstFolder)
      : firstFolder;
    const parts: Part[] = items.map((i, idx) => ({ ...i.file, part: idx + 1 }));
    titles.push({
      key,
      kind: best ? 'jav' : 'other',
      dvdId: best?.dvdId ?? null,
      label: best?.label ?? null,
      number: best?.number ?? null,
      idSource: first.source,
      conflict: items.find((i) => i.conflict)?.conflict ?? null,
      displayName: best ? best.dvdId : prettifyName(first.file.name),
      shelf,
      folders,
      parts,
      subtitles: [],
      totalSize: parts.reduce((s, p) => s + p.size, 0),
    });
  }

  // --- 3. Attach subtitles ----------------------------------------------------------------
  const titlesByDir = new Map<string, Title[]>();
  for (const t of titles) {
    for (const d of t.folders) {
      const list = titlesByDir.get(d.toLowerCase());
      if (list) list.push(t);
      else titlesByDir.set(d.toLowerCase(), [t]);
    }
  }
  for (const s of subs) {
    const owner = findSubtitleOwner(s, titlesByDir);
    owner?.subtitles.push({ rel: s.rel, path: s.path, lang: guessSubtitleLang(s.name) });
  }

  return titles.sort((a, b) => collator.compare(a.displayName, b.displayName));
}

/**
 * A subtitle belongs to the title in its own folder; if that folder holds several titles, it
 * is matched by ID or by video file stem. Subtitles in video-less subfolders (e.g. raw_subs/)
 * climb up at most two levels.
 */
function findSubtitleOwner(s: ScannedFile, titlesByDir: Map<string, Title[]>): Title | null {
  let dir = s.dir;
  for (let depth = 0; depth < 3; depth++) {
    const here = titlesByDir.get(dir.toLowerCase());
    if (here?.length === 1) return here[0] ?? null;
    if (here && here.length > 1) {
      const id = extractId(s.name);
      const byId = id ? here.find((t) => t.key === id.key) : undefined;
      if (byId) return byId;
      const lower = s.name.toLowerCase();
      return (
        here.find((t) =>
          t.parts.some((p) => lower.startsWith(p.name.slice(0, -p.ext.length).toLowerCase())),
        ) ?? null
      );
    }
    if (dir === '') return null;
    dir = parentDir(dir);
  }
  return null;
}

/**
 * Is `dir` a per-title folder (so the shelf is its parent) rather than a shelf holding loose
 * files? True when the folder name carries any ID, even a typo'd one ("VKRM-1270" holding
 * VRKM-1270), or when it is a single-video folder below a configured Other shelf (release
 * folders like "SexLikeReal.22.11.09.…").
 */
function isTitleFolder(
  dir: string,
  videosPerDir: Map<string, number>,
  otherShelves: string[],
): boolean {
  if (extractId(path.posix.basename(dir))) return true;
  const isShelfRoot = otherShelves.some((s) => s.toLowerCase() === dir.toLowerCase());
  return !isShelfRoot && otherShelves.some((s) => isUnder(dir, s)) && videosPerDir.get(dir) === 1;
}

export function prettifyName(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
