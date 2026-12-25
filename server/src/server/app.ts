/**
 * Local web API + static app. Bound to 127.0.0.1 by the CLI. Because any website the user visits
 * can send requests to localhost, every request must be addressed to localhost (stops DNS
 * rebinding) and every action needs a custom header (which other sites can't send without CORS).
 */
import { randomUUID } from 'node:crypto';
import { type Context, Hono, type Next } from 'hono';
import type { DB } from '../db/db.js';
import { duplicates, keepDuplicate, unlisted } from '../db/extras-repo.js';
import {
  galleryImage,
  getTitle,
  keyForId,
  libraryCounts,
  libraryRevision,
  listTitles,
  partFile,
  partPaths,
  setCoverFrame,
  setVrChoice,
  titleId,
} from '../db/library-repo.js';
import { identityInfo, queueState, reviewCount, reviewItems } from '../db/review-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import {
  type AppConfig,
  folderOf,
  type PlayerConfig,
  skippedFolders,
  takesSubtitles,
} from '../fs/config.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import {
  checkSettings,
  checkUrl,
  InvalidSettingError,
  installedPlayers,
  isFile,
  type SettingsInfo,
  saveSettings,
} from '../fs/settings.js';
import type { StaticDir } from '../fs/static-dir.js';
import { defaultPlayer } from '../media/default-app.js';
import {
  type LaunchCommand,
  launch,
  openFolderCommand,
  playCommand,
  revealCommand,
} from '../media/launch.js';
import { checkCommand, whisperjavExe } from '../media/whisperjav.js';
import {
  changeIdentity,
  type IdentityChange,
  type IdentityUndo,
  undoIdentity,
} from '../pipeline/identity.js';
import { parseId } from '../scan/id-matcher.js';
import { DEFAULT_FLARESOLVERR_URL, FlareSolverr } from '../scrape/flaresolverr.js';
import type { FlareHelper } from '../scrape/helper.js';
import { downloadImage, type FetchLike } from '../scrape/images.js';
import { type LookupHit, Lookups } from '../scrape/lookup.js';
import type { R18Dev } from '../scrape/r18dev.js';
import { contentIdsFromFileNames } from '../scrape/runner.js';
import {
  chosenCloud,
  cloudModels,
  refusedKey,
  translateInCloud,
  tryKey,
} from '../subtitles/cloud.js';
import { DEFAULT_COMMAND, formatCommand, parseCommand } from '../subtitles/command.js';
import { type DeeplUsage, deeplUsage } from '../subtitles/deepl.js';
import {
  type CloudAccounts,
  isProvider,
  PROVIDER_IDS,
  PROVIDERS,
  type ProviderId,
} from '../subtitles/providers.js';
import {
  downloadTranslator,
  hasModel,
  installedModels,
  MODEL,
  translateLines,
} from '../subtitles/translate.js';
import { ToolError, WaitError } from '../subtitles/wait-error.js';
import { type HeadsetServer, newHeadsetSettings } from './headset.js';
import { automaticFolders, folderOptions, type HeadsetFolders } from './headset-folders.js';
import { JobBusyError, type JobManager } from './jobs.js';
import { friendlyScrapeError, type TitleScraper } from './scraper.js';
import { playlistUrl, streamRoutes } from './stream.js';
import type { SubtitleQueue } from './subtitle-queue.js';

export interface AppDeps {
  /** Keeps FlareSolverr running; absent when nobody does. */
  helper?: Pick<FlareHelper, 'status' | 'ensure'>;
  cfg: AppConfig;
  db: DB;
  src: ReadonlySource;
  storage: AppStorage;
  jobs: JobManager;
  scraper: TitleScraper;
  r18: Pick<R18Dev, 'lookup'> & Partial<Pick<R18Dev, 'forget'>>;
  web?: StaticDir;
  /** Lets HereSphere / DeoVR in over the home network when turned on. */
  headset?: HeadsetServer;
  /** Makes English subtitles. */
  subtitles?: SubtitleQueue;
  /** Replaced in tests. */
  checkCommand?: typeof checkCommand;
  /** Replaced in tests. */
  translateInCloud?: typeof translateInCloud;
  /** Injected in tests so nothing is really opened or downloaded. */
  launch?: (cmd: LaunchCommand) => Promise<void>;
  /** Play gives the browser a playlist instead of starting a program. Default: not on Windows. */
  streams?: boolean;
  /** What Windows opens a file with (replaced in tests). */
  defaultPlayer?: typeof defaultPlayer;
  fetchImpl?: FetchLike;
}

/** What making subtitles needs, besides JavVault. */
export interface SubtitlePrograms {
  whisperjav: boolean;
  /** Ollama isn't running ('off'), or doesn't have the model ('missing'); a cloud service: 'no-key'. */
  translator: 'ready' | 'missing' | 'off' | 'no-key';
  download: { percent: number; error: string | null } | null;
  /** The cloud service that translates; null: Ollama does. */
  provider: ProviderId | null;
  /** What can be chosen, never with the keys themselves. */
  cloud: CloudService[];
  /** The translator, as Ollama calls it, and all it could use instead. */
  model: string;
  models: string[];
  /** The WhisperJAV command, one option per line. */
  command: string;
  /** What JavVault uses by itself. */
  defaults: { model: string; command: string };
}

export interface CloudInfo {
  models: string[];
  /** Characters of this month; only DeepL counts those. */
  usage: DeeplUsage | null;
}

export interface CloudService {
  id: ProviderId;
  name: string;
  hasKey: boolean;
  model: string;
  defaultModel: string;
  /** The page where the user gets a key. */
  keysAt: string;
}

/** Three lines to see how a translator does. */
const SAMPLE = [
  'いらっしゃいませ、お客様。',
  '今日はゆっくりしていってくださいね。',
  'え、もう帰っちゃうの？',
];
export interface TranslatorTest {
  lines: { ja: string; en: string | null }[];
}

const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const IMMUTABLE = 'private, max-age=31536000, immutable';
const DEFAULT_PLAYER: PlayerConfig = { path: null, args: ['{file}'], startArgs: ['{file}'] };
export const CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const playerName = (p: PlayerConfig) =>
  p.path
    ? (p.path.split(/[\\/]/).pop() ?? 'player').replace(/(64|32)?\.exe$/i, '').toUpperCase()
    : 'your default player';

const reply = (body: Buffer, type: string, cache: string) =>
  new Response(new Uint8Array(body), { headers: { 'Content-Type': type, 'Cache-Control': cache } });

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
};

const isAway = (root: string) =>
  `${root} isn’t available right now. Is the drive or NAS connected and turned on?`;

/** In Docker there is no screen to open anything on. */
const NO_DESKTOP = 'JavVault can’t open folders on your screen from here (Docker or Linux).';

const BAD_ID = 'That doesn’t look like an ID. Use letters and a number, like SAVR-271.';

/** The JSON object that was sent, or {}. */
export const body = async (c: Context): Promise<Record<string, unknown>> => {
  const b: unknown = await c.req.json().catch(() => null);
  return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
};

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** Requests from other sites are refused before anything else looks at them. */
export async function localOnly(c: Context, next: Next): Promise<Response | undefined> {
  if (!LOCAL_HOST.test(c.req.header('host') ?? new URL(c.req.url).host)) {
    return c.text('Forbidden', 403);
  }
  if (!['GET', 'HEAD'].includes(c.req.method) && c.req.header('x-jav-vr') !== '1') {
    return c.json({ error: 'Missing x-jav-vr header' }, 403);
  }
  await next();
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Content-Security-Policy', CSP);
  return undefined;
}

export function reportError(err: Error, c: Context): Response {
  if (err instanceof JobBusyError) return c.json({ error: err.message }, 409);
  if (err instanceof InvalidSettingError) return c.json({ error: err.message }, 400);
  console.error(err);
  return c.json({ error: err.message }, 500);
}

/** Covers, previews, portraits and studio pictures from the data folder. */
export function imageRoutes(
  app: Hono,
  d: { db: DB; storage: AppStorage; fetchImpl?: FetchLike | undefined },
): void {
  const { db, storage, fetchImpl } = d;
  /** DMM sample images, fetched once and cached so the browser never talks to third parties. */
  app.get('/img/gallery/:id/:n{[0-9]+}', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    const g = key ? galleryImage(db, key, Number(c.req.param('n'))) : null;
    if (!g) return c.notFound();
    let body = await storage.readCacheImage(g.rel);
    if (!body) {
      body = await downloadImage(g.url, fetchImpl);
      if (!body) return c.notFound();
      await storage.writeFile(g.rel, body);
    }
    return reply(body, 'image/jpeg', IMMUTABLE);
  });

  app.get('/img/*', async (c) => {
    const rel = decode(new URL(c.req.url).pathname.slice('/img/'.length));
    const body = await storage.readCacheImage(rel);
    if (!body) return c.notFound();
    return reply(body, rel.endsWith('.webp') ? 'image/webp' : 'image/jpeg', IMMUTABLE);
  });
}

/** The web app itself. Client-side routes (/title/…) get the app shell, as `shell` changes it. */
export function servePages(
  app: Hono,
  web: StaticDir | undefined,
  shell: (html: string, c: Context) => string = (html) => html,
): void {
  const page = (html: Buffer, type: string, c: Context) =>
    reply(Buffer.from(shell(html.toString('utf8'), c)), type, 'no-cache');
  app.get('*', async (c) => {
    const p = decode(new URL(c.req.url).pathname);
    const hit = await web?.read(p);
    if (hit && p.endsWith('.html')) return page(hit.body, hit.type, c);
    if (hit) return reply(hit.body, hit.type, p.startsWith('/assets/') ? IMMUTABLE : 'no-cache');
    const index = /\.[a-z0-9]+$/i.test(p) ? null : await web?.read('/index.html');
    return index ? page(index.body, index.type, c) : c.text('Not found', 404);
  });
}

export function createApp(deps: AppDeps): Hono {
  const { cfg, db, src, storage, jobs, scraper } = deps;
  const player = () => cfg.player ?? DEFAULT_PLAYER;
  const lookups = new Lookups(deps.r18, deps.fetchImpl);
  const undos = new Map<string, IdentityUndo>();
  const open = deps.launch ?? launch;
  const streams = deps.streams ?? process.platform !== 'win32';
  const systemPlayer = deps.defaultPlayer ?? defaultPlayer;
  const skipped = skippedFolders(cfg);
  const titleOf = (key: string) => getTitle(db, key, cfg.folders);
  const app = new Hono();

  app.use('*', localOnly);
  app.onError(reportError);

  app.get('/api/status', (c) =>
    c.json({
      revision: libraryRevision(db, cfg.folders),
      counts: libraryCounts(db),
      job: jobs.get(),
      scraper: scraper.state(),
      review: reviewCount(db, skipped),
      folders: cfg.folders.map(({ path, type }) => ({ path, type })),
      dataDir: storage.dataDir,
      subtitles: deps.subtitles?.status() ?? null,
    }),
  );

  app.get('/api/titles', (c) => c.json({ titles: listTitles(db, cfg.folders) }));

  app.get('/api/titles/:id', (c) => {
    const key = keyForId(db, c.req.param('id'));
    const title = key ? titleOf(key) : null;
    return title ? c.json(title) : c.json({ error: 'Title not found' }, 404);
  });

  /** Plays one part (optionally from a timestamp), or the whole title as a playlist. */
  app.post('/api/titles/:id/play', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key) return c.json({ error: 'Title not found' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { index?: unknown; start?: unknown };
    const parts = partPaths(db, key);
    const away = await src.awayRoot(parts[typeof body.index === 'number' ? body.index : 0] ?? '');
    if (away) return c.json({ error: isAway(away) }, 410);
    // resolve() refuses anything outside the library roots.
    const paths = parts.map((p) => src.resolve(p).abs);
    let file: string | undefined;
    if (streams) {
      const index = body.index === 'all' ? 'all' : typeof body.index === 'number' ? body.index : 0;
      const file = paths[index === 'all' ? 0 : index];
      if (!file) return c.json({ error: 'No such part' }, 404);
      try {
        await src.stat(file);
      } catch {
        return c.json({ error: 'That file isn’t there any more. Run an update.' }, 410);
      }
      const start = typeof body.start === 'number' && index !== 'all' ? body.start : undefined;
      const playlist = playlistUrl(c.req.param('id'), index, start);
      return c.json({ player: 'your video player', startApplied: false, playlist });
    }
    if (body.index === 'all') {
      const list = `\uFEFF#EXTM3U\r\n${paths.join('\r\n')}\r\n`;
      file = await storage.writeFile('playlists/now-playing.m3u8', list);
    } else {
      file = paths[typeof body.index === 'number' ? body.index : 0];
      if (!file) return c.json({ error: 'No such part' }, 404);
      try {
        await src.stat(file);
      } catch {
        return c.json({ error: 'That file isn’t there any more. Run an update.' }, 410);
      }
    }
    const start = typeof body.start === 'number' && body.start > 0 ? body.start : undefined;
    let use = player();
    let name = playerName(use);
    if (!use.path) {
      // Windows can't pass on a start time, and may open playlists with another program than
      // videos. So for those two, start its video player directly.
      const app = await systemPlayer(paths[0] ?? file);
      name = app?.name ?? name;
      if (app && (start !== undefined || body.index === 'all')) {
        use = { path: app.path, args: ['{file}'], startArgs: app.startArgs };
      }
    }
    const cmd = playCommand(use, file, start);
    try {
      await open(cmd);
    } catch (err) {
      return c.json({ error: `Couldn’t start ${name}: ${String(err)}` }, 500);
    }
    return c.json({ player: name, startApplied: cmd.startApplied });
  });

  if (streams) streamRoutes(app, { cfg, db, src });

  /** Shows a part (by PartDetail.id, default the first) in Explorer. */
  app.post('/api/titles/:id/reveal', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key) return c.json({ error: 'Title not found' }, 404);
    const wanted = (await body(c)).part;
    const file = typeof wanted === 'string' ? partFile(db, key, wanted) : partPaths(db, key)[0];
    if (!file) return c.json({ error: 'No such video' }, 404);
    const away = await src.awayRoot(file);
    if (away) return c.json({ error: isAway(away) }, 410);
    try {
      await open(revealCommand(src.resolve(file).abs));
    } catch (err) {
      if (process.platform !== 'win32') return c.json({ error: NO_DESKTOP }, 501);
      throw err;
    }
    return c.json({ ok: true });
  });

  app.post('/api/titles/:id/frames', (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key) return c.json({ error: 'Title not found' }, 404);
    jobs.requestFrames(key);
    return c.json({ ok: true }, 202);
  });

  // ── Review and Queue ─────────────────────────────────────────────────────────────────────

  app.get('/api/review', (c) => c.json({ items: reviewItems(db, skipped) }));

  app.get('/api/titles/:id/identity', (c) => {
    const key = keyForId(db, c.req.param('id'));
    const info = key ? identityInfo(db, key, skipped) : null;
    return info ? c.json(info) : c.json({ error: 'Title not found' }, 404);
  });

  /** What would this ID be? Saves nothing. */
  app.post('/api/titles/:id/lookup', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key) return c.json({ error: 'Title not found' }, 404);
    const typed = String((await body(c)).dvdId ?? '');
    const id = parseId(typed);
    if (!id) return c.json({ error: BAD_ID }, 400);
    const otherKey = keyForId(db, id.key);
    const have = otherKey ? titleOf(otherKey) : null;
    // A content id was typed: that asks for one exact product, so don't answer from the library.
    const exact = contentIdsFromFileNames([typed], id.label, id.number).length > 0;
    if (have && !exact && (have.status === 'scraped' || otherKey !== key)) {
      return c.json({
        dvdId: have.dvdId ?? id.dvdId,
        status: have.status === 'scraped' ? 'found' : have.cover ? 'cover-only' : 'not-found',
        title: have.status === 'scraped' ? have.title : null,
        titleJa: have.titleJa,
        maker: have.maker,
        release: have.release,
        actresses: have.actresses.map((a) => a.name),
        cover: have.cover?.small ?? null,
        titleId: have.id,
      } satisfies LookupHit);
    }
    try {
      return c.json(await lookups.find(id, [typed, ...partPaths(db, key).map(fileName)]));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: friendlyScrapeError(message) }, 503);
    }
  });

  /** Asks for a title's details when it has none yet, or they belong to another entry. */
  const detailsNeeded = (key: string, contentChanged: boolean): boolean => {
    const t = titleOf(key); // null for a video without an ID
    const yes = !!t && (t.status === 'pending' || contentChanged);
    if (yes) scraper.request([key]);
    return yes;
  };

  /** Fixes or confirms an ID, marks as not JAV ('other'), or goes back to the automatic ID. */
  app.post('/api/titles/:id/identity', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key) return c.json({ error: 'Title not found' }, 404);
    const b = await body(c);
    let change: IdentityChange;
    if (b.action === 'other' || b.action === 'reset') {
      change = { action: b.action };
    } else {
      const typed = String(b.dvdId ?? '');
      const id = parseId(typed);
      if (!id) return c.json({ error: BAD_ID }, 400);
      const [exact] = contentIdsFromFileNames([typed], id.label, id.number);
      change = { action: 'id', id, contentId: exact ?? lookups.contentIdFor(id.key) };
    }
    const r = changeIdentity(db, key, change, skipped);
    const getDetails = detailsNeeded(r.key, r.contentChanged);
    const undo = randomUUID();
    undos.set(undo, r.undo);
    for (const old of [...undos.keys()].slice(0, -20)) undos.delete(old);
    return c.json({ id: titleId(r.key), undo, getDetails });
  });

  app.post('/api/undo', async (c) => {
    const token = String((await body(c)).undo ?? '');
    const undo = undos.get(token);
    if (!undo) return c.json({ error: 'This can’t be undone any more.' }, 410);
    undos.delete(token);
    const back = undoIdentity(db, undo, skipped);
    // The fix can have given another title (one that already had this ID) other details.
    if (undo.product && undo.product.key !== back) detailsNeeded(undo.product.key, false);
    // After an update the old title is gone for good and comes back without details.
    return c.json({ id: titleId(back), getDetails: detailsNeeded(back, false) });
  });

  app.post('/api/titles/:id/scrape', (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key || key.startsWith('other:')) return c.json({ error: 'Title not found' }, 404);
    deps.r18.forget?.();
    scraper.request([key]);
    return c.json({ ok: true }, 202);
  });

  /** Uses one of the preview pictures as the cover. */
  app.post('/api/titles/:id/cover', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key) return c.json({ error: 'Title not found' }, 404);
    const b = await body(c);
    const pick = b.reset === true ? null : { part: String(b.part), frame: Number(b.frame) };
    return setCoverFrame(db, key, pick)
      ? c.json({ ok: true })
      : c.json({ error: 'That picture can’t be used as the cover.' }, 400);
  });

  /** { choice: 'vr' | 'nonvr' | null }: null decides automatically again. */
  app.post('/api/titles/:id/vr', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    if (!key || !titleOf(key)) return c.json({ error: 'Title not found' }, 404);
    const { choice } = await body(c);
    if (choice !== 'vr' && choice !== 'nonvr' && choice !== null) {
      return c.json({ error: 'VR, standard or automatic?' }, 400);
    }
    setVrChoice(db, key, choice);
    return c.json({ vr: titleOf(key)?.vr ?? true });
  });

  app.get('/api/queue', (c) => c.json(queueState(db)));

  /** Gets details for every title with this status. */
  app.post('/api/queue/details', async (c) => {
    const status = (await body(c)).status;
    const { waiting, problems } = queueState(db);
    const pick = [...waiting, ...problems].filter((t) => t.status === status);
    deps.r18.forget?.();
    scraper.request(pick.map((t) => t.id)); // JAV titles only: their id is their key
    return c.json({ queued: pick.length }, 202);
  });

  app.post('/api/queue/stop', (c) => {
    scraper.stop();
    return c.json({ ok: true });
  });

  app.post('/api/jobs/frames', async (c) => {
    jobs.startFrames({ retryFailed: (await body(c)).retryFailed === true });
    return c.json({ ok: true }, 202);
  });

  // ── Duplicates, videos that aren't listed ───────────────────────────────────────────────

  app.get('/api/duplicates', (c) => c.json(duplicates(db)));
  /** { group, keep }: stop asking about this group, or ask again. */
  app.post('/api/duplicates/keep', async (c) => {
    const b = await body(c);
    if (typeof b.group !== 'string' || !/^(id|size):.{1,200}$/.test(b.group)) {
      return c.json({ error: 'No such group' }, 400);
    }
    keepDuplicate(db, b.group, b.keep !== false);
    return c.json({ ok: true });
  });

  app.get('/api/unlisted', (c) => c.json({ videos: unlisted(db, skipped) }));

  // ── English subtitles ───────────────────────────────────────────────────────────────────

  const { subtitles } = deps;
  if (subtitles) {
    /** Queue numbers, or everything. */
    const picked = async (c: Context): Promise<number[] | 'all'> => {
      const { ids } = await body(c);
      return Array.isArray(ids) ? ids.filter((n) => Number.isInteger(n)) : 'all';
    };
    app.get('/api/subtitles', (c) => c.json(subtitles.list()));
    /** { titles: ids, first?: true }: makes them for these titles (see SubtitleQueue.add). */
    app.post('/api/subtitles/add', async (c) => {
      const b = await body(c);
      const ids = Array.isArray(b.titles) ? b.titles.map(String) : [];
      const keys = ids.map((id) => keyForId(db, id)).filter((k) => k !== null);
      return c.json({ videos: subtitles.add(keys, b.first === true) }, 202);
    });
    app.post('/api/subtitles/remove', async (c) => {
      subtitles.remove(await picked(c));
      return c.json(subtitles.list());
    });
    app.post('/api/subtitles/retry', async (c) => {
      subtitles.retry(await picked(c));
      return c.json(subtitles.list());
    });
    app.post('/api/subtitles/stop', async (c) => {
      await subtitles.stop();
      return c.json(subtitles.list());
    });
    app.post('/api/subtitles/carry-on', async (c) => {
      await subtitles.carryOn();
      return c.json(subtitles.list());
    });
    app.post('/api/subtitles/enabled', async (c) => {
      await subtitles.setEnabled((await body(c)).enabled === true);
      return c.json(subtitles.list());
    });

    const http = deps.fetchImpl as typeof fetch | undefined;
    const downloads = new Map<string, { percent: number; error: string | null }>();
    const programs = async (): Promise<SubtitlePrograms> => {
      const { model = MODEL, command = DEFAULT_COMMAND, provider, cloud } = cfg.subtitles ?? {};
      const models = await installedModels(http);
      const state = models && (hasModel(models, model) ? 'ready' : 'missing');
      return {
        whisperjav: isFile(whisperjavExe(parseCommand(command))),
        translator: provider ? (cloud?.[provider] ? 'ready' : 'no-key') : (state ?? 'off'),
        download: provider ? null : (downloads.get(model) ?? null),
        provider: provider ?? null,
        cloud: PROVIDER_IDS.map((id) => {
          const { name, model: defaultModel, keysAt } = PROVIDERS[id];
          const mine = cloud?.[id];
          const hasKey = mine !== undefined;
          return { id, name, hasKey, model: mine?.model ?? defaultModel, defaultModel, keysAt };
        }),
        model,
        models: models ?? [],
        command,
        defaults: { model: MODEL, command: DEFAULT_COMMAND },
      };
    };
    app.get('/api/subtitles/programs', async (c) => c.json(await programs()));
    /** What the chosen cloud service says about this key: its models, or what is used of it. */
    app.get('/api/subtitles/cloud-models', async (c) => {
      const cloud = chosenCloud(cfg.subtitles);
      return c.json({
        models: cloud ? await cloudModels(cloud, http) : [],
        usage: cloud?.id === 'deepl' && cloud.key ? await deeplUsage(cloud.key, http) : null,
      } satisfies CloudInfo);
    });
    app.post('/api/subtitles/download', async (c) => {
      const { model = MODEL } = cfg.subtitles ?? {};
      if (downloads.get(model)?.error !== null) {
        const now = { percent: 0, error: null as string | null };
        downloads.set(model, now);
        void downloadTranslator(
          model,
          (n) => {
            now.percent = n;
          },
          http,
        ).then(
          () => downloads.delete(model),
          (err: unknown) => {
            now.error = err instanceof Error ? err.message : String(err);
          },
        );
      }
      return c.json(await programs(), 202);
    });
    /** Checks what was entered for a service. Returns how it changes what is saved. */
    const cloudAccount = async (v: unknown) => {
      const a = (v ?? {}) as { provider?: unknown; key?: unknown; model?: unknown };
      const id = a.provider;
      if (!isProvider(id)) throw new InvalidSettingError('JavVault doesn’t know that service');
      const key = typeof a.key === 'string' ? a.key.trim() : null;
      if (key !== null) {
        // Before it goes into a request.
        checkSettings({ subtitles: { cloud: { [id]: { key } } } });
        // Offline it is saved as it is: it is tried again before every video.
        if ((await tryKey(id, key, http)) === 'refused') {
          throw new InvalidSettingError(refusedKey(id));
        }
      }
      return (now: CloudAccounts): CloudAccounts => {
        const { [id]: mine, ...others } = now;
        if (a.key === null) return others;
        const next = key ?? mine?.key;
        if (!next) throw new InvalidSettingError('Enter the API key first');
        const typed = a.model === undefined ? mine?.model : String(a.model ?? '').trim();
        const model = typed && typed !== PROVIDERS[id].model ? { model: typed } : {};
        return { ...others, [id]: { key: next, ...model } };
      };
    };
    /**
     * { command?, model? }: a text, or null for JavVault's own. `leftOut`: options it decides.
     * { provider? }: the cloud service that translates, or null for Ollama.
     * { account?: { provider, key?, model? } }: its API key (null: forget it) and model.
     */
    app.post('/api/subtitles/change', async (c) => {
      const b = await body(c);
      const how: { command?: string | undefined; model?: string | undefined } = {};
      let leftOut: string[] = [];
      if (b.command === null) how.command = undefined;
      else if (b.command !== undefined) {
        const command = parseCommand(String(b.command));
        await (deps.checkCommand ?? checkCommand)(command);
        const text = formatCommand(command);
        how.command = text === DEFAULT_COMMAND ? undefined : text;
        leftOut = command.leftOut;
      }
      if (b.model !== undefined) {
        const model = b.model === null ? MODEL : String(b.model).trim();
        how.model = model === MODEL ? undefined : model;
      }
      if (b.provider !== undefined && b.provider !== null && !isProvider(b.provider)) {
        throw new InvalidSettingError('JavVault doesn’t know that service');
      }
      const provider = b.provider as ProviderId | null | undefined;
      const account = b.account === undefined ? null : await cloudAccount(b.account);
      await subtitles.change((now) => ({
        ...how,
        ...(provider === undefined ? {} : { provider: provider ?? undefined }),
        ...(account ? { cloud: account(now.cloud ?? {}) } : {}),
      }));
      return c.json({ ...(await programs()), leftOut });
    });
    app.post('/api/subtitles/test', async (c) => {
      // Both need the memory of the graphics card.
      if (subtitles.status().now) {
        return c.json({ error: 'Subtitles are being made. Stop the queue to test it now.' }, 409);
      }
      const { model = MODEL, command = DEFAULT_COMMAND } = cfg.subtitles ?? {};
      const cloud = chosenCloud(cfg.subtitles);
      try {
        const en = cloud
          ? await (deps.translateInCloud ?? translateInCloud)(
              SAMPLE.map((ja, i) => [i * 4 + 1, i * 4 + 4, ja]),
              {
                cloud,
                command: parseCommand(command),
                storage,
                home: 'subtitles/test',
                ...(http ? { http } : {}),
              },
            )
          : await translateLines(SAMPLE, { model, ...(http ? { http } : {}) });
        const lines = SAMPLE.map((ja, i) => ({ ja, en: en[i] ?? null }));
        return c.json({ lines } satisfies TranslatorTest);
      } catch (err) {
        if (err instanceof WaitError || err instanceof ToolError) {
          return c.json({ error: err.message }, 503);
        }
        throw err;
      }
    });
  }

  // ── Headset ──────────────────────────────────────────────────────────────────────────────

  const headsetState = () => deps.headset?.state() ?? null;
  app.get('/api/headset', (c) => c.json(headsetState()));
  /** The code a phone's camera signs in with; null while phones can't get in. */
  app.get('/api/headset/code', (c) => c.json(deps.headset?.code() ?? null));
  /** { enabled?: boolean, phones?: boolean, newPin?: true } */
  app.post('/api/headset', async (c) => {
    if (!deps.headset) return c.json({ error: 'Not available' }, 404);
    const b = await body(c);
    await saveSettings(storage, cfg, () => {
      const now = cfg.headset ?? newHeadsetSettings(false);
      const fresh = b.newPin === true ? { ...now, ...newHeadsetSettings(now.enabled) } : now;
      const enabled = typeof b.enabled === 'boolean' ? b.enabled : fresh.enabled;
      const phones = typeof b.phones === 'boolean' ? b.phones : now.phones === true;
      return { headset: { ...fresh, enabled, phones } };
    });
    await deps.headset.apply();
    return c.json(headsetState());
  });

  app.get('/api/headset/folders', (c) => {
    const titles = listTitles(db, cfg.folders).filter((t) => t.vr);
    return c.json({
      chosen: cfg.headset?.folders ?? null,
      automatic: automaticFolders(titles).length,
      options: folderOptions(titles),
    } satisfies HeadsetFolders);
  });
  /** { folders: keys in order, or null for the automatic list } */
  app.post('/api/headset/folders', async (c) => {
    const { folders } = await body(c);
    await saveSettings(storage, cfg, () => {
      const { folders: _, ...now } = cfg.headset ?? newHeadsetSettings(false);
      return { headset: folders === null ? now : { ...now, folders: folders ?? 'missing' } };
    });
    return c.json({ ok: true });
  });

  // ── Settings ─────────────────────────────────────────────────────────────────────────────

  const settings = async (): Promise<SettingsInfo> => {
    const files = db
      .prepare(
        `SELECT f.path, f.title_key key, t.kind, f.english FROM files f
         JOIN titles t ON t.key = f.title_key WHERE t.missing = 0`,
      )
      .all() as { path: string; key: string; kind: string; english: number | null }[];
    const app = await systemPlayer('video.mp4');
    return {
      player: { path: player().path, startArgs: player().startArgs },
      defaultPlayer: app && {
        name: app.name,
        canStart: app.startArgs.some((a) => /\{(ms|s)\}/.test(a)),
      },
      players: installedPlayers(),
      streams,
      pcFolders: cfg.pcFolders ?? {},
      flaresolverrUrl: cfg.flaresolverrUrl ?? DEFAULT_FLARESOLVERR_URL,
      framesPerPart: cfg.framesPerPart ?? 12,
      folders: await Promise.all(
        cfg.folders.map(async (f) => {
          const inside = files.filter((x) => folderOf([f], x.path));
          return {
            path: f.path,
            type: f.type,
            skip: f.skip,
            onlyIds: f.onlyIds === true,
            addSubtitles: takesSubtitles(f),
            noEnglish: inside.filter((x) => x.kind === 'jav' && x.english !== 1).length,
            available: await src.stat(f.path).then(
              () => true,
              () => false,
            ),
            videos: inside.length,
            titles: new Set(inside.filter((x) => x.kind === 'jav').map((x) => x.key)).size,
          };
        }),
      ),
      unlisted: unlisted(db, skipped).length,
      dataDir: storage.dataDir,
    };
  };
  app.get('/api/settings', async (c) => c.json(await settings()));
  app.post('/api/settings', async (c) => {
    await saveSettings(storage, cfg, await body(c));
    return c.json(await settings());
  });
  app.post('/api/settings/test', async (c) => {
    const url = checkUrl((await body(c)).flaresolverrUrl);
    return c.json({ ok: await new FlareSolverr(url, 5000, deps.fetchImpl).ping() });
  });

  /** FlareSolverr, which JavVault starts and stops itself. */
  const helper = () => deps.helper?.status() ?? null;
  app.get('/api/helper', (c) => c.json(helper()));
  app.post('/api/helper/start', (c) => {
    void deps.helper?.ensure();
    return c.json(helper(), 202);
  });

  /** Opens a library folder (by number) or the data folder in Explorer. */
  app.post('/api/open-folder', async (c) => {
    const { root } = await body(c);
    const dir = typeof root === 'number' ? src.roots[root] : storage.dataDir;
    if (!dir) return c.json({ error: 'No such folder' }, 404);
    try {
      await open(openFolderCommand(dir));
    } catch (err) {
      if (process.platform !== 'win32') return c.json({ error: NO_DESKTOP }, 501);
      throw err;
    }
    return c.json({ ok: true });
  });

  app.post('/api/jobs/sync', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { forcePrune?: unknown };
    jobs.startSync({ forcePrune: body.forcePrune === true });
    return c.json({ ok: true }, 202);
  });

  app.post('/api/jobs/stop', (c) => {
    jobs.stop();
    return c.json({ ok: true });
  });

  /** Small covers for the ID lookup. Kept by the browser, not in the data folder. */
  app.get('/img/lookup/:cid', async (c) => {
    const image = await lookups.image(c.req.param('cid')).catch(() => null);
    return image ? reply(image, 'image/jpeg', 'private, max-age=3600') : c.notFound();
  });

  imageRoutes(app, { db, storage, fetchImpl: deps.fetchImpl });

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  servePages(app, deps.web);

  return app;
}
