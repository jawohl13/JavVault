/**
 * JavVault for phones and tablets: the web app, served by the server on the home network (see
 * headset.ts, which checks the home address and the Host of every request before this).
 *
 * This is a list of what is allowed, not the app of the PC with parts switched off: signing in,
 * looking, and watching. Answers are put together field by field, so folders, file names and
 * whatever is added to the app later don't end up on the network by accident.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { type Context, Hono, type Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { encode } from 'uqr';
import type { DB } from '../db/db.js';
import {
  getTitle,
  keyForId,
  libraryRevision,
  listTitles,
  type PartDetail,
  partPaths,
  type TitleCard,
  type TitleDetail,
} from '../db/library-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import type { AppConfig } from '../fs/config.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import type { StaticDir } from '../fs/static-dir.js';
import { detectLayout } from '../media/ffmpeg-frame.js';
import type { KeepAwake } from '../media/keep-awake.js';
import type { FetchLike } from '../scrape/images.js';
import { body, CSP, imageRoutes, servePages } from './app.js';
import { parseCues, readSubtitle, sendVideo, subtitleFile, subtitlesFor } from './media.js';
import { same } from './secrets.js';

export type PinResult =
  | { ok: true }
  /** `left`: tries before this device has to wait; `until`: when it may try again. */
  | { ok: false; left: number; until: number | null };

export interface RemoteDeps {
  cfg: AppConfig;
  db: DB;
  src: ReadonlySource;
  storage: AppStorage;
  web?: StaticDir | undefined;
  fetchImpl?: FetchLike | undefined;
  awake?: KeepAwake | undefined;
}

export interface RemoteAccess {
  /** Checks a PIN, counting wrong ones. */
  tryPin: (ip: string, pin: string) => PinResult;
  ipOf: (c: Context) => string | undefined;
  /** Uses up a code from the PC's screen. */
  takeCode: (code: string) => boolean;
  seen: (c: Context, app: string) => void;
}

/** What a phone needs to play one part. */
export interface WatchPart {
  url: string;
  /** For another app on the phone, which isn't signed in: works for some hours. */
  link: string;
  layout: 'sbs' | 'ou' | 'flat';
  subtitles: { url: string; label: string; lang: string }[];
}

export interface SessionInfo {
  signedIn: boolean;
}

/** Why signing in failed. */
export interface SignInProblem {
  error: string;
  problem: 'pin' | 'wait' | 'code';
  left?: number;
  /** How long to wait, in ms. Not a time: the clock of the phone can be wrong. */
  wait?: number;
}

/** "SAVR-271-2.mp4": what another app shows. Never the real file name. */
const linkName = (t: TitleDetail, n: number) =>
  encodeURIComponent(t.dvdId ?? 'video') +
  (t.files.length > 1 ? `-${n + 1}` : '') +
  (/\.[a-z0-9]{2,4}$/i.exec(t.files[n]?.name ?? '')?.[0].toLowerCase() ?? '.mp4');

const SESSION = 'jv_session';
const DISCREET = 'jv_discreet';
/** The longest browsers allow. */
const COOKIE_LIFE = 400 * 24 * 3600;
const LINK_LIFE = 6 * 3600_000;
export const PHONES_OFF = 'Phones and tablets are switched off on the PC.';

/** What to call a device in Settings. */
export function deviceName(ua: string): string {
  if (/oculusbrowser|quest/i.test(ua)) return 'Quest browser';
  if (/iphone|ipod/i.test(ua)) return 'iPhone';
  if (/ipad/i.test(ua)) return 'iPad';
  if (/android/i.test(ua)) return /mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
  if (/macintosh/i.test(ua)) return 'iPad or Mac'; // an iPad says it is a Mac
  return 'Browser';
}

const card = (t: TitleCard): TitleCard => ({
  id: t.id,
  dvdId: t.dvdId,
  label: t.label,
  number: t.number,
  title: t.title,
  titleJa: t.titleJa,
  maker: t.maker,
  labelName: t.labelName,
  series: t.series,
  shelf: t.shelf,
  genres: t.genres,
  actresses: t.actresses,
  release: t.release,
  added: t.added,
  parts: t.parts,
  size: t.size,
  duration: t.duration,
  width: t.width,
  srt: t.srt,
  // Making subtitles is for the PC.
  noEnglish: 0,
  noEnglishSeconds: 0,
  subs: null,
  subsAllowed: false,
  // How far the PC got with its details is the PC's business.
  status: 'scraped',
  vr: t.vr,
  cover: t.cover,
  color: t.color,
  scrub: t.scrub,
});

const part = (f: PartDetail, i: number): PartDetail => ({
  id: String(i),
  part: f.part,
  // The kind of file matters for playing it, its name doesn't.
  name: `Part ${i + 1}${/\.[a-z0-9]{2,4}$/i.exec(f.name)?.[0].toLowerCase() ?? ''}`,
  size: f.size,
  duration: f.duration,
  width: f.width,
  height: f.height,
  fps: f.fps,
  vcodec: f.vcodec,
  acodec: f.acodec,
  bitrate: f.bitrate,
  layout: f.layout,
  framesStatus: f.framesStatus,
  framesError: null,
  english: null,
  frames: f.frames,
});

const detail = (t: TitleDetail): TitleDetail => ({
  ...card(t),
  directors: t.directors,
  folders: [],
  subtitles: [],
  files: t.files.map(part),
  gallery: t.gallery,
  source: null,
  scrapedAt: t.scrapedAt,
  jacket: t.jacket,
  conflict: null,
  customCover: false,
  vrReason: t.vrReason,
});

const LANGUAGES: Record<string, string> = { en: 'English', ja: 'Japanese' };

/** "English", "Japanese", and "English 2" for a second one. */
function languageNames(langs: string[]): string[] {
  const times = new Map<string, number>();
  return langs.map((lang) => {
    const name = LANGUAGES[lang] ?? 'Subtitles';
    const n = (times.get(name) ?? 0) + 1;
    times.set(name, n);
    return n === 1 ? name : `${name} ${n}`;
  });
}

const HEAD = `<link rel="apple-touch-icon" href="/icon-180.png" />
    <link rel="manifest" href="/library.webmanifest" />
    <meta name="apple-mobile-web-app-title" content="Library" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black" />
    <meta name="theme-color" content="#110f0d" />
  </head>`;

/** The app shell, marked so the web app knows where it runs before it draws anything. */
const phoneShell = (html: string, discreet: boolean) =>
  html
    .replace(
      '<html lang="en"',
      `<html lang="en" data-remote${discreet ? ' data-discreet data-discreet-kept' : ''}`,
    )
    .replace(
      'initial-scale=1"',
      'initial-scale=1, viewport-fit=cover, interactive-widget=resizes-visual"',
    )
    .replace('</head>', HEAD);

export function createRemoteApp(deps: RemoteDeps, access: RemoteAccess): Hono {
  const { cfg, db, src, storage } = deps;
  const app = new Hono();
  const mac = (what: string) =>
    createHmac('sha256', cfg.headset?.secret ?? '')
      .update(what)
      .digest('base64url');
  const device = (c: Context) => deviceName(c.req.header('user-agent') ?? '');

  // ── Signing in ───────────────────────────────────────────────────────────────────────────

  /** Those that signed out: a copy of their cookie is worth nothing. */
  const ended = db.prepare('SELECT 1 FROM ended_sessions WHERE id = ?');
  const end = db.prepare('INSERT OR IGNORE INTO ended_sessions (id) VALUES (?)');
  /** Signed with the key that changes with the PIN, so a new PIN ends every session. */
  const sessionOf = (c: Context): string | null => {
    const [id, sig] = (getCookie(c, SESSION) ?? '').split('.');
    const ok = !!cfg.headset?.secret && !!id && !!sig && same(sig, mac(`session/${id}`));
    return ok && !ended.get(id) ? id : null;
  };
  const signedIn = (c: Context) => sessionOf(c) !== null;
  const cookie = {
    path: '/',
    httpOnly: true,
    sameSite: 'Strict',
    maxAge: COOKIE_LIFE,
  } as const;

  app.use('/api/*', async (c, next) => {
    if (!cfg.headset?.phones) return c.json({ error: PHONES_OFF }, 403);
    // Another site can't send this header, so it can't sign a phone in or out.
    if (c.req.method === 'POST' && c.req.header('x-jav-vr') !== '1') {
      return c.json({ error: 'Missing x-jav-vr header' }, 403);
    }
    await next();
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
    return undefined;
  });

  app.get('/api/session', (c) => c.json({ signedIn: signedIn(c) } satisfies SessionInfo));

  /** { pin } or { code } */
  app.post('/api/session', async (c) => {
    const b = await body(c);
    const refuse = (p: SignInProblem) => c.json(p, 401);
    if (typeof b.code === 'string') {
      if (!access.takeCode(b.code)) {
        return refuse({
          error: 'That code was already used or is too old. Scan the new one, or type the PIN.',
          problem: 'code',
        });
      }
    } else {
      const r = access.tryPin(access.ipOf(c) ?? '', String(b.pin ?? ''));
      if (!r.ok) {
        return refuse(
          r.until
            ? { error: 'Too many wrong PINs.', problem: 'wait', wait: r.until - Date.now() }
            : { error: 'That PIN isn’t right.', problem: 'pin', left: r.left },
        );
      }
    }
    const id = randomBytes(16).toString('base64url');
    setCookie(c, SESSION, `${id}.${mac(`session/${id}`)}`, cookie);
    access.seen(c, device(c));
    return c.json({ signedIn: true } satisfies SessionInfo);
  });

  app.post('/api/session/end', (c) => {
    const id = sessionOf(c);
    if (id) end.run(id);
    deleteCookie(c, SESSION, { path: '/' });
    deleteCookie(c, DISCREET, { path: '/' });
    return c.json({ signedIn: false } satisfies SessionInfo);
  });

  // ── Videos: with the cookie, or with a link made for one part ────────────────────────────

  const linkSignature = (id: string, n: number, until: number) => mac(`watch/${id}/${n}/${until}`);
  const hasLink = (c: Context, id: string, n: number) => {
    const until = Number(c.req.query('e'));
    const s = c.req.query('s');
    return (
      !!cfg.headset?.secret && until > Date.now() && !!s && same(s, linkSignature(id, n, until))
    );
  };

  // The name at the end changes nothing: other apps tell by it that this is a video.
  app.on(
    'GET',
    ['/api/video/:id/:n{[0-9]{1,5}}', '/api/video/:id/:n{[0-9]{1,5}}/:name'],
    async (c) => {
      const id = c.req.param('id') ?? '';
      const n = Number(c.req.param('n'));
      if (!signedIn(c) && !hasLink(c, id, n)) return c.json({ error: 'Sign in first' }, 401);
      const key = keyForId(db, id);
      const path = key ? partPaths(db, key)[n] : undefined;
      return path ? sendVideo(c, src, path, deps.awake) : c.json({ error: 'Not found' }, 404);
    },
  );

  // ── Everything below needs the cookie ────────────────────────────────────────────────────

  const guard = async (c: Context, next: Next) => {
    if (!cfg.headset?.phones) return c.json({ error: PHONES_OFF }, 403);
    if (!signedIn(c)) return c.json({ error: 'Sign in first' }, 401);
    await next();
    return undefined;
  };
  app.use('/api/*', guard);
  app.use('/img/*', guard);

  app.get('/api/status', (c) => c.json({ revision: libraryRevision(db, cfg.folders) }));

  app.get('/api/titles', (c) => {
    access.seen(c, device(c));
    return c.json({ titles: listTitles(db, cfg.folders).map(card) });
  });

  const find = (c: Context) => {
    const key = keyForId(db, c.req.param('id') ?? '');
    const t = key ? getTitle(db, key, cfg.folders) : null;
    return key && t ? { key, t } : null;
  };

  app.get('/api/titles/:id', (c) => {
    const hit = find(c);
    return hit ? c.json(detail(hit.t)) : c.json({ error: 'Title not found' }, 404);
  });

  app.get('/api/titles/:id/watch', (c) => {
    const hit = find(c);
    if (!hit) return c.json({ error: 'Title not found' }, 404);
    const { key, t } = hit;
    const until = Date.now() + LINK_LIFE;
    const id = encodeURIComponent(t.id);
    const parts = t.files.map((f, n): WatchPart => {
      const url = `/api/video/${id}/${n}`;
      const subs = subtitlesFor(db, key, t, n).filter((s) => /\.(srt|vtt)$/i.test(s.name));
      const names = languageNames(subs.map((s) => s.lang));
      return {
        url,
        link: `${url}/${linkName(t, n)}?e=${until}&s=${linkSignature(t.id, n, until)}`,
        layout:
          (f.layout as WatchPart['layout'] | null) ??
          detectLayout(f.width ?? 0, f.height ?? 0, f.name),
        subtitles: subs.map((s, i) => ({
          url: `/api/subtitles/${id}/${s.i}`,
          label: names[i] ?? '',
          lang: s.lang,
        })),
      };
    });
    return c.json({ parts });
  });

  /** The lines of a subtitle file. */
  app.get('/api/subtitles/:id/:n{[0-9]{1,5}}', async (c) => {
    const key = keyForId(db, c.req.param('id'));
    const row = key ? subtitleFile(db, key, Number(c.req.param('n'))) : undefined;
    if (!row) return c.json({ error: 'Not found' }, 404);
    try {
      const file = await readSubtitle(src, row.path);
      return file
        ? c.json({ cues: parseCues(file) })
        : c.json({ error: 'These subtitles are too big.' }, 413);
    } catch {
      return c.json({ error: 'These subtitles aren’t there any more.' }, 410);
    }
  });

  /**
   * { on }: whether pictures are blurred. Kept in a cookie as well: Safari can empty a page's own
   * storage after a week, and the blur must not turn itself off.
   */
  app.post('/api/discreet', async (c) => {
    if ((await body(c)).on === true) setCookie(c, DISCREET, '1', cookie);
    else deleteCookie(c, DISCREET, { path: '/' });
    return c.json({ ok: true });
  });

  imageRoutes(app, { db, storage, fetchImpl: deps.fetchImpl });
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  // ── The web app itself: nothing private in it ────────────────────────────────────────────

  app.use('*', async (c, next) => {
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
  });
  servePages(app, deps.web, (html, c) => phoneShell(html, getCookie(c, DISCREET) === '1'));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'Something went wrong on the PC.' }, 500);
  });
  return app;
}

// ── The code on the PC's screen ─────────────────────────────────────────────────────────────

const CODE_LIFE = 10 * 60_000;

/** A QR code: dark squares as an SVG path, `size` squares across, without its white edge. */
export interface SignInCode {
  /** The link in it. */
  url: string;
  path: string;
  size: number;
}

/** One-use codes that sign a phone in. Only in memory, and replaced while they are shown. */
export class SignInCodes {
  private readonly codes = new Map<string, number>();

  /** The code to show now: a new one when the last one was used, or is half way its life. */
  current(address: string): SignInCode {
    const now = Date.now();
    for (const [old, until] of this.codes) if (until <= now) this.codes.delete(old);
    let [code, until] = [...this.codes].at(-1) ?? ['', 0];
    if (until - now < CODE_LIFE / 2) {
      code = randomBytes(16).toString('base64url');
      until = now + CODE_LIFE;
      this.codes.set(code, until);
    }
    // After the #: that part of a link isn't sent by whatever only looks at it.
    const url = `${address}/#k=${code}`;
    const { data, size } = encode(url, { border: 0, ecc: 'M' });
    const path = data
      .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
      .join('');
    return { url, path, size };
  }

  take(code: string): boolean {
    const until = this.codes.get(code) ?? 0;
    this.codes.delete(code);
    return until > Date.now();
  }

  clear(): void {
    this.codes.clear();
  }
}
