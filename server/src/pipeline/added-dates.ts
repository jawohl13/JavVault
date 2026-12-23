/** "Date added" for videos that were scanned before the app kept it. Only looks at the files. */
import type { DB } from '../db/db.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { addedAt } from '../scan/scanner.js';

export async function fillAddedDates(db: DB, src: ReadonlySource): Promise<number> {
  const rows = db.prepare('SELECT path FROM files WHERE added_ms IS NULL').all() as {
    path: string;
  }[];
  const dates: [number, string][] = [];
  for (const { path } of rows) {
    // A file that can't be reached now gets its date at the next scan.
    const st = await src.stat(path).catch(() => null);
    if (st) dates.push([addedAt(st), path]);
  }
  if (!dates.length || !db.open) return 0;
  const set = db.prepare('UPDATE files SET added_ms = ? WHERE path = ?');
  db.transaction(() => {
    for (const d of dates) set.run(...d);
  })();
  return dates.length;
}
