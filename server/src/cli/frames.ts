/**
 * pnpm frames [--limit N] [--only SAVR-271,…] [--count 12] [--cpu] [--retry-failed]
 *
 * Generates preview-sheet frames (default 12 per part → 3×4) for every probed video part.
 * Resumable and safe to stop with Ctrl+C (finishes the current part). Reads the library
 * READ-ONLY; ffmpeg only writes to stdout and frames are stored in data/frames/.
 */
import { openDb } from '../db/db.js';
import { filesNeedingFrames, framesSummary } from '../db/frames-repo.js';
import { AppStorage } from '../fs/app-storage.js';
import { loadConfig } from '../fs/config.js';
import { ReadonlySource } from '../fs/readonly-source.js';
import { generateMissingFrames } from '../pipeline/frames.js';
import { flag, list, positiveInt } from './args.js';

async function main() {
  const cfg = loadConfig();
  const storage = new AppStorage(cfg.dataDir, cfg.folders);
  storage.acquireLock();
  const db = openDb(storage);
  const only = list('--only');
  const limit = positiveInt('--limit');
  const query = {
    ...(only?.length ? { only } : {}),
    ...(limit ? { limit } : {}),
    retryFailed: flag('--retry-failed'),
  };
  const count = positiveInt('--count', cfg.framesPerPart ?? 12) as number;
  const total = filesNeedingFrames(db, query).length;
  console.log(
    `Generating ${count} frames for ${total} parts${flag('--cpu') ? ' (CPU)' : ' (CUDA, CPU fallback)'} …`,
  );

  let stop = false;
  process.on('SIGINT', () => {
    if (stop) process.exit(130);
    stop = true;
    console.log('\nStopping after the current part (Ctrl+C again to force)…');
  });

  const started = Date.now();
  const r = await generateMissingFrames(db, storage, {
    ...query,
    src: new ReadonlySource(cfg.folders),
    count,
    cuda: !flag('--cpu'),
    shouldStop: () => stop,
    onEvent: (e) => {
      const head = `${String(e.index + 1).padStart(5)}/${e.total}`;
      if (e.type === 'failed') {
        console.log(`${head} ✗ ${e.file.title_key} p${e.file.part}: ${e.error.slice(0, 160)}`);
        return;
      }
      const eta = ((Date.now() - started) / (e.index + 1)) * (e.total - e.index - 1);
      console.log(
        `${head} ✓ ${e.file.title_key.padEnd(14)} p${e.file.part} ${e.layout.padEnd(4)} ` +
          `${(e.ms / 1000).toFixed(1)}s${e.usedCuda ? '' : ' cpu'}  ETA ${(eta / 60000).toFixed(0)} min`,
      );
    },
  });
  console.log(
    `\nDone: ${r.done} parts, ${r.failed} failed in ${((Date.now() - started) / 60000).toFixed(1)} min.`,
  );
  if (r.aborted) console.log(`Stopped early: ${r.aborted}. Run again to continue.`);
  console.log('Frames status:', framesSummary(db));
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
