/**
 * READ-ONLY gateway to the movie library (e.g. E:\Videos\VR).
 *
 * HARD RULE: nothing on a library root is ever modified. The one exception is
 * subtitle-writer.ts: an .srt where the user allowed it. Apart from that, this
 * module is the only code allowed to touch library paths and it exposes no
 * write, rename, delete, mkdir, chmod or utimes operation. Streams are opened
 * with flag 'r'. Biome bans `fs` imports elsewhere (see biome.json).
 */
import { createReadStream, type Dirent, type ReadStream, type Stats } from 'node:fs';
import { opendir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { isInside, realpathDeep } from './paths.js';

export class OutsideLibraryError extends Error {
  constructor(p: string) {
    super(`Refusing to access path outside the library roots: ${p}`);
    this.name = 'OutsideLibraryError';
  }
}

/** Windows' own folders at the top of a drive: deleted files, restore points. */
const SYSTEM_DIR = /^(\$RECYCLE\.BIN|System Volume Information)$/i;

export interface WalkEntry {
  /** Absolute path. */
  path: string;
  /** Path relative to its library root (after the root's name), always with forward slashes. */
  rel: string;
  root: string;
  dirent: Dirent;
}

export class ReadonlySource {
  readonly roots: readonly string[];
  /** Put in front of the root-relative paths of each root, so two folders can't be mixed up. */
  private readonly names: readonly string[];

  constructor(roots: readonly (string | { path: string; name: string })[]) {
    if (roots.length === 0) throw new Error('At least one library root is required');
    this.roots = roots.map((r) => realpathDeep(typeof r === 'string' ? r : r.path));
    this.names = roots.map((r) => (typeof r === 'string' ? '' : r.name));
  }

  private rel(root: string, abs: string): string {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const name = this.names[this.roots.indexOf(root)];
    return name ? `${name}/${rel}` : rel;
  }

  /** Resolves `p` and asserts it is inside a library root (also through junctions). */
  resolve(p: string): { abs: string; root: string } {
    const abs = path.resolve(p);
    const real = realpathDeep(abs);
    const root = this.roots.find((r) => isInside(real, r));
    if (!root) throw new OutsideLibraryError(p);
    return { abs, root };
  }

  relative(p: string): string {
    const { abs, root } = this.resolve(p);
    return this.rel(root, abs);
  }

  async stat(p: string): Promise<Stats> {
    const abs = path.resolve(p);
    if (!this.roots.some((r) => isInside(abs, r))) return stat(this.resolve(p).abs);
    // First without holding up the app: a NAS that is turned off takes half a minute to answer.
    const found = await stat(abs);
    this.resolve(abs);
    return found;
  }

  /** Names of the files in a folder. */
  async list(dir: string): Promise<string[]> {
    const entries = await readdir(this.resolve(dir).abs, { withFileTypes: true });
    return entries.filter((e) => e.isFile()).map((e) => e.name);
  }

  /** The library folder of `p`, when that can't be reached at all right now. */
  async awayRoot(p: string): Promise<string | null> {
    const root = this.roots.find((r) => isInside(p, r));
    if (!root) return null;
    return stat(root).then(
      () => null,
      () => root,
    );
  }

  /** Read-only byte stream (supports HTTP range requests later). */
  createReadStream(p: string, range?: { start: number; end?: number }): ReadStream {
    const { abs } = this.resolve(p);
    // flags last so nothing spread in can ever turn this into a write stream.
    const r = range
      ? { start: range.start, ...(range.end === undefined ? {} : { end: range.end }) }
      : {};
    return createReadStream(abs, { ...r, flags: 'r' });
  }

  /**
   * Size and dates of something found by listing its folder. Skips the check through links that
   * stat() does (several more questions to a NAS per file): links are never listed.
   */
  async statListed(p: string): Promise<Stats> {
    const abs = path.resolve(p);
    if (!this.roots.some((r) => isInside(abs, r))) throw new OutsideLibraryError(p);
    return stat(abs);
  }

  /** The names in one folder. Links are left out, so nothing leads out of the root. */
  async listFolder(root: string, dir: string): Promise<{ dirs: string[]; files: string[] }> {
    if (!this.roots.includes(root) || !isInside(dir, root)) throw new OutsideLibraryError(dir);
    const dirs: string[] = [];
    const files: string[] = [];
    for await (const e of await opendir(dir)) {
      if (e.isDirectory() && !SYSTEM_DIR.test(e.name)) dirs.push(e.name);
      else if (e.isFile()) files.push(e.name);
    }
    return { dirs, files };
  }

  /** The path as stored with each video: relative to the root, after the root's name. */
  relListed(root: string, abs: string): string {
    return this.rel(root, abs);
  }

  /**
   * Depth-first walk of every root. Does not follow directory symlinks/junctions
   * (avoids loops and escaping the root). Unreadable directories are reported via
   * `onError` and skipped.
   */
  async *walk(onError?: (dir: string, err: unknown) => void): AsyncGenerator<WalkEntry> {
    for (const root of this.roots) {
      const stack: string[] = [root];
      while (stack.length) {
        const dir = stack.pop() as string;
        let handle: Awaited<ReturnType<typeof opendir>>;
        try {
          handle = await opendir(dir);
        } catch (err) {
          onError?.(dir, err);
          continue;
        }
        const subdirs: string[] = [];
        for await (const dirent of handle) {
          const abs = path.join(dir, dirent.name);
          const rel = this.rel(root, abs);
          if (dirent.isDirectory() && !SYSTEM_DIR.test(dirent.name)) subdirs.push(abs);
          yield { path: abs, rel, root, dirent };
        }
        // Reverse so traversal order is alphabetical-ish when popped.
        stack.push(...subdirs.reverse());
      }
    }
  }
}
