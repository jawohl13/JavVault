/**
 * pnpm sync [--dry-run] [--no-scrape] [--no-frames] [--keep-missing] [--force-prune] [--cpu] [--full]
 *
 * Updates everything in one go: finds new titles, reads their video info, scrapes metadata and
 * covers, grabs preview frames, and removes entries whose files are gone. Incremental and safe to
 * stop with Ctrl+C (re-run to continue). Reads the library READ-ONLY; writes only to data/.
 */
import { openDb, ScanRefusedError } from '../db/db.js';
import { AppStorage, LockedError } from '../fs/app-storage.js';
import { loadConfig } from '../fs/config.js';
import { ReadonlySource } from '../fs/readonly-source.js';
import { runSync } from '../pipeline/sync.js';
import { flag } from './args.js';
import { ownFlareSolverr } from './own-flaresolverr.js';

async function main() {
  const cfg = loadConfig();
  const src = new ReadonlySource(cfg.folders);
  const storage = new AppStorage(cfg.dataDir, cfg.folders);
  storage.acquireLock();
  const db = openDb(storage);

  let stop = false;
  process.on('SIGINT', () => {
    if (stop) process.exit(130);
    stop = true;
    console.log('\nStopping after the current item (Ctrl+C again to force)…');
  });

  const started = Date.now();
  console.log(`Library (read-only): ${src.roots.join(', ')}`);
  const report = await runSync(
    { cfg, src, storage, db, flaresolverr: ownFlareSolverr(cfg), shouldStop: () => stop },
    {
      dryRun: flag('--dry-run'),
      scrape: !flag('--no-scrape'),
      frames: !flag('--no-frames'),
      prune: !flag('--keep-missing'),
      forcePrune: flag('--force-prune'),
      cuda: !flag('--cpu'),
      full: flag('--full'),
    },
    (e) => {
      switch (e.type) {
        case 'step':
          console.log(`\n▸ ${e.step}`);
          break;
        case 'info':
          console.log(`  ${e.message}`);
          break;
        case 'warn':
          console.log(`  ! ${e.message}`);
          break;
        case 'refused':
          console.log(`  ! ${e.message} Use --force-prune if they really are gone.`);
          break;
        case 'probe':
          if (e.done % 25 === 0 || e.done === e.total) console.log(`  ${e.done}/${e.total}`);
          break;
        case 'scrape':
          if (e.event.type === 'done') {
            const icon = {
              scraped: '✓',
              'cover-only': '◐',
              'not-found': '∅',
              failed: '✗',
              pending: '·',
            };
            console.log(
              `  ${e.event.index + 1}/${e.event.total} ${icon[e.event.status]} ${e.event.target.dvd_id.padEnd(13)} ${e.event.info}`,
            );
          } else if (e.event.type === 'cooldown') {
            console.log(`  ⏸ Cloudflare block; cooling down ${e.event.ms / 60000} min…`);
          }
          break;
        case 'frames': {
          const ev = e.event;
          const label = `${ev.index + 1}/${ev.total} ${ev.file.title_key} p${ev.file.part}`;
          console.log(
            ev.type === 'done'
              ? `  ✓ ${label} ${(ev.ms / 1000).toFixed(1)}s`
              : `  ✗ ${label}: ${ev.error.slice(0, 160)}`,
          );
          break;
        }
      }
    },
  );

  const r = report.removed;
  if (report.moved) {
    console.log(`  Moved           ${report.moved} files (scraped data & previews kept)`);
  }
  console.log(
    `\nSync ${report.aborted ? 'stopped' : 'finished'} in ${((Date.now() - started) / 60000).toFixed(1)} min`,
  );
  console.log(
    `  New titles      ${report.added.length}${report.added.length ? `  (${report.added.slice(0, 8).join(', ')}${report.added.length > 8 ? ', …' : ''})` : ''}`,
  );
  if (r) {
    console.log(
      `  Removed         ${r.refused ? 0 : r.titles.length} titles, ${r.refused ? 0 : r.cacheEntries.length} unused cache entries${r.refused ? '  (refused, see above)' : ''}`,
    );
    for (const t of r.refused ? [] : r.titles) console.log(`                  − ${t.display_name}`);
  }
  console.log(`  Probed          ${report.probed} files`);
  if (report.scraped) console.log(`  Scraped         ${JSON.stringify(report.scraped)}`);
  if (report.frames)
    console.log(`  Preview frames  ${report.frames.done} parts (${report.frames.failed} failed)`);
  if (report.photos) console.log(`  Actress photos  ${report.photos}`);
  db.close();
}

main().catch((err) => {
  if (err instanceof LockedError || err instanceof ScanRefusedError) {
    console.error(`\n${err.message}`);
    process.exitCode = 2;
    return;
  }
  console.error(err);
  process.exitCode = 1;
});
