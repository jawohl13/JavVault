/**
 * pnpm scan [--dry-run] [--probe] [--list-other] [--list-review]
 *
 * Scans the library READ-ONLY and prints a report. Without --dry-run the result is saved to
 * data/library.db; --probe additionally runs ffprobe (cached per file by size+mtime).
 */
import { openDb, saveScan } from '../db/db.js';
import { matchIdentities } from '../db/identity-repo.js';
import { vrLeftOut } from '../db/vr-filter.js';
import { AppStorage } from '../fs/app-storage.js';
import { loadConfig, needsId, skippedFolders } from '../fs/config.js';
import { ReadonlySource } from '../fs/readonly-source.js';
import { probeNewFiles } from '../pipeline/probe.js';
import { scanLibrary, type Title } from '../scan/scanner.js';

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const probe = args.has('--probe');

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;
const tb = (b: number) => `${(b / 1024 ** 4).toFixed(2)} TB`;

async function main() {
  const cfg = loadConfig();
  const src = new ReadonlySource(cfg.folders);
  console.log(`Library (read-only): ${src.roots.join(', ')}`);

  const storage = new AppStorage(cfg.dataDir, cfg.folders);
  if (!dryRun) storage.acquireLock();
  const db = openDb(storage);

  const result = await scanLibrary(src, {
    videoExtensions: cfg.videoExtensions,
    subtitleExtensions: cfg.subtitleExtensions,
    otherShelves: skippedFolders(cfg),
    needsId: (file) => needsId(cfg.folders, file),
    leaveOut: vrLeftOut(db, cfg.folders),
    identities: (videos) => matchIdentities(db, videos),
    onProgress: (n) => n % 1000 === 0 && console.log(`  …${n} files`),
  });

  const t = result.titles;
  const jav = t.filter((x) => x.kind === 'jav');
  const other = t.filter((x) => x.kind === 'other');
  const conflicts = jav.filter((x) => x.conflict);
  const dupes = jav.filter((x) => x.folders.length > 1);
  const withSrt = t.filter((x) => x.subtitles.length > 0);
  const parts = t.reduce((s, x) => s + x.parts.length, 0);
  const size = t.reduce((s, x) => s + x.totalSize, 0);

  const shelves = new Map<string, Title[]>();
  for (const x of t) shelves.set(x.shelf, [...(shelves.get(x.shelf) ?? []), x]);

  const stats = {
    filesSeen: result.filesSeen,
    titles: t.length,
    jav: jav.length,
    other: other.length,
    parts,
    bytes: size,
    withSrt: withSrt.length,
    conflicts: conflicts.length,
    duplicates: dupes.length,
    skippedSmall: result.skippedSmall.length,
    errors: result.errors.length,
  };

  console.log(`
Scan finished in ${(result.durationMs / 1000).toFixed(1)} s — ${result.filesSeen} files seen
  Titles        ${t.length}  (JAV ${jav.length} · not listed ${other.length})
  Video parts   ${parts}  · ${tb(size)}
  With .srt     ${withSrt.length} titles (${t.reduce((s, x) => s + x.subtitles.length, 0)} subtitle files)
  ID conflicts  ${conflicts.length}   (folder vs file disagree → review queue)
  Duplicates    ${dupes.length}   (same ID in more than one folder)
  Skipped <5MB  ${result.skippedSmall.length}
  Read errors   ${result.errors.length}

Shelves:`);
  for (const [shelf, list] of [...shelves].sort((a, b) => a[0].localeCompare(b[0]))) {
    const bytes = list.reduce((s, x) => s + x.totalSize, 0);
    console.log(
      `  ${shelf.padEnd(34)} ${String(list.length).padStart(4)} titles  ${gb(bytes).padStart(10)}`,
    );
  }

  if (conflicts.length) {
    console.log('\nID conflicts:');
    for (const x of conflicts)
      console.log(`  ${x.dvdId?.padEnd(14)} ${x.conflict}  [${x.folders[0]}]`);
  }
  if (dupes.length) {
    console.log('\nDuplicates:');
    for (const x of dupes) console.log(`  ${x.dvdId?.padEnd(14)} ${x.folders.join('  |  ')}`);
  }
  if (args.has('--list-other')) {
    console.log('\nNot listed:');
    for (const x of other) console.log(`  ${x.parts[0]?.rel}`);
  } else {
    const unexpectedOther = other.filter(
      (x) => !skippedFolders(cfg).some((s) => x.shelf.toLowerCase().startsWith(s.toLowerCase())),
    );
    if (unexpectedOther.length) {
      console.log('\nNo ID found (outside the skipped folders):');
      for (const x of unexpectedOther) console.log(`  ${x.parts[0]?.rel}`);
    }
  }
  for (const e of result.errors) console.log(`  ! ${e.dir}: ${e.message}`);

  if (dryRun) {
    console.log('\n--dry-run: nothing saved.');
    db.close();
    return;
  }

  const saved = saveScan(db, result, stats);
  if (saved.movedFiles) {
    console.log(`  ${saved.movedFiles} moved files recognised (probe/preview/scraped data kept)`);
  }
  console.log(`\nSaved to ${storage.path('library.db')}`);
  if (result.errors.length) {
    console.log(
      '  (read errors occurred: kept rows for files not seen this time instead of deleting them)',
    );
  }

  if (probe) {
    console.log('ffprobe: probing new/changed files…');
    const r = await probeNewFiles(db, {
      onProgress: (done, total) =>
        (done % 50 === 0 || done === total) && console.log(`  ${done}/${total}`),
    });
    for (const f of r.failed) console.log(`  ! ffprobe failed: ${f.path}: ${f.error}`);
    console.log(`\nffprobe done (${r.done} files, ${r.failed.length} failed).`);
  }
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
