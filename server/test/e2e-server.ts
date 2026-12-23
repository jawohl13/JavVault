/** The real app over a made-up library, for the browser tests (web/e2e). */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { openDb } from '../src/db/db.js';
import { AppStorage } from '../src/fs/app-storage.js';
import { loadConfig, REPO_ROOT } from '../src/fs/config.js';
import { ReadonlySource } from '../src/fs/readonly-source.js';
import { StaticDir } from '../src/fs/static-dir.js';
import { createApp } from '../src/server/app.js';
import { HeadsetServer } from '../src/server/headset.js';
import { JobManager } from '../src/server/jobs.js';
import { TitleScraper } from '../src/server/scraper.js';
import { Startup } from '../src/server/startup.js';
import { SubtitleQueue } from '../src/server/subtitle-queue.js';
import { fixtureLibrary } from './fixture-library.js';

/** Nothing chosen yet: the first start. */
const first = process.env.JAVVR_E2E_FIRST === '1';
const f = await fixtureLibrary({
  extra: 60,
  flat: true,
  // Fixed name: Playwright kills this process on Windows, so it can't always clean up after itself.
  dir: path.join(os.tmpdir(), first ? 'javvr-e2e-first' : 'javvr-e2e'),
});
f.deps.db.close();
// Videos a browser can play: red for the left eye and blue for the right, and an ordinary one.
const videos = path.join(REPO_ROOT, 'server', 'test', 'fixtures');
copyFileSync(
  path.join(videos, 'sbs.mp4'),
  path.join(f.lib, 'sett/GAL/Alice/SAVR-271/SAVR-271-1.mp4'),
);
copyFileSync(path.join(videos, 'flat.mp4'), path.join(f.lib, 'sett/JAV/FLAT-100/FLAT-100.mp4'));
const home = path.join(f.tmp, 'app');
mkdirSync(home);
const configFile = path.join(home, 'jav-vr.config.json');
if (!first)
  writeFileSync(
    configFile,
    JSON.stringify({
      libraryRoots: [{ path: f.lib, name: '', skip: ['non'], sameDrive: true }],
      dataDir: '../data',
      videoExtensions: ['.mp4'],
      player: f.deps.cfg.player,
    }),
  );
const web = new StaticDir(path.join(REPO_ROOT, 'web', 'dist'));
const runtime = new Startup({
  configFile,
  appDir: home,
  web,
  load: () => loadConfig(configFile),
  build: (cfg) => {
    // Headset access on this PC only, on a free port: the tests play the headset themselves.
    cfg.headsetPort = 0;
    const storage = new AppStorage(cfg.dataDir, cfg.folders, { requireSeparateVolume: false });
    const db = openDb(storage);
    const src = new ReadonlySource(cfg.folders);
    const deps = { ...f.deps, cfg, src, storage, db };
    const jobs = new JobManager(deps);
    const scraper = new TitleScraper({ ...deps, r18: f.r18 });
    const headset = new HeadsetServer({ ...deps, web }, '127.0.0.1');
    const subtitles = new SubtitleQueue({ ...deps, jobs, tools: f.subtitleTools });
    const app = createApp({
      ...{
        ...deps,
        jobs,
        scraper,
        r18: f.r18,
        headset,
        web,
        launch: f.launch,
        subtitles,
        streams: false,
      },
    });
    return { cfg, app, db, storage, src, jobs, scraper, headset, subtitles };
  },
});
const port = Number(process.env.JAVVR_E2E_PORT ?? 8747);
serve({ fetch: runtime.app.fetch, hostname: '127.0.0.1', port }, () => {
  runtime.runtime?.parts.subtitles.resume();
  console.log(`e2e library on ${port}`);
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void runtime.close().finally(() => {
      f.dispose();
      process.exit(0);
    });
  });
}
