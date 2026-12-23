/**
 * pnpm subtitles <folder or video in the library> […]
 *
 * Makes English subtitles for every video in the folder that has none yet, and saves them as an
 * .srt next to the video. Only in library folders with "addSubtitles": true in jav-vr.config.json.
 */
import path from 'node:path';
import { AppStorage } from '../fs/app-storage.js';
import { loadConfig } from '../fs/config.js';
import { ReadonlySource } from '../fs/readonly-source.js';
import { KeepAwake } from '../media/keep-awake.js';
import { makeSubtitles } from '../pipeline/subtitles.js';

async function main() {
  const cfg = loadConfig();
  const src = new ReadonlySource(cfg.folders);
  const storage = new AppStorage(cfg.dataDir, cfg.folders);
  const videos: string[] = [];
  for (const arg of process.argv.slice(2)) {
    const at = path.resolve(arg);
    if ((await src.stat(at)).isFile()) {
      videos.push(at);
      continue;
    }
    const names = await src.list(at);
    const wanted = names.filter((n) => cfg.videoExtensions.includes(path.extname(n).toLowerCase()));
    videos.push(...wanted.sort().map((n) => path.join(at, n)));
  }
  if (!videos.length) throw new Error('Name a folder or a video in the library.');

  storage.acquireLock();
  const stop = new AbortController();
  // Also when its window is closed.
  for (const signal of ['SIGINT', 'SIGHUP', 'SIGBREAK', 'SIGTERM'] as const) {
    process.once(signal, () => stop.abort());
  }
  const awake = new KeepAwake();
  awake.hold();
  for (const [i, video] of videos.entries()) {
    if (stop.signal.aborted) break;
    console.log(`\n${i + 1}/${videos.length} ${path.basename(video)}`);
    const started = Date.now();
    const say = (text: string) =>
      console.log(`${String(Math.round((Date.now() - started) / 1000)).padStart(5)} s  ${text}`);
    try {
      const r = await makeSubtitles({ cfg, src, storage, signal: stop.signal, onStep: say }, video);
      if (r.status === 'skipped') say(`skipped: ${r.reason}`);
      else {
        say(`done: ${r.lines} lines in ${r.file}`);
        for (const w of r.warnings) say(`needs a look: ${w}`);
      }
    } catch (err) {
      process.exitCode = 1;
      say(`failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  awake.stop();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
