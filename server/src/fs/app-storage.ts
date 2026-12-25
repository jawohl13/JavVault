/**
 * The ONLY module allowed to write to disk (apart from two narrow ones: config-file.ts for the
 * config file, subtitle-writer.ts for .srt files).
 *
 * Every write target is resolved through symlinks/junctions and must lie inside
 * the app's data directory. Paths inside any library root are refused, and the
 * data directory itself may not live on the same volume as a library root, so a
 * bug elsewhere can never produce a write on the movie drive.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { uptime } from 'node:os';
import path from 'node:path';
import {
  isAway,
  isInside,
  isLink,
  isOwnShare,
  nearestExisting,
  onVolumeOf,
  overlaps,
  realpathDeep,
} from './paths.js';

export class UnsafeWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeWriteError';
  }
}

export class LockedError extends Error {
  constructor(readonly pid: number) {
    super(`Another JavVault job is already running (pid ${pid}). Wait for it to finish.`);
    this.name = 'LockedError';
  }
}

/** The only things that may ever be deleted: one cache entry, or one video's working files. */
const REMOVABLE = /^((covers|frames|actresses)\/[^/\\]+|subtitles\/[^/\\]+\/(work|translate))$/;
/** Images the app may serve: `covers/<key>/x.webp`, `frames/<hash>/x.webp`, `actresses/1.jpg`. */
const CACHE_IMAGE = /^(covers|frames|actresses)\/([^/\\]+\/)?[^/\\]+\.(webp|jpg)$/;

/** A protected folder. `sameDrive`: the user agreed to keep app data on that drive as well. */
export type ProtectedRoot = string | { path: string; sameDrive?: boolean };

export class AppStorage {
  readonly dataDir: string;
  private closed = false;
  private readonly writing = new Set<Promise<unknown>>();
  private readonly forbidden: readonly { root: string; separateVolume: boolean }[];

  /**
   * @param dataDir      where all app state lives (created if missing)
   * @param libraryRoots read-only roots; writes into them, or onto their volume, are refused
   * @param opts.requireSeparateVolume default true. Only tests (which have one drive) turn it off;
   *        the path-inside checks still apply. A root the user allowed on the data drive is
   *        exempt from the volume rule in the same way.
   */
  constructor(
    dataDir: string,
    libraryRoots: readonly ProtectedRoot[],
    opts: { requireSeparateVolume?: boolean } = {},
  ) {
    const forbidden = libraryRoots.map((r) => ({
      root: realpathDeep(typeof r === 'string' ? r : r.path),
      separateVolume:
        (opts.requireSeparateVolume ?? true) && !(typeof r !== 'string' && r.sameDrive === true),
    }));
    const resolved = realpathDeep(dataDir);
    // UNC paths (\\localhost\E$\…, \\?\E:\…) can alias a library drive under a different
    // string, defeating the volume comparison. App data must live on a plain local path.
    if (resolved.startsWith('\\\\') || resolved.startsWith('//')) {
      throw new UnsafeWriteError(`dataDir must be a local drive path, not UNC: "${resolved}"`);
    }
    for (const { root, separateVolume } of forbidden) {
      if (separateVolume && onVolumeOf(resolved, root)) {
        throw new UnsafeWriteError(
          `dataDir "${resolved}" is on the same volume as library root "${root}". ` +
            'Choose a dataDir on a different drive.',
        );
      }
      if (overlaps(resolved, root)) {
        throw new UnsafeWriteError(`dataDir "${resolved}" overlaps library root "${root}".`);
      }
      // Compare the physical volumes too, which catches aliasing the path strings miss (mounted
      // folders, subst drives, admin shares). Before mkdir: a refusal must not leave a folder.
      if (separateVolume && !isAway(root)) {
        const same = sameDevice(nearestExisting(resolved), root);
        // A share of this PC can be this very drive, and offline there is no way to tell. A NAS
        // that is turned off is another device, whatever is on it.
        if (same || (same === null && isOwnShare(root))) {
          throw new UnsafeWriteError(
            same
              ? `dataDir "${resolved}" is on the same physical volume as library root "${root}".`
              : `Can't check that dataDir is on another drive: library root "${root}" is unreachable.`,
          );
        }
      }
    }
    mkdirSync(resolved, { recursive: true });
    // Re-resolve after creation in case dataDir itself was a junction.
    this.dataDir = realpathDeep(resolved);
    this.forbidden = forbidden;
    for (const { root, separateVolume } of forbidden) {
      if (separateVolume && onVolumeOf(this.dataDir, root)) {
        throw new UnsafeWriteError(`dataDir resolves onto the library volume: ${this.dataDir}`);
      }
    }
  }

  /**
   * Validates a SQLite database path: the DB and its -wal/-shm/-journal side files are written by
   * SQLite itself, which follows links, so none of them may be a symlink/junction.
   */
  sqliteFile(target: string): string {
    const abs = this.writable(target);
    for (const f of [abs, `${abs}-wal`, `${abs}-shm`, `${abs}-journal`]) {
      this.writable(f);
      if (isLink(f)) throw new UnsafeWriteError(`Refusing SQLite file that is a link: ${f}`);
    }
    return abs;
  }

  /** Absolute path inside the data dir (not yet validated against junctions; use writable()). */
  path(...segments: string[]): string {
    return path.join(this.dataDir, ...segments);
  }

  /** Validates a write target. Throws UnsafeWriteError unless it is safely inside dataDir. */
  writable(target: string): string {
    if (this.closed) throw new UnsafeWriteError('The data folder is being moved.');
    const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(this.dataDir, target);
    const real = realpathDeep(abs);
    for (const { root, separateVolume } of this.forbidden) {
      if (isInside(real, root) || (separateVolume && onVolumeOf(real, root))) {
        throw new UnsafeWriteError(`Refusing to write on a library volume: ${target}`);
      }
    }
    if (!isInside(real, this.dataDir) || !isInside(abs, this.dataDir)) {
      throw new UnsafeWriteError(`Refusing to write outside the data dir: ${target}`);
    }
    return abs;
  }

  /** Names of the entries in a data-dir folder ([] if it doesn't exist). */
  list(folder: string): string[] {
    try {
      return readdirSync(this.writable(folder));
    } catch {
      return [];
    }
  }

  /** Free space for the app's own data, in bytes. */
  free(): number {
    const s = statfsSync(this.dataDir);
    return s.bavail * s.bsize;
  }

  /** A text file in the data dir, or null when there is none. */
  async readText(rel: string): Promise<string | null> {
    try {
      return await readFile(this.writable(rel), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Bytes of a cached image, or null when it doesn't exist or isn't a servable cache path. */
  async readCacheImage(rel: string): Promise<Buffer | null> {
    if (!CACHE_IMAGE.test(rel) || rel.split('/').some((p) => p === '..' || p === '.')) return null;
    try {
      return await readFile(this.writable(rel));
    } catch {
      return null;
    }
  }

  /**
   * Deletes ONE app cache entry: `covers/<key>`, `frames/<hash>`, `actresses/<file>` or the
   * working files in `subtitles/<id>/work` and `/translate`. Nothing else is deletable, links are refused (never followed), and the target must pass writable().
   */
  async removeCacheEntry(rel: string): Promise<void> {
    const norm = rel.replace(/\\/g, '/');
    if (!REMOVABLE.test(norm) || norm.split('/').some((p) => p === '..' || p === '.')) {
      throw new UnsafeWriteError(
        `Refusing to delete "${rel}": only covers/, frames/, actresses/ entries and working files of subtitles/<id>`,
      );
    }
    const abs = this.writable(norm);
    if (isLink(abs)) throw new UnsafeWriteError(`Refusing to delete a link: ${abs}`);
    await rm(abs, { recursive: true, force: true });
  }

  /**
   * Exclusive lock so scan/scrape/frames/sync never run at the same time. Stale locks (dead pid)
   * are taken over. Returns a release function (also released automatically on exit).
   */
  acquireLock(name = 'jobs'): () => void {
    const abs = this.writable(`${name}.lock`);
    const release = () => {
      process.removeListener('exit', release);
      try {
        if (readFileSync(abs, 'utf8') === String(process.pid)) unlinkSync(abs);
      } catch {
        // already gone
      }
    };
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        writeFileSync(abs, String(process.pid), { flag: 'wx' });
        process.once('exit', release);
        return release;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        try {
          const pid = lockOwner(abs);
          if (pid) throw new LockedError(pid);
          // Someone is making it at this very moment, and hasn't written the pid yet.
          const { size, mtimeMs } = statSync(abs);
          if (size === 0 && Math.abs(Date.now() - mtimeMs) < 5000) throw new LockedError(0);
          clearLock(abs); // from a crashed run
        } catch (gone) {
          // Released, or cleared away by someone else, since the first look: try again.
          if ((gone as NodeJS.ErrnoException).code !== 'ENOENT') throw gone;
        }
      }
    }
    throw new LockedError(0);
  }

  /** Pid of another live process holding the lock (e.g. a sync started from a terminal). */
  lockedByOther(name = 'jobs'): number | null {
    try {
      return lockOwner(this.writable(`${name}.lock`));
    } catch {
      return null;
    }
  }

  async mkdir(target: string): Promise<string> {
    const abs = this.writable(target);
    await mkdir(abs, { recursive: true });
    return abs;
  }

  /** Atomic write: temp file + rename, both inside dataDir. */
  async writeFile(
    target: string,
    data: string | Uint8Array,
    /** `flush`: on the disk itself before the old one goes, so a power cut can't take both. */
    opts: { flush?: boolean } = {},
  ): Promise<string> {
    const work = this.write(target, data, opts.flush ?? false);
    this.writing.add(work);
    try {
      return await work;
    } finally {
      this.writing.delete(work);
    }
  }

  /** Nothing is written from here on; resolves when what was being written is done. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.writing]);
  }

  private async write(target: string, data: string | Uint8Array, flush: boolean): Promise<string> {
    const abs = this.writable(target);
    await mkdir(this.writable(path.dirname(abs)), { recursive: true });
    const tmp = this.writable(`${abs}.${process.pid}.${Date.now()}.tmp`);
    try {
      await writeFile(tmp, data, { flush });
      await rename(tmp, abs);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    return abs;
  }
}

/**
 * Same physical volume? Uses the device id where the platform provides one; Node on Windows
 * often reports dev = 0 for every path, so fall back to a volume fingerprint (fs type, block
 * size, total blocks) that a UNC alias or mounted folder of the same volume shares.
 * Null when either path can't be reached.
 */
export function sameDevice(a: string, b: string): boolean | null {
  try {
    const [da, db] = [statSync(a).dev, statSync(b).dev];
    if (da !== 0 && db !== 0) return da === db;
    const [fa, fb] = [statfsSync(a), statfsSync(b)];
    return fa.type === fb.type && fa.bsize === fb.bsize && fa.blocks === fb.blocks;
  } catch {
    return null;
  }
}

/**
 * Takes a stale lock away. Another process can be doing the same, and have made its own since the
 * look at it: so it is moved aside first, and put back when it isn't the stale one.
 */
function clearLock(file: string): void {
  const aside = `${file}.${process.pid}.${Date.now()}`;
  renameSync(file, aside);
  const pid = lockOwner(aside);
  if (pid) writeFileSync(file, String(pid), { flag: 'wx' });
  unlinkSync(aside);
  if (pid) throw new LockedError(pid);
}

/** Pid of the other live process that owns a lock file, or null (also when the lock is stale). */
function lockOwner(file: string): number | null {
  // Written before the PC last started: its pid may belong to any other program by now.
  if (statSync(file).mtimeMs < Date.now() - uptime() * 1000) return null;
  const pid = Number(readFileSync(file, 'utf8'));
  return pid > 0 && pid !== process.pid && isAlive(pid) ? pid : null;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}
