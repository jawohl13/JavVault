/**
 * Moves the app's own data folder: copy everything, read every copy back and compare it with the
 * original, and only when the app runs on the copy, delete the originals. Deleting goes file by
 * file through the list of what was copied and checked, never "this folder and all in it", so a
 * file that was not checked can't be lost.
 */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  readdirSync,
  rmdirSync,
  statfsSync,
} from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { UnsafeWriteError } from './app-storage.js';
import type { AppConfig } from './config.js';
import { localPath, sameDrive } from './folders.js';
import {
  comparable,
  isAway,
  isInside,
  nearestExisting,
  overlaps,
  realpathDeep,
  within,
} from './paths.js';
import { InvalidSettingError } from './settings.js';

export interface DataFile {
  /** Relative to the data folder. */
  rel: string;
  size: number;
  mtimeMs: number;
}

export interface MoveCheck {
  path: string;
  files: number;
  bytes: number;
  free: number;
}

export type MoveStep = 'copy' | 'check' | 'delete';
/** Bytes for copying and checking, files for deleting. */
export type MoveProgress = (step: MoveStep, done: number, total: number) => void;

/** Every file in the data folder. Lock files belong to a running program and stay behind. */
function listData(dir: string): DataFile[] {
  const out: DataFile[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else if (!e.isFile()) {
        throw new InvalidSettingError(`The data folder holds a link (${r}), so it can’t be moved.`);
      } else if (rel !== '' || !e.name.endsWith('.lock')) {
        const s = lstatSync(path.join(dir, r));
        out.push({ rel: r, size: s.size, mtimeMs: s.mtimeMs });
      }
    }
  };
  walk('');
  return out;
}

const total = (files: DataFile[]) => files.reduce((s, f) => s + f.size, 0);
const room = (n: number) =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.ceil(n / 1024 ** 2)} MB`;

const freeOn = (p: string) => {
  const s = statfsSync(p);
  return s.bavail * s.bsize;
};

type Protected = Pick<AppConfig, 'folders'>['folders'];

/**
 * Why nothing may be written to `dest`, or null. A library folder that can't be reached can't be
 * ruled out: its drive may have come back under another letter, so that is a "no" as well.
 */
function whyNot(dest: string, folders: Protected): string | null {
  for (const f of folders) {
    if (!existsSync(f.path) || (!f.sameDrive && isAway(f.path))) {
      return `Your library folder ${f.path} isn’t available right now, so JavVault can’t make sure the data stays off its drive. Connect it first.`;
    }
    if (overlaps(dest, f.path)) return `That overlaps your library folder ${f.path}.`;
    if (!f.sameDrive && sameDrive(realpathDeep(dest), f.path)) {
      return `Your library folder ${f.path} is on that drive, and JavVault never writes there. Pick another drive.`;
    }
  }
  return null;
}

/** For right before writing or deleting: the answer may have changed since it was checked. */
function guard(dir: string, folders: Protected): void {
  const why = whyNot(dir, folders);
  if (why) throw new UnsafeWriteError(why);
}

function notADrive(dest: string): void {
  if (path.dirname(dest) === dest) {
    throw new InvalidSettingError('Pick a folder, not a whole drive. A new folder is fine.');
  }
}

/** What is in the folder now ([] if it doesn't exist). Throws when it can't hold the data. */
function checkPlace(dest: string, folders: Protected, appDir: string): string[] {
  const why = whyNot(dest, folders);
  if (why) throw new InvalidSettingError(why);
  if (within(dest, appDir) && comparable(dest) !== comparable(path.join(appDir, 'data'))) {
    throw new InvalidSettingError(
      'That is inside JavVault’s program folder, where files can be replaced. Pick another folder.',
    );
  }
  try {
    return readdirSync(dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new InvalidSettingError('JavVault can’t use this folder.');
  }
}

function freeAt(dest: string, freeBytes: typeof freeOn): number {
  try {
    return freeBytes(nearestExisting(dest));
  } catch {
    throw new InvalidSettingError('That drive isn’t available.');
  }
}

export interface FirstDataCheck {
  path: string;
  /** It holds the data of an earlier JavVault, which will be used again. */
  existing: boolean;
  free: number;
}

/** First start: can the data be kept there? Changes nothing. */
export function checkFirstData(
  input: unknown,
  folders: Protected,
  appDir: string,
  freeBytes = freeOn,
): FirstDataCheck {
  const dest = localPath(input);
  notADrive(dest);
  const entries = checkPlace(dest, folders, appDir);
  const existing = entries.includes('library.db');
  if (entries.length && !existing) {
    throw new InvalidSettingError('That folder isn’t empty. Pick a new one.');
  }
  return { path: dest, existing, free: freeAt(dest, freeBytes) };
}

/** Can the data go there? Changes nothing. Throws InvalidSettingError with the reason if not. */
export function checkDestination(
  input: unknown,
  cfg: Pick<AppConfig, 'folders' | 'dataDir'>,
  /** Where the program is. Updating or building it empties some of its folders. */
  appDir: string,
  freeBytes = freeOn,
): MoveCheck {
  const dest = localPath(input);
  if (process.env.JAVVR_DATA_DIR) {
    throw new InvalidSettingError('The data folder is set by JAVVR_DATA_DIR. Change it there.');
  }
  notADrive(dest);
  if (overlaps(dest, cfg.dataDir)) {
    throw new InvalidSettingError(
      isInside(dest, cfg.dataDir) && isInside(cfg.dataDir, dest)
        ? 'The data is already there.'
        : 'The new folder can’t be inside the current one, or the other way round.',
    );
  }
  if (checkPlace(dest, cfg.folders, appDir).length) {
    throw new InvalidSettingError('That folder isn’t empty. Pick a new one.');
  }
  const free = freeAt(dest, freeBytes);
  const files = listData(cfg.dataDir);
  const bytes = total(files);
  if (free < bytes * 1.1) {
    throw new InvalidSettingError(
      `Not enough room: it needs ${room(bytes * 1.1)}, and ${room(free)} is free.`,
    );
  }
  return { path: dest, files: files.length, bytes, free };
}

async function hashOf(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file, { flags: 'r' })) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** Runs `run` for every item, a few at a time. After a failure nothing new starts. */
async function eachOf<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed: { err: unknown } | null = null;
  // Waits for every worker, so nothing is still being written when this returns or throws.
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let i = next++; i < items.length && !failed; i = next++) {
        try {
          await run(items[i] as T);
        } catch (err) {
          failed ??= { err };
        }
      }
    }),
  );
  if (failed) throw (failed as { err: unknown }).err;
}

/**
 * Copies the data folder and checks every copy. Nobody may be writing to it meanwhile. When
 * anything is wrong the copies made here are removed again and the original is untouched.
 */
export async function copyData(
  from: string,
  to: string,
  folders: Protected,
  onProgress: MoveProgress = () => undefined,
): Promise<DataFile[]> {
  const files = listData(from);
  const bytes = total(files);
  const hashes = new Map<string, string>();
  const made: DataFile[] = [];
  try {
    guard(to, folders);
    await mkdir(to, { recursive: true });
    guard(to, folders);
    if (overlaps(to, from)) throw new UnsafeWriteError('The folders overlap.');
    // Where it really is, fixed from here on: a link put in its place later is noticed.
    const home = realpathDeep(to);
    for (const d of new Set(files.map((f) => path.dirname(path.join(to, f.rel))))) {
      await mkdir(d, { recursive: true });
    }
    let done = 0;
    await eachOf(files, async (f) => {
      const target = path.join(to, f.rel);
      if (comparable(realpathDeep(target)) !== comparable(path.join(home, f.rel))) {
        throw new UnsafeWriteError(`${target} leads somewhere else now.`);
      }
      // 'wx': never over a file that is already there.
      const out = await open(target, 'wx');
      made.push(f);
      try {
        const h = createHash('sha256');
        for await (const chunk of createReadStream(path.join(from, f.rel), { flags: 'r' })) {
          h.update(chunk as Buffer);
          await out.writeFile(chunk as Buffer);
        }
        // On the disk itself, not just in memory: the originals are deleted afterwards.
        await out.sync();
        hashes.set(f.rel, h.digest('hex'));
      } finally {
        await out.close();
      }
      done += f.size;
      onProgress('copy', done, bytes);
    });

    // Read the copies back, and make sure the originals didn't change meanwhile.
    done = 0;
    const wrong: string[] = [];
    await eachOf(files, async (f) => {
      const copy = path.join(to, f.rel);
      const original = await lstat(path.join(from, f.rel));
      const same = original.size === f.size && original.mtimeMs === f.mtimeMs;
      if (!same || (await hashOf(copy)) !== hashes.get(f.rel)) wrong.push(f.rel);
      done += f.size;
      onProgress('check', done, bytes);
    });
    const known = new Set(files.map((f) => f.rel));
    wrong.push(...listData(from).flatMap((f) => (known.has(f.rel) ? [] : [f.rel])));
    if (wrong.length) {
      const n = wrong.length === 1 ? '1 file' : `${wrong.length} files`;
      throw new Error(`${n} didn’t match after copying (${wrong.slice(0, 3).join(', ')}).`);
    }
    return files;
  } catch (err) {
    await removeFiles(to, made, folders).catch(() => undefined);
    throw err;
  }
}

/** Takes the copies away again, when they turn out not to be used. */
export async function removeCopy(to: string, files: DataFile[], folders: Protected): Promise<void> {
  await removeFiles(to, files, folders);
}

/** Deletes exactly these files, then the folders that are empty. Returns what is still there. */
async function removeFiles(
  dir: string,
  files: DataFile[],
  folders: Protected,
  onProgress: MoveProgress = () => undefined,
): Promise<string[]> {
  // The old folder may share a drive with a library folder that is away; inside one, never.
  for (const f of folders) {
    if (overlaps(dir, f.path)) throw new UnsafeWriteError(`Refusing to delete in ${dir}`);
  }
  const home = realpathDeep(dir);
  let done = 0;
  await eachOf(files, async (f) => {
    const abs = path.join(dir, f.rel);
    // A file in use stays, and is reported below.
    if (isInside(realpathDeep(abs), home)) await unlink(abs).catch(() => undefined);
    onProgress('delete', ++done, files.length);
  });
  const left: string[] = [];
  const tidy = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) tidy(path.join(d, e.name));
      else left.push(path.relative(dir, path.join(d, e.name)));
    }
    try {
      rmdirSync(d); // only ever removes an empty folder
    } catch {
      // Something is still in it.
    }
  };
  try {
    tidy(dir);
  } catch {
    // Already gone, or not readable: nothing more to do.
  }
  return left;
}

/**
 * Deletes the old data folder after a move: only files that were copied and checked, haven't
 * changed since, and are still there in the new folder. Returns what was left behind.
 */
export async function deleteOldData(
  from: string,
  to: string,
  files: DataFile[],
  folders: Protected,
  onProgress: MoveProgress = () => undefined,
): Promise<string[]> {
  for (const other of [to, ...folders.map((f) => f.path)]) {
    if (overlaps(from, other)) throw new UnsafeWriteError(`Refusing to delete ${from}`);
  }
  const gone: DataFile[] = [];
  await eachOf(files, async (f) => {
    const [old, copy] = await Promise.all([
      lstat(path.join(from, f.rel)).catch(() => null),
      lstat(path.join(to, f.rel)).catch(() => null),
    ]);
    const unchanged = old?.isFile() && old.size === f.size && old.mtimeMs === f.mtimeMs;
    if (unchanged && copy?.isFile()) gone.push(f);
  });
  return removeFiles(from, gone, folders, onProgress);
}
