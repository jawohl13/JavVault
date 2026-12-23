import type { DB } from '../db/db.js';
import { actressesNeedingImage, setActressImage } from '../db/scrape-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import { saveActressImage } from '../scrape/images.js';

/** Downloads missing actress portraits. Failures stay NULL and are retried next run. */
export async function downloadActressImages(
  db: DB,
  storage: AppStorage,
  shouldStop: () => boolean = () => false,
): Promise<number> {
  let n = 0;
  for (const a of actressesNeedingImage(db)) {
    if (shouldStop()) break;
    try {
      setActressImage(db, a.id, await saveActressImage(storage, a.id, a.image_url));
      n++;
    } catch {
      // leave image_path NULL → retried next run
    }
  }
  return n;
}
