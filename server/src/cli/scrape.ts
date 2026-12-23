/**
 * pnpm scrape [--limit N] [--retry-failed] [--force] [--only SAVR-271,DSVR-1482] [--no-actress-images]
 *
 * Scrapes metadata + covers for scanned JAV titles (run `pnpm scan` first). Resumable: only
 * pending titles are processed unless --retry-failed / --force / --only is given.
 * Writes only to data/ (DB + covers/ + actresses/). Never touches the library.
 */
import { openDb } from '../db/db.js';
import { scrapeSummary, titlesToScrape } from '../db/scrape-repo.js';
import { AppStorage } from '../fs/app-storage.js';
import { loadConfig } from '../fs/config.js';
import { downloadActressImages } from '../pipeline/actress-images.js';
import { Details } from '../scrape/other-sites.js';
import { R18Dev } from '../scrape/r18dev.js';
import { scrapeTargets } from '../scrape/runner.js';
import { flag, list, positiveInt } from './args.js';
import { ownFlareSolverr } from './own-flaresolverr.js';

async function main() {
  const cfg = loadConfig();
  const storage = new AppStorage(cfg.dataDir, cfg.folders);
  storage.acquireLock();
  const db = openDb(storage);
  const fs = ownFlareSolverr(cfg);
  if (!(await fs.start())) {
    console.error(`FlareSolverr is not reachable at ${fs.endpoint}.`);
    process.exitCode = 2;
    return;
  }

  const limit = positiveInt('--limit');
  const only = list('--only');
  const targets = titlesToScrape(db, {
    retryFailed: flag('--retry-failed'),
    force: flag('--force'),
    ...(only?.length ? { only } : {}),
    ...(limit ? { limit } : {}),
  });
  console.log(`Scraping ${targets.length} titles …`);
  const started = Date.now();

  let stop = false;
  process.on('SIGINT', () => {
    if (stop) process.exit(130);
    stop = true;
    console.log('\nStopping after the current title (Ctrl+C again to force)…');
  });

  const r18 = new Details(new R18Dev(fs), fs);
  const summary = await scrapeTargets(
    { db, storage, r18, shouldStop: () => stop },
    targets,
    (e) => {
      if (e.type === 'cooldown') {
        console.log(
          `     ⏸ Cloudflare block (#${e.attempt}) at ${e.target.dvd_id}; cooling down ${e.ms / 60000} min…`,
        );
      }
      if (e.type === 'done') {
        const icon = {
          scraped: '✓',
          'cover-only': '◐',
          'not-found': '∅',
          failed: '✗',
          pending: '·',
        }[e.status];
        console.log(
          `${String(e.index + 1).padStart(4)}/${e.total} ${icon} ${e.target.dvd_id.padEnd(13)} ${e.info}`,
        );
      }
    },
  );
  await fs.close();
  if (summary.aborted) console.error(`\nAborted: ${summary.aborted}`);

  if (!flag('--no-actress-images') && !stop) {
    const n = await downloadActressImages(db, storage, () => stop);
    if (n) console.log(`\nDownloaded ${n} actress photos.`);
  }

  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(`\nDone in ${mins} min. This run:`, summary.counts);
  console.log('Library status:', scrapeSummary(db));
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
