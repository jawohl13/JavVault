/**
 * After a library folder was taken out of the list: its videos leave the app's own records, and
 * the covers and previews made for them leave the data folder. The folder itself is not touched.
 * ID fixes and VR choices are kept, so they apply again if the folder comes back.
 */
import type { DB } from '../db/db.js';
import { deleteTitles, referencedCacheEntries } from '../db/prune-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import { folderOf, type LibraryFolder } from '../fs/config.js';
import { regroup } from './identity.js';

export async function forgetFolder(
  db: DB,
  storage: AppStorage,
  folder: LibraryFolder,
  skipped: string[],
): Promise<number> {
  const before = referencedCacheEntries(db);
  const inside = (p: string) => folderOf([folder], p) !== undefined;
  const gone = db.transaction((): string[] => {
    const files = db.prepare('SELECT path, title_key FROM files').all() as {
      path: string;
      title_key: string;
    }[];
    const subs = db.prepare('SELECT path FROM subtitles').all() as { path: string }[];
    const touched = new Set(files.filter((f) => inside(f.path)).map((f) => f.title_key));
    const kept = files.filter((f) => !inside(f.path) && touched.has(f.title_key));
    const delFile = db.prepare('DELETE FROM files WHERE path = ?');
    for (const f of files) if (inside(f.path)) delFile.run(f.path);
    const delSub = db.prepare('DELETE FROM subtitles WHERE path = ?');
    for (const s of subs) if (inside(s.path)) delSub.run(s.path);
    // Titles with parts in another folder as well go on with those.
    const paths = kept.map((f) => f.path);
    if (paths.length) regroup(db, paths, skipped);
    const keep = new Set(kept.map((f) => f.title_key));
    return [...touched].filter((k) => !keep.has(k));
  })();
  deleteTitles(db, gone);
  const after = referencedCacheEntries(db);
  for (const entry of before) {
    if (!after.has(entry)) await storage.removeCacheEntry(entry).catch(() => undefined);
  }
  return gone.length;
}
