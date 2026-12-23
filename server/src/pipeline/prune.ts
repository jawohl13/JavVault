/**
 * Removes titles that are gone from the library, plus cached covers/frames/photos nobody uses.
 * Only touches the app's own data dir (via AppStorage.removeCacheEntry) — never the library.
 *
 * Guard rails: refuses when a large share of the library would disappear at once (a drive that
 * is half-mounted, a moved root), or everything of one library folder, unless `force` is set.
 */
import type { DB } from '../db/db.js';
import {
  deleteTitles,
  dropUnlistedFrames,
  emptiedFolders,
  ignoredTitles,
  type MissingTitle,
  missingTitles,
  outsideTitles,
  presentTitleCount,
  referencedCacheEntries,
  replacedTitles,
} from '../db/prune-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import type { LibraryFolder } from '../fs/config.js';

export interface PruneOptions {
  dryRun?: boolean;
  /** Skip the "too many at once" guard. */
  force?: boolean;
  /** `force` only counts when nothing else than these titles is missing. */
  approved?: ReadonlySet<string>;
  /** Missing titles from any other folder are kept: nobody looked whether they are gone. */
  folders?: readonly LibraryFolder[];
}

export interface PruneResult {
  /** Titles removed (or, when refused, the ones that are missing). */
  titles: MissingTitle[];
  /** Cached pictures removed. */
  cacheEntries: string[];
  /** Everything a question about this is about (see `approved`). */
  asked: string[];
  /** Too many titles are missing: nothing was deleted. */
  refused: string | null;
  /** Titles from a folder that isn't in the list were kept. */
  outside: string | null;
  /** Titles were handled, but too many cached pictures look unused: those were left alone. */
  cacheRefused: string | null;
}

const CACHE_FOLDERS = ['covers', 'frames', 'actresses'] as const;

/** Too many at once? More than 10 items AND more than 10% of the total. */
export const tooMany = (n: number, total: number) => n > 10 && n > total * 0.1;

const isOld = (tmp: string): boolean =>
  Date.now() - Number(/\.(\d+)\.tmp$/.exec(tmp)?.[1] ?? Number.NaN) > 24 * 3600_000;

export function orphanCacheEntries(
  db: DB,
  storage: AppStorage,
): { orphans: string[]; total: number } {
  const used = referencedCacheEntries(db);
  const all = CACHE_FOLDERS.flatMap((f) =>
    storage
      .list(f)
      // One that is being written now stays; one of a run that was cut off goes.
      .filter((n) => !n.endsWith('.tmp') || isOld(n))
      .map((n) => `${f}/${n}`),
  );
  return { orphans: all.filter((e) => !used.has(e)), total: all.length };
}

export async function pruneLibrary(
  db: DB,
  storage: AppStorage,
  opts: PruneOptions = {},
): Promise<PruneResult> {
  // Not really missing, so not something to ask about.
  const settled = new Set([...replacedTitles(db), ...ignoredTitles(db, opts.folders ?? [])]);
  const missing = missingTitles(db).filter((t) => !settled.has(t.key));
  const asked = missing.map((t) => t.key);
  // A drive can have gone since the question was asked: then this isn't what the user agreed to.
  const force =
    opts.force === true && (!opts.approved || asked.every((k) => opts.approved?.has(k)));
  const away = new Set(opts.folders && !force ? outsideTitles(db, opts.folders) : []);
  const titles = missing.filter((t) => !away.has(t.key));
  const outside = away.size
    ? `Kept ${away.size} ${away.size === 1 ? 'title' : 'titles'} from a folder that isn’t in the list in Settings. Add that folder again, or remove them.`
    : null;
  const present = presentTitleCount(db);
  if (present === 0) {
    return {
      asked,
      titles,
      cacheEntries: [],
      refused: 'The library is empty, so nothing was removed.',
      outside,
      cacheRefused: null,
    };
  }
  if (!force && tooMany(titles.length, present + titles.length)) {
    return {
      asked,
      titles,
      cacheEntries: [],
      refused: `${titles.length} of ${present + titles.length} titles are missing, so nothing was removed. Is the drive fully connected?`,
      outside,
      cacheRefused: null,
    };
  }
  // A folder that opens but shows nothing: more likely an empty mount than a clear-out.
  const emptied = force
    ? []
    : emptiedFolders(db, opts.folders ?? [], new Set(titles.map((t) => t.key)));
  if (emptied.length) {
    return {
      asked,
      titles,
      cacheEntries: [],
      refused: `None of the videos in ${emptied.join(' and ')} are there any more, so nothing was removed. Is the drive fully connected?`,
      outside,
      cacheRefused: null,
    };
  }
  if (!opts.dryRun) {
    deleteTitles(db, [...settled, ...titles.map((t) => t.key)]);
    dropUnlistedFrames(db);
  }

  // Orphans are computed after the DB delete so removed titles' covers/frames are included.
  // (In a dry run the missing titles' entries are still referenced, so they aren't listed.)
  const { orphans, total } = orphanCacheEntries(db, storage);
  if (!force && tooMany(orphans.length, total)) {
    return {
      asked,
      titles,
      cacheEntries: [],
      refused: null,
      outside,
      cacheRefused: `${orphans.length} of ${total} cached covers/frames look unused — refusing to delete them without --force-prune.`,
    };
  }
  if (!opts.dryRun) for (const e of orphans) await storage.removeCacheEntry(e);
  return { asked, titles, cacheEntries: orphans, refused: null, outside, cacheRefused: null };
}
