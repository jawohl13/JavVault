/**
 * Programs JavVault downloads for the user, in %LOCALAPPDATA%\JavVault or on Linux in
 * ~/.local/share/JavVault: they are not data, so they
 * don't move along with the data folder. Every write goes through the same guard as app data, so
 * never into a library folder. Unlike data they may be on the drive of one: this folder is the
 * place of Windows for them, and with videos on C: there would be nowhere to put them.
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { readdir, rename, rm, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AppStorage, LockedError, type ProtectedRoot } from './app-storage.js';

export interface Program {
  /** Name of its folder, with the version. */
  name: string;
  url: string;
  sha256: string;
  bytes: number;
  /** Unpacked. */
  diskBytes: number;
  /** The program inside the download. */
  exe: string;
}

/** Something the user can understand and do something about. */
export class InstallError extends Error {}

export const programsDir = (): string =>
  path.join(
    process.platform === 'win32'
      ? (process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'))
      : process.env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share'),
    'JavVault',
  );

export class ProgramStore {
  private readonly storage: AppStorage;

  constructor(
    dir: string,
    libraryRoots: readonly ProtectedRoot[],
    private readonly unpack: (archive: string, into: string) => Promise<void>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.storage = new AppStorage(dir, libraryRoots, { requireSeparateVolume: false });
  }

  /** Where the program is, or null when it still has to be installed. */
  find(p: Program): string | null {
    const exe = this.storage.path(p.name, ...p.exe.split('/'));
    return existsSync(exe) ? exe : null;
  }

  /**
   * Only one JavVault at a time installs and starts a program: the app and an update from the
   * command line can run together. Null while another one is at it; otherwise call it when done.
   */
  lock(): (() => void) | null {
    try {
      return this.storage.acquireLock('programs');
    } catch (err) {
      if (err instanceof LockedError) return null;
      throw err;
    }
  }

  /**
   * An empty folder for the temporary files of one run, whose name (`run`) nothing else has. Those
   * of earlier runs go; on Windows, what is still in use can't be deleted and doesn't have to be.
   */
  async emptyTemp(run: string): Promise<string> {
    await rm(this.storage.writable('temp'), { recursive: true, force: true }).catch(
      () => undefined,
    );
    return this.storage.mkdir(path.join('temp', run));
  }

  async install(
    p: Program,
    on: (step: 'download' | 'unpack', done: number) => void,
  ): Promise<string> {
    const { storage } = this;
    for (const n of await readdir(storage.dataDir)) {
      if (n.endsWith('.part')) await rm(storage.writable(n), { recursive: true, force: true });
    }
    const disk = await statfs(storage.dataDir);
    if (disk.bavail * disk.bsize < p.bytes + p.diskBytes) {
      const gb = ((p.bytes + p.diskBytes) / 1e9).toFixed(1);
      throw new InstallError(`There isn’t enough room on ${storage.dataDir}: ${gb} GB is needed.`);
    }
    const archive = storage.writable(`${p.name}.download.part`);
    const unpacked = storage.writable(`${p.name}.part`);
    try {
      await this.download(p, archive, (n) => on('download', n));
      on('unpack', 0);
      await storage.mkdir(unpacked);
      await this.unpack(archive, unpacked);
      if (!existsSync(path.join(unpacked, ...p.exe.split('/')))) {
        throw new InstallError('The download could not be unpacked.');
      }
      // Last, so a folder with this name is complete. One that is there already isn't: a virus
      // scanner took the program out of it, or this wouldn't have been asked.
      try {
        await rm(storage.writable(p.name), { recursive: true, force: true });
        await rename(storage.writable(unpacked), storage.writable(p.name));
      } catch (err) {
        console.error(err);
        throw new InstallError(
          `The files in ${storage.path(p.name)} couldn’t be replaced. Restart the PC, then try again.`,
        );
      }
    } finally {
      for (const f of [archive, unpacked]) {
        await rm(storage.writable(f), { recursive: true, force: true }).catch(() => undefined);
      }
    }
    return storage.path(p.name, ...p.exe.split('/'));
  }

  private async download(p: Program, to: string, on: (done: number) => void): Promise<void> {
    const hash = createHash('sha256');
    let done = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, next) {
        hash.update(chunk);
        done += chunk.length;
        on(done);
        next(
          done > p.bytes ? new InstallError('The download is not what it should be.') : null,
          chunk,
        );
      },
    });
    try {
      const res = await this.fetchImpl(p.url);
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      await pipeline(
        Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
        count,
        createWriteStream(this.storage.writable(to)),
      );
    } catch (err) {
      if (err instanceof InstallError) throw err;
      throw new InstallError('The download stopped. Is this PC online?');
    }
    if (hash.digest('hex') !== p.sha256) {
      throw new InstallError('The download is not what it should be.');
    }
  }
}
