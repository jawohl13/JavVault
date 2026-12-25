/**
 * Access for other devices: a second, small server on the home network so HereSphere or DeoVR on a
 * Quest can list the library, show covers and stream videos. Off unless turned on in Settings.
 * Phones and tablets have a switch of their own and get the web app: see remote.ts.
 *
 * - It only reads: the library through ReadonlySource, images from the data folder.
 * - Only devices on the home network get in (private addresses), and the library list needs
 *   the PIN. Every link in that list (videos, covers, subtitles) carries a signature made with
 *   a key that changes with the PIN, so the headset can open them without a password, and a
 *   new PIN shuts out every old link.
 * - The main app stays on 127.0.0.1; none of its routes are reachable from here.
 */
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { type ServerType, serve } from '@hono/node-server';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import sharp from 'sharp';
import type { DB } from '../db/db.js';
import {
  getTitle,
  keyForId,
  listTitles,
  partPaths,
  type TitleCard,
  type TitleDetail,
  titleId,
} from '../db/library-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import type { AppConfig } from '../fs/config.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import type { HeadsetSettings } from '../fs/settings.js';
import type { StaticDir } from '../fs/static-dir.js';
import type { KeepAwake } from '../media/keep-awake.js';
import { deoFormat, vrFormat } from '../media/vr-format.js';
import type { FetchLike } from '../scrape/images.js';
import { buildFolders, shelfName } from './headset-folders.js';
import {
  GONE,
  readSubtitle,
  sendVideo,
  subtitleFile,
  subtitlesFor,
  type TitleSubtitle,
} from './media.js';
import { createRemoteApp, type PinResult, type SignInCode, SignInCodes } from './remote.js';
import { same } from './secrets.js';

export interface HeadsetDeps {
  cfg: AppConfig;
  db: DB;
  src: ReadonlySource;
  storage: AppStorage;
  /** The web app, for phones and tablets. */
  web?: StaticDir;
  fetchImpl?: FetchLike;
  /** Keeps the PC awake while a video is sent. */
  awake?: KeepAwake;
}

export interface HeadsetSeen {
  at: number;
  ip: string;
  app: string;
}

/** Wrong PINs typed from one address. */
export interface HeadsetFailures {
  at: number;
  ip: string;
  count: number;
}

export interface HeadsetState {
  /** Headsets may connect. */
  enabled: boolean;
  /** Phones and tablets may connect. */
  phones: boolean;
  running: boolean;
  /** Why it isn't running although it should be. */
  error: string | null;
  port: number;
  /** Addresses of this PC on the home network, like http://192.168.1.20:8738 */
  addresses: string[];
  pin: string | null;
  lastSeen: HeadsetSeen | null;
  /** The latest wrong PINs, when they came after the last good visit. */
  wrongPin: HeadsetFailures | null;
  /** Too many wrong PINs overall: nobody can sign in until then (ms). */
  lockedUntil: number | null;
}

export const DEFAULT_HEADSET_PORT = 8738;

export const newHeadsetSettings = (enabled: boolean): HeadsetSettings => ({
  enabled,
  pin: String(randomInt(0, 1_000_000)).padStart(6, '0'),
  secret: randomBytes(32).toString('hex'),
});

/** Loopback, private and link-local addresses: this PC and the home network. */
export function isHomeAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const v4 = ip.replace(/^::ffff:/i, '');
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(v4);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254)
    );
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || /^fe[89ab][0-9a-f]:/.test(v6) || /^f[cd][0-9a-f]{2}:/.test(v6);
}

/** IPv4 addresses of this PC on the home network, the usual 192.168.x.x first. */
export function lanAddresses(): string[] {
  // In Docker the addresses found below are the container's, which no other device can reach.
  const set = process.env.JAVVR_LAN_ADDRESS?.trim();
  if (set) return [set];
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && isHomeAddress(a.address)) out.push(a.address);
    }
  }
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  return [...new Set(out)].sort((a, b) => rank(a) - rank(b));
}

/**
 * What the headset lists: "SAVR-271 (2/8) · Title · Actress A, Actress B" for one part, or
 * "SAVR-271 (8 parts) · …" for the whole title (`n` null), about 90 characters at most.
 * Only the title is shortened, never the ID or the names.
 */
export function entryText(t: TitleCard, n: number | null, max = 90): string {
  const part = t.parts < 2 ? '' : n === null ? ` (${t.parts} parts)` : ` (${n + 1}/${t.parts})`;
  const id = `${t.dvdId ?? t.id}${part}`;
  const names = t.actresses.map((a) => a.name).join(', ');
  const rest = [id, names].filter(Boolean).join(' · ');
  const room = Math.max(12, max - rest.length - 3);
  const title = t.title.length > room ? `${t.title.slice(0, room - 1).trimEnd()}…` : t.title;
  return [id, title, names].filter(Boolean).join(' · ');
}

const LANGUAGES: Record<string, string> = { en: 'English', ja: 'Japanese' };

const SUB_TYPES: Record<string, string> = {
  '.srt': 'application/x-subrip',
  '.vtt': 'text/vtt',
  '.ass': 'text/x-ssa',
};

/** For a part without subtitles: one line nobody reaches, as an empty file would be ignored. */
const NO_SUBS = '1\r\n99:00:00,000 --> 99:00:01,000\r\nNo subtitles\r\n\r\n';

/** Small numbers DeoVR wants as scene ids. */
const numericId = (s: string) =>
  Number.parseInt(createHash('sha1').update(s).digest('hex').slice(0, 8), 16);

const HELP = (base: string, on: { phones: boolean; headset: boolean }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Library</title>
<style>body{font:20px/1.5 system-ui,sans-serif;max-width:40em;margin:3em auto;padding:0 1em;background:#16140f;color:#efe9dd}code{font-size:1.1em;color:#f0b44c}</style>
</head><body>
${on.phones ? '' : '<p>Phones and tablets are switched off on the PC.</p>\n'}<h1>Library for your headset</h1>
${on.headset ? '' : '<p><b>This is switched off now.</b> Turn on “Quest headset” on the PC first, in Settings, under Watch on other devices.</p>\n'}<p>Open this library in a VR video app instead of the browser:</p>
<ul>
<li><b>HereSphere:</b> go to the web browser in HereSphere and open <code>${base}/heresphere</code></li>
<li><b>DeoVR:</b> type <code>${base}</code> in DeoVR’s address bar</li>
</ul>
<p>It asks for a user name and password: type anything as the user name, and the PIN shown in the app’s Settings, under Watch on other devices, as the password.</p>
</body></html>`;

interface Credentials {
  user: string;
  password: string;
}

/** User name and password from a JSON or form body (HereSphere: username, DeoVR: login). */
async function credentials(c: Context): Promise<Credentials | null> {
  if (c.req.method !== 'POST') return null;
  const text = await c.req.text().catch(() => '');
  let o: Record<string, unknown> = {};
  try {
    const j: unknown = JSON.parse(text);
    if (j && typeof j === 'object') o = j as Record<string, unknown>;
  } catch {
    o = Object.fromEntries(new URLSearchParams(text));
  }
  const password = o.password;
  if (typeof password !== 'string' || !password) return null;
  return { user: String(o.username ?? o.login ?? ''), password };
}

export interface HeadsetEvents {
  seen?: (seen: HeadsetSeen) => void;
  wrongPin?: (failures: HeadsetFailures) => void;
}

/** Wrong PINs from one address before it waits; and from everyone together. */
const IP_TRIES = 5;
const IP_WAIT = 5 * 60_000;
const ALL_TRIES = 20;
const ALL_WINDOW = 10 * 60_000;
const ALL_WAIT = 15 * 60_000;

/** A Host we can trust to be this PC as the headset sees it: an IP address or a local name. */
const LOCAL_HOST =
  /^((\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.]+\]|localhost|[a-z0-9-]+|[a-z0-9.-]+\.local)(:\d{1,5})?$/i;

const HEADSET_PATH = /^\/(heresphere|deovr|media|thumb|subs|nosubs)(\/|$)/i;

export interface HeadsetApp extends Hono {
  /** Until when nobody can sign in after too many wrong PINs, or null. */
  lockedUntil(): number | null;
}

export function createHeadsetApp(
  deps: HeadsetDeps,
  events: HeadsetEvents = {},
  codes = new SignInCodes(),
): HeadsetApp {
  const { cfg, db, src, storage } = deps;
  const app = new Hono() as HeadsetApp;
  const fails = new Map<string, { n: number; until: number }>();
  /** When the recent wrong PINs came, from anyone. */
  let recent: number[] = [];
  let lockedUntil = 0;
  app.lockedUntil = () => (lockedUntil > Date.now() ? lockedUntil : null);
  const thumbs = new Map<string, Buffer>();

  const settings = () => cfg.headset ?? null;
  const ipOf = (c: Context): string | undefined =>
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
      ?.remoteAddress;

  const sign = (what: string) =>
    createHmac('sha256', settings()?.secret ?? '')
      .update(what)
      .digest('base64url')
      .slice(0, 22);
  const signed = (c: Context, what: string) => {
    const s = c.req.query('s');
    return !!settings()?.secret && typeof s === 'string' && same(s, sign(what));
  };

  /** The address the headset used to reach us (checked in the middleware), for our links. */
  const base = (c: Context) => `http://${c.req.header('host')}`;
  const link = (c: Context, kind: string, id: string, n?: number) => {
    const what = n === undefined ? `${kind}/${id}` : `${kind}/${id}/${n}`;
    return `${base(c)}/${kind}/${encodeURIComponent(id)}${n === undefined ? '' : `/${n}`}?s=${sign(what)}`;
  };

  const seen = (c: Context, app: string) =>
    events.seen?.({ at: Date.now(), ip: ipOf(c) ?? '', app });

  /** Checks a PIN, from a headset or a phone, and counts the wrong ones. */
  const tryPin = (ip: string, typed: string): PinResult => {
    const now = Date.now();
    const f = fails.get(ip);
    const wait = Math.max(lockedUntil, f?.until ?? 0);
    if (wait > now) return { ok: false, left: 0, until: wait };
    const pin = settings()?.pin;
    if (pin && same(typed.trim(), pin)) {
      fails.delete(ip);
      return { ok: true };
    }
    // Five wrong PINs in a row from one address: it waits five minutes, and again after every
    // further wrong one. Twenty from anyone within ten minutes: nobody signs in for fifteen.
    const n = (f?.n ?? 0) + 1;
    const until = n >= IP_TRIES ? now + IP_WAIT : 0;
    fails.delete(ip);
    fails.set(ip, { n, until });
    for (const old of [...fails.keys()].slice(0, -500)) fails.delete(old);
    recent = [...recent.filter((t) => t > now - ALL_WINDOW), now];
    if (recent.length >= ALL_TRIES) {
      lockedUntil = now + ALL_WAIT;
      recent = [];
    }
    events.wrongPin?.({ at: now, ip, count: n });
    const next = Math.max(until, lockedUntil);
    return { ok: false, left: Math.max(0, IP_TRIES - n), until: next > now ? next : null };
  };

  /** 'ok', or why not: no password sent yet, or a wrong one (also while locked out). */
  const login = async (c: Context): Promise<'ok' | 'missing' | 'wrong'> => {
    const creds = await credentials(c);
    if (!creds || !settings()?.pin) return 'missing';
    return tryPin(ipOf(c) ?? '', creds.password).ok ? 'ok' : 'wrong';
  };

  app.use('*', async (c, next) => {
    const on = settings();
    if (!(on?.enabled || on?.phones) || !isHomeAddress(ipOf(c))) return c.text('Forbidden', 403);
    // What headsets use needs their own switch.
    if (!on.enabled && HEADSET_PATH.test(c.req.path)) return c.text('Forbidden', 403);
    // Only addresses of this PC: a web page can't reach us through a domain name it controls.
    if (!LOCAL_HOST.test(c.req.header('host') ?? '')) return c.text('Forbidden', 403);
    if (!['GET', 'HEAD', 'POST'].includes(c.req.method)) return c.text('Not allowed', 405);
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    return undefined;
  });
  // A sign-in is a few bytes; nothing else is read.
  app.use('*', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.text('Too big', 413) }));

  /** The folders chosen in Settings, with their titles. */
  // A headset is for VR: flat videos are left out, whatever the app itself shows.
  const groups = () =>
    buildFolders(
      listTitles(db, cfg.folders).filter((t) => t.vr),
      settings()?.folders,
    );

  /** The title and part a signed link points at, or null. */
  const lookup = (c: Context, kind: string) => {
    const id = c.req.param('id') ?? '';
    const raw = c.req.param('n');
    if (raw !== undefined && !/^(0|[1-9]\d{0,5})$/.test(raw)) return null;
    const n = Number(raw ?? 0);
    if (!signed(c, `${kind}/${id}${raw === undefined ? '' : `/${n}`}`)) return null;
    const key = keyForId(db, id);
    const t = key ? getTitle(db, key, cfg.folders) : null;
    return t && key ? { key, t, n, file: t.files[n] ?? null } : null;
  };

  const description = (t: TitleDetail) =>
    [t.actresses.map((a) => a.name).join(', '), t.maker, t.labelName, t.release]
      .filter(Boolean)
      .join(' · ');

  /**
   * Subtitles for HereSphere, which has one list for the whole title. It opens the first one,
   * except for media named "File …" (its "multipart" setting): there media n gets subtitle n. So
   * the list starts with exactly one per part, null for a part without any; the others follow.
   */
  const titleSubtitles = (key: string, t: TitleDetail): (TitleSubtitle | null)[] => {
    const parts = t.files.map((_, n) => subtitlesFor(db, key, t, n));
    if (parts.length < 2) return parts.flat();
    if (parts.every((subs) => !subs.length)) return [];
    const first = parts.map((subs, n) => {
      const own = `${t.files[n]?.name.replace(/\.[^.]+$/, '')}.srt`.toLowerCase();
      const rank = (s: TitleSubtitle) =>
        (s.lang === 'en' ? 0 : 2) + (s.name.toLowerCase() === own ? 0 : 1);
      return [...subs].sort((a, b) => rank(a) - rank(b))[0] ?? null;
    });
    const used = new Set(first.map((s) => s?.i));
    const others = parts.flat().filter((s) => !used.has(s.i) && used.add(s.i));
    return [...first, ...others];
  };

  /** Seconds of every part, by title id, in play order. */
  const partLengths = () => {
    const out = new Map<string, number[]>();
    const rows = db
      .prepare('SELECT title_key k, duration_s d FROM files ORDER BY title_key, part, rel')
      .all() as { k: string; d: number | null }[];
    for (const r of rows) {
      const id = titleId(r.k);
      out.set(id, [...(out.get(id) ?? []), r.d ?? 0]);
    }
    return out;
  };

  // ── HereSphere ───────────────────────────────────────────────────────────────────────────

  const hsLibrary = async (c: Context) => {
    c.header('HereSphere-JSON-Version', '1');
    if (c.req.method === 'HEAD') return c.body(null, 200);
    const ok = await login(c);
    if (ok !== 'ok') {
      const name = ok === 'missing' ? 'Login Required' : 'Login Failed';
      return c.json({ access: ok === 'missing' ? 0 : -1, library: [{ name, list: [] }] });
    }
    seen(c, 'HereSphere');
    return c.json({
      access: 1,
      library: groups().map((g) => ({
        name: g.name,
        list: g.items.map((t) => link(c, 'heresphere/v', t.id)),
      })),
    });
  };
  // Typed by hand on a headset keyboard, which likes capitals.
  const typed = ['/heresphere', '/HereSphere', '/Heresphere', '/hereSphere', '/HERESPHERE'];
  app.on(['GET', 'POST'], typed, hsLibrary);
  const help = (c: Context) =>
    c.html(
      HELP(base(c), { phones: settings()?.phones === true, headset: settings()?.enabled === true }),
      200,
      {
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      },
    );
  app.get('/headset', help);
  app.get('/', async (c, next) => {
    if (settings()?.enabled && c.req.header('heresphere-json-version')) return hsLibrary(c);
    if (!settings()?.phones) return help(c);
    await next(); // the web app
    return undefined;
  });

  /** One title. Its parts are the choices under "media" in HereSphere's player. */
  app.on(['GET', 'POST'], '/heresphere/v/:id', (c) => {
    c.header('HereSphere-JSON-Version', '1');
    const hit = lookup(c, 'heresphere/v');
    if (!hit?.file) return c.json({ access: -1 }, 404);
    const { key, t, file } = hit;
    const many = t.files.length > 1;
    seen(c, 'HereSphere');
    const f = vrFormat(file.name, file.width, file.height);
    const tags = [
      ...t.actresses.map((a) => `Actress:${a.name}`),
      ...(t.maker ? [`Studio:${t.maker}`] : []),
      ...(t.labelName ? [`Label:${t.labelName}`] : []),
      ...t.genres.map((g) => `Category:${g}`),
      `Shelf:${shelfName(t.shelf)}`,
    ];
    return c.json({
      access: 1,
      title: entryText(t, null),
      description: description(t),
      thumbnailImage: link(c, 'thumb', t.id),
      dateReleased: t.release ?? '',
      dateAdded: new Date(t.added).toISOString().slice(0, 10),
      duration: Math.round(t.duration * 1000),
      isFavorite: false,
      projection: f.projection,
      stereo: f.stereo,
      fov: f.fov,
      lens: f.lens,
      media: t.files.map((p, n) => ({
        // "File" must come first: see titleSubtitles.
        name: many
          ? `File ${n + 1} of ${t.files.length}${p.duration ? ` · ${Math.round(p.duration / 60)} min` : ''}`
          : `${p.height ?? ''}p ${p.vcodec ?? ''}`.trim(),
        sources: [
          {
            resolution: p.height ?? 0,
            height: p.height ?? 0,
            width: p.width ?? 0,
            size: p.size,
            url: link(c, 'media', t.id, n),
          },
        ],
      })),
      // HereSphere reads the format from the end of the name.
      subtitles: titleSubtitles(key, t).map((s, n) =>
        s
          ? {
              name: many && s.owner !== undefined ? `File ${s.owner + 1} · ${s.name}` : s.name,
              language: LANGUAGES[s.lang] ?? '',
              url: link(c, 'subs', t.id, s.i),
            }
          : { name: `File ${n + 1} · none.srt`, language: '', url: link(c, 'nosubs', t.id) },
      ),
      tags: tags.map((name) => ({ name })),
      writeFavorite: false,
      writeRating: false,
      writeTags: false,
      writeHSP: false,
    });
  });

  // ── DeoVR ────────────────────────────────────────────────────────────────────────────────

  app.on(['GET', 'POST'], '/deovr', async (c) => {
    const ok = await login(c);
    if (ok !== 'ok') return c.json({ scenes: [], authorized: ok === 'missing' ? '0' : '-1' });
    seen(c, 'DeoVR');
    const lengths = partLengths();
    return c.json({
      authorized: '1',
      scenes: groups().map((g) => ({
        name: g.name,
        // DeoVR has no way to choose a part, so there each part is an entry.
        list: g.items.flatMap((t) =>
          Array.from({ length: t.parts }, (_, n) => ({
            title: entryText(t, n),
            videoLength: Math.round(lengths.get(t.id)?.[n] ?? 0),
            thumbnailUrl: link(c, 'thumb', t.id),
            video_url: link(c, 'deovr/v', t.id, n),
          })),
        ),
      })),
    });
  });

  app.on(['GET', 'POST'], '/deovr/v/:id/:n', (c) => {
    const hit = lookup(c, 'deovr/v');
    if (!hit?.file) return c.json({ authorized: -1 }, 404);
    const { t, n, file } = hit;
    seen(c, 'DeoVR');
    const f = vrFormat(file.name, file.width, file.height);
    return c.json({
      id: numericId(`${t.id}/${n}`),
      title: entryText(t, n),
      authorized: 1,
      description: description(t),
      date: Math.floor((Date.parse(t.release ?? '') || t.added) / 1000),
      isFavorite: false,
      is3d: f.stereo !== 'mono',
      ...deoFormat(f),
      thumbnailUrl: link(c, 'thumb', t.id),
      videoLength: Math.round(file.duration ?? 0),
      encodings: [
        {
          name: file.vcodec ?? 'video',
          videoSources: [
            {
              resolution: file.height ?? 0,
              height: file.height ?? 0,
              width: file.width ?? 0,
              size: file.size,
              url: link(c, 'media', t.id, n),
            },
          ],
        },
      ],
      timeStamps: [],
      actors: t.actresses.map((a) => ({ id: a.id, name: a.name })),
      fullVideoReady: true,
      fullAccess: true,
    });
  });

  // ── Files ────────────────────────────────────────────────────────────────────────────────

  /** One part of a title, read-only, with byte ranges so the player can seek. */
  app.get('/media/:id/:n', async (c) => {
    const hit = lookup(c, 'media');
    const path = hit?.file ? partPaths(db, hit.key)[hit.n] : undefined;
    if (!hit?.file || !path) return c.text('Not found', 404);
    const ua = c.req.header('user-agent') ?? '';
    seen(c, /deovr/i.test(ua) ? 'DeoVR' : /heresphere/i.test(ua) ? 'HereSphere' : 'Headset');
    return sendVideo(c, src, path, deps.awake);
  });

  /** Cover for the headset's list: the jacket, or a preview picture as JPEG. */
  app.get('/thumb/:id', async (c) => {
    const hit = lookup(c, 'thumb');
    if (!hit) return c.text('Not found', 404);
    const fromUrl = (u: string | null | undefined) =>
      u?.startsWith('/img/')
        ? u
            .slice(5)
            .split('?')[0]
            ?.split('/')
            .map((s) => decodeURIComponent(s))
            .join('/')
        : undefined;
    const rel = fromUrl(hit.t.jacket) ?? fromUrl(hit.t.cover?.small);
    if (!rel) return c.text('Not found', 404);
    let body = thumbs.get(rel) ?? (await storage.readCacheImage(rel));
    if (!body) return c.text('Not found', 404);
    if (!rel.endsWith('.jpg') && !thumbs.has(rel)) {
      body = await sharp(body).jpeg({ quality: 85 }).toBuffer();
      thumbs.set(rel, body);
      for (const old of [...thumbs.keys()].slice(0, -300)) thumbs.delete(old);
    }
    return c.body(new Uint8Array(body), 200, {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, max-age=86400',
    });
  });

  app.get('/nosubs/:id', (c) =>
    lookup(c, 'nosubs')
      ? c.body(NO_SUBS, 200, { 'Content-Type': SUB_TYPES['.srt'] ?? 'text/plain' })
      : c.text('Not found', 404),
  );

  app.get('/subs/:id/:n', async (c) => {
    const hit = lookup(c, 'subs');
    if (!hit) return c.text('Not found', 404);
    const row = subtitleFile(db, hit.key, hit.n);
    if (!row) return c.text('Not found', 404);
    let file: Buffer | null;
    try {
      file = await readSubtitle(src, row.path);
    } catch {
      return c.text(GONE, 410);
    }
    if (!file) return c.text('Too big', 413);
    const ext = /\.[^.]+$/.exec(row.rel.toLowerCase())?.[0] ?? '';
    return c.body(new Uint8Array(file), 200, {
      'Content-Type': SUB_TYPES[ext] ?? 'text/plain',
      'Cache-Control': 'private, max-age=3600',
    });
  });

  const remote = createRemoteApp(deps, {
    tryPin,
    ipOf,
    seen,
    takeCode: (code) => codes.take(code),
  });
  app.all('*', (c) =>
    settings()?.phones || c.req.path.startsWith('/api/')
      ? remote.fetch(c.req.raw, c.env)
      : c.text('Not found', 404),
  );
  app.onError((err, c) => {
    console.error(err);
    return c.text('Something went wrong', 500);
  });
  return app;
}

/** Starts and stops the headset server as the setting changes. */
export class HeadsetServer {
  readonly app: HeadsetApp;
  private server: ServerType | null = null;
  private port: number;
  private error: string | null = null;
  private seen: HeadsetSeen | null = null;
  private wrong: HeadsetFailures | null = null;
  private readonly codes = new SignInCodes();
  private codesFor: string | undefined;
  private applying: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly deps: HeadsetDeps,
    private readonly hostname = '0.0.0.0',
  ) {
    this.port = deps.cfg.headsetPort ?? DEFAULT_HEADSET_PORT;
    const events: HeadsetEvents = {
      seen: (s) => {
        this.seen = s;
        this.wrong = null;
      },
      wrongPin: (f) => {
        this.wrong = f;
      },
    };
    this.app = createHeadsetApp(deps, events, this.codes);
  }

  /** Brings the server in line with the setting. */
  apply(): Promise<void> {
    // One failed step must not stop the next ones.
    this.applying = this.applying
      .catch(() => undefined)
      .then(() => {
        if (this.closed) return this.stop();
        const h = this.deps.cfg.headset;
        // A code from before a new PIN, or from before phones were switched off, is worth nothing.
        if (h?.secret !== this.codesFor || !h?.phones) this.codes.clear();
        this.codesFor = h?.secret;
        return h?.enabled || h?.phones ? this.start() : this.stop();
      });
    return this.applying;
  }

  /** The code that signs a phone in, or null while that isn't possible. */
  code(): SignInCode | null {
    const [ip] = lanAddresses();
    if (!this.server || !this.deps.cfg.headset?.phones || !ip) return null;
    return this.codes.current(`http://${ip}:${this.port}`);
  }

  private start(): Promise<void> {
    if (this.server) return Promise.resolve();
    const port = this.deps.cfg.headsetPort ?? DEFAULT_HEADSET_PORT;
    const failed = (err: NodeJS.ErrnoException) =>
      err.code === 'EADDRINUSE'
        ? `Port ${port} is already used by another program.`
        : `Couldn’t start: ${err.message}`;
    return new Promise((resolve) => {
      let server: ServerType;
      const starting = (err: NodeJS.ErrnoException) => {
        this.error = failed(err);
        server.close();
        resolve();
      };
      try {
        server = serve({ fetch: this.app.fetch, hostname: this.hostname, port }, (info) => {
          server.off('error', starting);
          // Later errors stop it: say so instead of pretending it still runs.
          server.on('error', (err: NodeJS.ErrnoException) => {
            this.error = failed(err);
            if (this.server === server) this.server = null;
            server.close();
          });
          this.port = (info as AddressInfo).port;
          this.error = null;
          this.server = server;
          resolve();
        });
      } catch (err) {
        this.error = failed(err as NodeJS.ErrnoException);
        resolve();
        return;
      }
      server.once('error', starting);
    });
  }

  /** For good. A server that is just starting is waited for: nobody else could stop it any more. */
  close(): Promise<void> {
    this.closed = true;
    return this.apply();
  }

  private stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
    });
  }

  state(): HeadsetState {
    const h = this.deps.cfg.headset;
    return {
      enabled: !!h?.enabled,
      phones: !!h?.phones,
      running: !!this.server,
      error: (h?.enabled || h?.phones) && !this.server ? this.error : null,
      port: this.port,
      addresses: lanAddresses().map((ip) => `http://${ip}:${this.port}`),
      pin: h?.pin ?? null,
      lastSeen: this.seen,
      wrongPin: this.wrong,
      lockedUntil: this.app.lockedUntil(),
    };
  }
}
