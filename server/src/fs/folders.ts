/**
 * Checks a folder before it becomes a library folder, and lists folders so the user can pick one.
 * Only reads: nothing here can change anything on any drive.
 */
import { statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { extractId } from '../scan/id-matcher.js';
import { sameDevice } from './app-storage.js';
import { type AppConfig, cleanRel, type LibraryFolder } from './config.js';
import {
  isInside,
  isNetwork,
  isOwnShare,
  nearestExisting,
  overlaps,
  realpathDeep,
  volumeRoot,
} from './paths.js';
import { ReadonlySource } from './readonly-source.js';
import { InvalidSettingError } from './settings.js';

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const isWin = process.platform === 'win32';
const EXAMPLE = isWin ? 'D:\\Videos' : '/media/videos';

const checkShare = (p: string) => {
  if (isOwnShare(p)) {
    throw new InvalidSettingError(
      'That is a folder on this PC. Type it with its drive letter, like D:\\Videos.',
    );
  }
};

/** What was typed or pasted (Explorer's "Copy as path" adds quotes), if it looks like a folder. */
function typedPath(input: unknown): string {
  const text = (typeof input === 'string' ? input : '')
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim();
  if (!text) throw new InvalidSettingError(`Type a folder, like ${EXAMPLE}.`);
  if (isNetwork(text)) {
    checkShare(text);
    if (!/^[\\/]{2}[^\\/]+[\\/]+[^\\/]/.test(text)) {
      throw new InvalidSettingError('Type the shared folder as well, like \\\\NAS\\Videos.');
    }
  } else if (isWin && !/^[a-z]:([\\/]|$)/i.test(text)) {
    throw new InvalidSettingError(`Type the full path, starting with the drive, like ${EXAMPLE}.`);
  } else if (!isWin && !text.startsWith('/')) {
    throw new InvalidSettingError(`Type the full path, starting with /, like ${EXAMPLE}.`);
  }
  return text;
}

function realPath(text: string): string {
  let real: string;
  try {
    real = realpathDeep(/^[a-z]:$/i.test(text) ? `${text}\\` : text);
  } catch {
    throw new InvalidSettingError('That is a link to a folder that doesn’t exist.');
  }
  return real;
}

/** A real path on a drive of this PC: where the app's own data can be. */
export function localPath(input: unknown): string {
  const text = typedPath(input);
  // The second look is for a drive letter that stands for a network folder.
  if (isNetwork(text) || isNetwork(realPath(text))) {
    throw new InvalidSettingError(
      'Network folders can’t hold JavVault’s data. Pick one on this PC.',
    );
  }
  return realPath(text);
}

/** A real path to read titles from: on this PC or on the network. */
async function titlePath(input: unknown): Promise<string> {
  const text = typedPath(input);
  // Waiting for a NAS that is turned off takes half a minute. Once this has done that without
  // holding up the app, Windows answers the rest at once.
  await stat(text).catch(() => undefined);
  const real = realPath(text);
  checkShare(real);
  return real;
}

/** The same drive, also when one of them goes by another name. */
export const sameDrive = (a: string, b: string): boolean =>
  volumeRoot(a) === volumeRoot(b) || sameDevice(nearestExisting(a), nearestExisting(b)) === true;

export interface FolderCheck {
  path: string;
  /** Videos found, up to a limit. */
  videos: number;
  /** How many of those have an ID in their name or their folder's name. */
  withId: number;
  /** There are more than were counted. */
  more: boolean;
  /** On the drive of the app's own data: allowed, but the user has to agree. */
  sameDrive: boolean;
  /** The program, and so its settings file, is on that drive. Needs the same agreement. */
  appOnDrive: boolean;
}

/** Throws InvalidSettingError with the reason when the folder can't be added. */
export async function checkFolder(
  input: unknown,
  /** Without `dataDir` (not chosen yet) nothing is compared with it. */
  cfg: Pick<AppConfig, 'folders' | 'videoExtensions'> & { dataDir?: string },
  appDir: string,
  limits = { videos: 5000, ms: 5000 },
): Promise<FolderCheck> {
  const dir = await titlePath(input);
  if (!isDir(dir)) {
    throw new InvalidSettingError(
      isNetwork(dir)
        ? 'JavVault can’t reach this folder. Is it turned on, and does it open in File Explorer?'
        : 'This folder doesn’t exist.',
    );
  }
  await readdir(dir).catch(() => {
    throw new InvalidSettingError('JavVault can’t read this folder.');
  });
  checkOverlap(dir, cfg.folders);
  if (cfg.dataDir && overlaps(cfg.dataDir, dir)) {
    throw new InvalidSettingError(
      isInside(dir, cfg.dataDir)
        ? 'This folder is inside JavVault’s own data.'
        : 'JavVault’s own data is inside this folder. Move the data first.',
    );
  }
  if (overlaps(appDir, dir)) {
    throw new InvalidSettingError(
      'JavVault itself is installed in this folder. Pick a folder without it.',
    );
  }
  const until = Date.now() + limits.ms;
  let videos = 0;
  let withId = 0;
  let more = false;
  for await (const e of new ReadonlySource([dir]).walk()) {
    if (Date.now() > until || videos >= limits.videos) {
      more = true;
      break;
    }
    const ext = path.extname(e.dirent.name).toLowerCase();
    if (!e.dirent.isFile() || !cfg.videoExtensions.includes(ext)) continue;
    videos++;
    const parent = path.dirname(e.path);
    if (extractId(e.dirent.name) || (parent !== dir && extractId(path.basename(parent)))) withId++;
  }
  return {
    path: dir,
    videos,
    withId,
    more,
    sameDrive: !!cfg.dataDir && sameDrive(dir, cfg.dataDir),
    appOnDrive: sameDrive(dir, appDir),
  };
}

function checkOverlap(dir: string, folders: readonly LibraryFolder[]): void {
  for (const f of folders) {
    if (!overlaps(dir, f.path)) continue;
    if (isInside(f.path, dir) && !isInside(dir, f.path)) {
      throw new InvalidSettingError(
        `${f.path} is inside this folder. Remove it from the list first.`,
      );
    }
    throw new InvalidSettingError(
      isInside(dir, f.path) && !isInside(f.path, dir)
        ? `This folder is inside ${f.path}, which is already in the list.`
        : 'This folder is already in the list.',
    );
  }
}

/** A folder to leave out, relative to its library folder. */
export function checkSkip(folder: Pick<LibraryFolder, 'path' | 'skip'>, input: unknown): string {
  const text = String(input ?? '').trim();
  const abs = path.isAbsolute(text) ? path.resolve(text) : path.resolve(folder.path, text);
  const rel = path.relative(folder.path, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new InvalidSettingError(`Pick a folder inside ${folder.path}.`);
  }
  // Folders that are gone meanwhile may stay in the list.
  if (!folder.skip.includes(cleanRel(rel)) && !isDir(abs)) {
    throw new InvalidSettingError(`There is no folder ${rel} in ${folder.path}.`);
  }
  return cleanRel(rel);
}

/** The folders to leave out of a library folder that isn't in the list yet. */
export function checkSkips(dir: string, input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new InvalidSettingError('Which folders?');
  return [...new Set(input.map((s) => checkSkip({ path: dir, skip: [] }, s)))];
}

/** How a folder to leave out is written, asked before its library folder is added. */
export async function newSkip(folder: unknown, input: unknown): Promise<{ skip: string }> {
  return { skip: checkSkip({ path: await titlePath(folder), skip: [] }, input) };
}

export interface FolderList {
  /** Null: the list of drives. */
  path: string | null;
  /** One level up; null: the drives. */
  parent: string | null;
  folders: { name: string; path: string }[];
}

const HIDDEN = /^(\$|\.|System Volume Information$)/i;
/** At the top of a Linux system: not folders on a disk. */
const VIRTUAL = /^\/(proc|sys|dev|run)$/;

/** Drives, or the folders inside one. Without drive letters, the top is `/`. */
export async function listFolders(
  input: unknown,
  /** For a folder that doesn't exist (yet): list the closest one that does. */
  nearest = false,
): Promise<FolderList> {
  const top = input === null || input === undefined || input === '';
  if (top && isWin) {
    const drives = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`);
    const found = await Promise.all(
      drives.map((d) =>
        // An empty card reader or a sleeping network drive must not hold up the list.
        Promise.race([
          stat(d).then(
            () => true,
            () => false,
          ),
          new Promise<boolean>((r) => setTimeout(() => r(false), 2000).unref()),
        ]),
      ),
    );
    return {
      path: null,
      parent: null,
      folders: drives.filter((_, i) => found[i]).map((d) => ({ name: d.slice(0, 2), path: d })),
    };
  }
  const asked = await titlePath(top ? '/' : input);
  const dir = nearest ? nearestExisting(asked) : asked;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
    throw new InvalidSettingError('JavVault can’t open this folder.');
  });
  const up = path.dirname(dir);
  return {
    path: dir,
    parent: up === dir ? null : up,
    folders: entries
      .filter((e) => e.isDirectory() && !HIDDEN.test(e.name))
      .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
      .filter((f) => !VIRTUAL.test(f.path))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })),
  };
}
