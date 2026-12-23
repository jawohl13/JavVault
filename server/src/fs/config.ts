import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparable, realpathDeep } from './paths.js';
import { type HeadsetSettings, readSettings, type SubtitleSettings } from './settings.js';

export interface PlayerConfig {
  /** Player executable; null = whatever Windows opens video files with. */
  path: string | null;
  /** Argument template. {file} = the video or playlist. */
  args: string[];
  /** Used instead of `args` when starting at a timestamp: {ms} or {s}. */
  startArgs: string[];
}

export type FolderType = 'auto' | 'vr' | 'nonvr';

/** A library folder. Only ever read, apart from .srt files where `addSubtitles` is on. */
export interface LibraryFolder {
  path: string;
  /**
   * Put in front of its shelves so two folders can't be mixed up ("" for the first folder, whose
   * shelves were stored without a name). Never changes once the folder is added.
   */
  name: string;
  /** What its titles are; 'auto' = decided per title. In a 'nonvr' folder VR titles are ignored. */
  type: FolderType;
  /** Folders inside it (relative) whose videos aren't listed. */
  skip: string[];
  /** Videos without an ID are ignored, as if they weren't there. */
  onlyIds?: boolean;
  /** The user allows an English .srt next to its videos (subtitle-writer.ts), and nothing else. */
  addSubtitles?: boolean;
  /** The user agreed that app data may be on the same drive as this folder. */
  sameDrive: boolean;
}

export interface AppConfig {
  /** Library folders, opened read-only. */
  folders: LibraryFolder[];
  /** Absolute data dir (DB, covers, frames). */
  dataDir: string;
  videoExtensions: string[];
  subtitleExtensions: string[];
  player?: PlayerConfig;
  /** Port of the local web app (always bound to 127.0.0.1). */
  port?: number;
  /** Where FlareSolverr listens (default: this PC, port 8191). */
  flaresolverrUrl?: string;
  /** Preview pictures per video part (default 12). */
  framesPerPart?: number;
  /** Port of the headset server on the home network (default 8738). Off unless turned on. */
  headsetPort?: number;
  /** Set in the app's Settings page. */
  headset?: HeadsetSettings;
  subtitles?: SubtitleSettings;
  /** Library folder → where it is on the user's computer (settings.ts). */
  pcFolders?: Record<string, string>;
}

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
/** JAVVR_CONFIG_DIR: in Docker the program's own folder is replaced with every update. */
export const CONFIG_FILE = path.join(
  process.env.JAVVR_CONFIG_DIR ? path.resolve(process.env.JAVVR_CONFIG_DIR) : REPO_ROOT,
  'jav-vr.config.json',
);

/** A port number, or the default when it isn't one (0 = any free port). */
const port = (v: unknown, fallback: number) => {
  const n = v === '' ? fallback : Number(v ?? fallback);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : fallback;
};

/** "a\b\" → "a/b" */
export const cleanRel = (s: string): string =>
  s
    .split(/[\\/]/)
    .filter((x) => x && x !== '.')
    .join('/');

/** The folders that are not listed, spelled like the paths stored with each video. */
export const skippedFolders = (cfg: Pick<AppConfig, 'folders'>): string[] =>
  cfg.folders.flatMap((f) => f.skip.map((s) => (f.name ? `${f.name}/${s}` : s)));

/** The library folder a video is in. */
export function folderOf(
  folders: readonly LibraryFolder[],
  file: string,
): LibraryFolder | undefined {
  const at = comparable(file);
  return folders.find((f) => {
    const root = comparable(f.path);
    return at.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  });
}

/** May English subtitles be saved in this folder? */
export const takesSubtitles = (folder: LibraryFolder | undefined): boolean =>
  folder?.addSubtitles === true;

/** Is this video in a folder where only videos with an ID count? */
export const needsId = (folders: readonly LibraryFolder[], file: string): boolean =>
  folderOf(folders, file)?.onlyIds === true;

/** A name for a new folder that no other folder or top-level shelf has. */
export function folderName(dir: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  const base = path.basename(dir) || dir.replace(/[^a-z0-9]/gi, '') || 'folder';
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
  return name;
}

export interface RawConfig {
  libraryRoots?: (string | (Partial<LibraryFolder> & { path: string }))[];
  /** From before folders had their own `skip` list: applies to folders written as plain text. */
  otherShelves?: string[];
  dataDir?: string;
  [key: string]: unknown;
}

export const VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.wmv', '.avi', '.mov', '.m4v', '.webm'];
export const SUBTITLE_EXTENSIONS = ['.srt', '.ass', '.vtt'];
const PORT = 8737;

export const FOLDER_TYPES: FolderType[] = ['auto', 'vr', 'nonvr'];

export function readFolders(raw: RawConfig, base: string, extra: string[] = []): LibraryFolder[] {
  const out: LibraryFolder[] = [];
  for (const r of [...(raw.libraryRoots ?? []), ...extra]) {
    if (!r) continue;
    const o: Partial<LibraryFolder> & { path: string } = typeof r === 'string' ? { path: r } : r;
    const abs = realpathDeep(path.resolve(base, o.path));
    if (out.some((f) => comparable(f.path) === comparable(abs))) continue;
    const names = out.map((f) => f.name);
    const skip = typeof r === 'string' ? (raw.otherShelves ?? []) : (o.skip ?? []);
    out.push({
      path: abs,
      name: o.name ?? (out.length ? folderName(abs, names) : ''),
      type: o.type && FOLDER_TYPES.includes(o.type) ? o.type : 'auto',
      skip: skip.map(cleanRel).filter(Boolean),
      ...(o.onlyIds === true ? { onlyIds: true } : {}),
      ...(o.addSubtitles === true ? { addSubtitles: true } : {}),
      sameDrive: o.sameDrive === true,
    });
  }
  return out;
}

/** The config file as it is written, or null when there is none. */
function readRaw(file: string): (RawConfig & Partial<AppConfig>) | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  return JSON.parse(text) as RawConfig & Partial<AppConfig>;
}

/** Where a library folder is set: in the config file, in JAVVR_LIBRARY_ROOTS, or in both. */
export function folderSources(
  folder: LibraryFolder,
  file = CONFIG_FILE,
): { file: boolean; environment: boolean } {
  const base = path.dirname(file);
  const has = (list: LibraryFolder[]) =>
    list.some((f) => comparable(f.path) === comparable(folder.path));
  return {
    file: has(readFolders(readRaw(file) ?? {}, base)),
    environment: has(readFolders({}, base, process.env.JAVVR_LIBRARY_ROOTS?.split(';'))),
  };
}

const dataDirOf = (raw: RawConfig, base: string) =>
  path.resolve(base, process.env.JAVVR_DATA_DIR ?? raw.dataDir ?? './data');

/** What is known before the user has chosen any folder. */
export interface FirstStart extends Pick<AppConfig, 'folders' | 'dataDir' | 'videoExtensions'> {
  /** Set by JAVVR_DATA_DIR, so it can't be chosen in the app. */
  dataDirFixed: boolean;
  port: number;
}

/** Null once a library folder has been chosen. `folders` then holds those of the environment. */
export function firstStart(file = CONFIG_FILE): FirstStart | null {
  const found = readRaw(file);
  const raw = found ?? {};
  const base = path.dirname(file);
  const folders = readFolders(raw, base, process.env.JAVVR_LIBRARY_ROOTS?.split(';'));
  if (found && folders.length) return null;
  return {
    folders,
    dataDir: dataDirOf(raw, base),
    dataDirFixed: !!process.env.JAVVR_DATA_DIR,
    videoExtensions: (raw.videoExtensions ?? VIDEO_EXTENSIONS).map((e) => e.toLowerCase()),
    port: port(process.env.JAVVR_PORT ?? raw.port, PORT),
  };
}

export function loadConfig(file = CONFIG_FILE): AppConfig {
  const raw = readRaw(file);
  const base = path.dirname(file);
  // The env var can ADD folders (e.g. tests, a second drive) but never removes the configured
  // ones, so the protected set can't shrink by accident.
  const folders = raw && readFolders(raw, base, process.env.JAVVR_LIBRARY_ROOTS?.split(';'));
  if (!raw || !folders?.length) {
    throw new Error(
      'No library folder yet (libraryRoots in jav-vr.config.json). Open the app with “Open library” to choose one.',
    );
  }
  const player = {
    path: raw.player?.path ?? null,
    args: raw.player?.args ?? ['{file}'],
    startArgs: raw.player?.startArgs ?? raw.player?.args ?? ['{file}'],
  };
  const dataDir = dataDirOf(raw, base);
  return {
    player,
    port: port(process.env.JAVVR_PORT ?? raw.port, PORT),
    folders,
    dataDir,
    videoExtensions: (raw.videoExtensions ?? VIDEO_EXTENSIONS).map((e) => e.toLowerCase()),
    subtitleExtensions: (raw.subtitleExtensions ?? SUBTITLE_EXTENSIONS).map((e) => e.toLowerCase()),
    ...(raw.flaresolverrUrl ? { flaresolverrUrl: raw.flaresolverrUrl } : {}),
    ...(raw.framesPerPart ? { framesPerPart: raw.framesPerPart } : {}),
    headsetPort: port(process.env.JAVVR_HEADSET_PORT ?? raw.headsetPort, 8738),
    // Changed in the app's own Settings page.
    ...readSettings(dataDir),
  };
}
