/**
 * What was in each folder on a network drive the last time it was read, so that an update only
 * reads the folders that changed. A folder's own date changes when something in it is added,
 * removed or renamed (not when a file is overwritten: the scanner asks for the size and date of
 * the library's own videos every time). Losing this file only makes the next update slow.
 */
import type { AppStorage } from '../fs/app-storage.js';
import { isNetwork } from '../fs/paths.js';

export interface RememberedFile {
  name: string;
  /** Size, last change, date added. Absent for subtitles, which are only known by name. */
  stat?: { size: number; mtimeMs: number; addedMs: number };
}

export interface RememberedFolder {
  /** The folder's own date, taken before it was read. */
  mtimeMs: number;
  readAt: number;
  /** Every file in it, also the ones that are no video or subtitle. */
  count: number;
  dirs: string[];
  /** Videos and subtitles only. */
  files: RememberedFile[];
}

const FILE = 'folder-memory.json';
const VERSION = 1;
/** Some tools put an old date back on a folder, which hides a change: read everything now and then. */
const MAX_AGE_MS = 7 * 24 * 3600_000;
/** A folder that changed just now can change again without getting another date. */
const SETTLED_MS = 2 * 60_000;

interface Saved {
  version: number;
  scope: string;
  folders: Record<string, RememberedFolder>;
}

export class FolderMemory {
  private readonly seen = new Map<string, RememberedFolder>();

  private constructor(
    private readonly storage: AppStorage,
    private readonly scope: string,
    private readonly old: Map<string, RememberedFolder>,
    /** Drives in this PC are read in a second, and not all of them keep folder dates. */
    readonly covers: (root: string) => boolean,
  ) {}

  /** `extensions`: which files count. With other ones, what was remembered is of no use. */
  static async load(
    storage: AppStorage,
    extensions: string[],
    opts: { full?: boolean; covers?: (root: string) => boolean } = {},
  ): Promise<FolderMemory> {
    const scope = [...extensions].sort().join(' ');
    let old = new Map<string, RememberedFolder>();
    if (!opts.full) {
      try {
        const saved = JSON.parse((await storage.readText(FILE)) ?? 'null') as Saved | null;
        if (saved?.version === VERSION && saved.scope === scope) {
          old = new Map(Object.entries(saved.folders));
        }
      } catch {
        // Unreadable: read every folder again.
      }
    }
    return new FolderMemory(storage, scope, old, opts.covers ?? isNetwork);
  }

  /** What is in the folder, if it hasn't changed since. */
  recall(dir: string, mtimeMs: number): RememberedFolder | null {
    const f = this.old.get(dir);
    const age = Date.now() - (f?.readAt ?? 0);
    if (!f || f.mtimeMs !== mtimeMs || age < 0 || age > MAX_AGE_MS) return null;
    this.seen.set(dir, f);
    return f;
  }

  remember(dir: string, folder: Omit<RememberedFolder, 'readAt'>): void {
    const readAt = Date.now();
    if (folder.mtimeMs < readAt - SETTLED_MS) this.seen.set(dir, { ...folder, readAt });
    else this.old.delete(dir);
  }

  /** What was remembered turned out to be wrong. */
  forget(dir: string): void {
    this.old.delete(dir);
    this.seen.delete(dir);
  }

  /** `complete`: every folder was visited, so the ones that weren't seen are gone. */
  async save(complete: boolean): Promise<void> {
    const all = complete ? this.seen : new Map([...this.old, ...this.seen]);
    const saved: Saved = {
      version: VERSION,
      scope: this.scope,
      folders: Object.fromEntries(all),
    };
    await this.storage.writeFile(FILE, JSON.stringify(saved));
  }
}
