/**
 * pnpm start [--open] [--stop-with-input]
 *
 * Serves the library app at http://127.0.0.1:8737 (this PC only; in Docker JAVVR_HOST opens it to
 * the container's network, and docker-compose.yml then publishes it to this PC only). Reads the library READ-ONLY.
 * When turned on in Settings, a second small server (port 8738) lets HereSphere / DeoVR, phones
 * and tablets on the home network browse and stream; see server/headset.ts and server/remote.ts.
 */
import path from 'node:path';
import { serve } from '@hono/node-server';
import { openDb } from '../db/db.js';
import { AppStorage } from '../fs/app-storage.js';
import { type AppConfig, CONFIG_FILE, loadConfig, REPO_ROOT } from '../fs/config.js';
import { ReadonlySource } from '../fs/readonly-source.js';
import { StaticDir } from '../fs/static-dir.js';
import { KeepAwake } from '../media/keep-awake.js';
import { launch } from '../media/launch.js';
import { DEFAULT_FLARESOLVERR_URL, FlareSolverr } from '../scrape/flaresolverr.js';
import { Details } from '../scrape/other-sites.js';
import { R18Dev } from '../scrape/r18dev.js';
import { createApp } from '../server/app.js';
import { HeadsetServer } from '../server/headset.js';
import { JobManager } from '../server/jobs.js';
import type { Parts } from '../server/runtime.js';
import { TitleScraper } from '../server/scraper.js';
import { Startup } from '../server/startup.js';
import { SubtitleQueue } from '../server/subtitle-queue.js';
import { flag } from './args.js';
import { createHelper } from './own-flaresolverr.js';

const awake = new KeepAwake();
const web = new StaticDir(path.join(REPO_ROOT, 'web', 'dist'));

/** Runs FlareSolverr; as soon as folders were chosen and this really is the app that is open. */
let open: AppConfig | null = null;
let listening = false;
const flaresolverrUrl = () => open?.flaresolverrUrl ?? DEFAULT_FLARESOLVERR_URL;
const helper = createHelper(
  flaresolverrUrl,
  () => open?.folders ?? [],
  (s) => console.log(`Details and covers: ${s.message}`),
);
const startHelper = () => {
  if (listening && open) void helper.ensure();
};

/** Runs once folders are chosen, and again after they were changed in Settings. */
function build(cfg: AppConfig): Parts {
  const src = new ReadonlySource(cfg.folders);
  const storage = new AppStorage(cfg.dataDir, cfg.folders);
  const db = openDb(storage);
  open = cfg;
  startHelper();
  // One client for everything in this app, so its requests stay spaced out.
  const flaresolverr = new FlareSolverr(flaresolverrUrl, undefined, undefined, helper);
  const r18 = new Details(new R18Dev(flaresolverr, 3000, 2000, 60 * 60_000), flaresolverr);
  const jobs = new JobManager({ cfg, src, storage, db, flaresolverr, r18 });
  const scraper = new TitleScraper({ db, storage, r18 });
  const headset = new HeadsetServer({ cfg, db, src, storage, web, awake });
  const subtitles = new SubtitleQueue({ cfg, db, src, storage, jobs, awake });
  const app = createApp({
    ...{ cfg, src, storage, db, jobs, scraper, r18, web, headset, helper, subtitles },
  });
  const close = () => flaresolverr.close(true);
  return { cfg, app, db, storage, src, jobs, scraper, headset, subtitles, close };
}

const startup = new Startup({
  configFile: CONFIG_FILE,
  appDir: REPO_ROOT,
  load: loadConfig,
  build,
  web,
});
const { port } = startup;
const url = `http://127.0.0.1:${port}`;

const openBrowser = () =>
  launch({
    bin: process.platform === 'win32' ? 'explorer.exe' : 'xdg-open',
    args: [url],
    startApplied: false,
  }).catch(() => undefined);

const server = serve(
  { fetch: startup.app.fetch, hostname: process.env.JAVVR_HOST || '127.0.0.1', port },
  () => {
    console.log(`Library app: ${url}\nKeep this window open while you use it. Ctrl+C to quit.`);
    const { headset, subtitles } = startup.runtime?.parts ?? {};
    subtitles?.resume();
    if (!headset) console.log('First start: choose your folders in the browser.');
    headset
      ?.apply()
      .then(() => {
        const h = headset.state();
        if (h.running)
          console.log(`Other devices can connect: ${h.addresses[0] ?? `port ${h.port}`}`);
        else if (h.error) console.log(`Access for other devices couldn’t start: ${h.error}`);
      })
      .catch((err: unknown) =>
        console.log(`Access for other devices couldn’t start: ${String(err)}`),
      );
    if (flag('--open')) void openBrowser();
    listening = true;
    startHelper();
  },
);
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  void isJavVault().then((yes) => {
    if (!yes) {
      console.log(
        `Port ${port} is used by another program, so JavVault can’t start. Close that program, or set another "port" in jav-vr.config.json.`,
      );
      process.exit(1);
    }
    console.log(`Already running at ${url}`);
    if (flag('--open')) void openBrowser().finally(() => process.exit(0));
    else process.exit(0);
  });
});

/** Is that what answers on our port? One that is busy may take a while, or not answer at all. */
async function isJavVault(): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/setup`, { signal: AbortSignal.timeout(10_000) });
    const answer = (await res.json()) as { needed?: unknown } | null;
    return typeof answer?.needed === 'boolean';
  } catch (err) {
    return (err as Error).name === 'TimeoutError';
  }
}

let quitting = false;
const quit = () => {
  quitting = true;
  startup.runtime?.parts.jobs.stop();
  startup.runtime?.parts.scraper.stop();
  void startup.close().finally(() => process.exit(0));
};
process.on('SIGINT', () => {
  if (quitting) process.exit(130);
  console.log('\nFinishing the current item, then quitting (Ctrl+C again to force)…');
  quit();
});
// The window is closed (Windows gives us some seconds), or Ctrl+Break: WhisperJAV has to stop too.
// SIGTERM: `docker stop`.
for (const signal of ['SIGHUP', 'SIGBREAK', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!quitting) quit();
  });
}
// Opened by JavVault.exe, without a window to press Ctrl+C in: it closes our input to stop us, and
// Windows does that too when JavVault.exe itself is gone.
if (flag('--stop-with-input')) {
  const ended = () => {
    if (!quitting) quit();
  };
  process.stdin.on('end', ended).on('close', ended).on('error', ended).resume();
}
