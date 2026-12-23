/** What is different when the app runs on a phone or tablet (served by server/remote.ts). */
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router';
import type { PartDetail, WatchPart } from '../api/types';
import { resolution } from './format';
import { useMediaQuery } from './hooks';
import { isRemote } from './session';

/** 'pc' is the app on the PC, at any width. 'short' is a phone held sideways. */
export type Layout = 'pc' | 'phone' | 'short' | 'tablet' | 'wide';

export function useLayout(): Layout {
  const short = useMediaQuery('(max-height: 499px)');
  const phone = useMediaQuery('(max-width: 639px)');
  const wide = useMediaQuery('(min-width: 1024px)');
  if (!isRemote()) return 'pc';
  return short ? 'short' : phone ? 'phone' : wide ? 'wide' : 'tablet';
}

/** Phones, either way up: one column of controls and small covers. */
export const isSmall = (l: Layout): boolean => l === 'phone' || l === 'short';

export interface NavState {
  fromGrid?: boolean;
  /** Panels open on top of the page, the last one on top. */
  layers?: string[];
}

/**
 * Panels as entries in the browser's history, so the phone's Back gesture closes the top one
 * instead of leaving the page.
 */
export function useLayers() {
  const { pathname, search, state, key } = useLocation();
  const navigate = useNavigate();
  const now = state as NavState | null;
  const layers = now?.layers ?? [];
  // Going back takes a moment; a second tap must not go back twice.
  const closing = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new history entry re-arms Close
  useEffect(() => {
    closing.current = false;
  }, [key]);
  return {
    layers,
    top: layers.at(-1) ?? null,
    has: (name: string) => layers.includes(name),
    open: (name: string) =>
      navigate({ pathname, search }, { state: { ...now, layers: [...layers, name] } }),
    close: () => {
      if (closing.current || layers.length === 0) return;
      closing.current = true;
      navigate(-1);
    },
  };
}

/** Filters chosen inside a panel stay when Back closes it. */
export function useKeepSearch(): void {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const type = useNavigationType();
  const depth = (state as NavState | null)?.layers?.length ?? 0;
  const last = useRef({ depth, pathname, search });
  useEffect(() => {
    const was = last.current;
    last.current = { depth, pathname, search };
    if (type !== 'POP' || was.depth <= depth) return;
    if (was.pathname !== pathname || was.search === search) return;
    last.current.search = was.search;
    navigate({ pathname, search: was.search }, { replace: true, state });
  }, [depth, pathname, search, state, type, navigate]);
}

/** Blurs everything while the page isn't on screen, for the picture in the app switcher. */
export function useAway(): void {
  useEffect(() => {
    const el = document.documentElement;
    const update = () => el.toggleAttribute('data-away', document.visibilityState === 'hidden');
    const leave = () => el.setAttribute('data-away', '');
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', update);
      el.removeAttribute('data-away');
    };
  }, []);
}

// ── Remembered on this phone ────────────────────────────────────────────────────────────────

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // full or blocked: then it isn't remembered
  }
}

/** Where a title was left. */
export interface Place {
  part: number;
  t: number;
  at: number;
}
const PLACES = 'jav-vr-places';
const VIEWS = 'jav-vr-views';
const CANT = 'jav-vr-cant-play';
const SUBS = 'jav-vr-subtitles';

export const placeOf = (id: string): Place | null =>
  read<Record<string, Place>>(PLACES, {})[id] ?? null;

/** The first half minute doesn't count, and the last two minutes count as finished. */
export function savePlace(
  id: string,
  part: number,
  t: number,
  duration: number,
  /** There is a part after this one: that is where a finished one goes on. */
  more = false,
): void {
  const all = read<Record<string, Place>>(PLACES, {});
  const { [id]: old, ...rest } = all;
  if (t < 30) return;
  const finished = duration > 0 && t > duration - Math.min(120, duration * 0.1);
  // Finishing a part only ends the title's place when that was the part it was in.
  if (finished && old && old.part !== part) return;
  const place = finished ? (more ? { part: part + 1, t: 0 } : null) : { part, t: Math.floor(t) };
  const kept = Object.entries(rest).sort((a, b) => b[1].at - a[1].at);
  write(
    PLACES,
    Object.fromEntries([
      ...(place ? [[id, { ...place, at: Date.now() }]] : []),
      ...kept.slice(0, 199),
    ]),
  );
}

export type View = 'whole' | 'fill';
export const viewFor = (way: 'upright' | 'sideways'): View =>
  read<Record<string, View>>(VIEWS, {})[way] ?? (way === 'upright' ? 'whole' : 'fill');
export const saveView = (way: 'upright' | 'sideways', view: View): void =>
  write(VIEWS, { ...read<Record<string, View>>(VIEWS, {}), [way]: view });

type Subtitles = WatchPart['subtitles'][number];
/** The subtitles chosen last. */
export type SubtitleChoice = Pick<Subtitles, 'label' | 'lang'>;

/** Null: off. */
export function subtitleChoice(): SubtitleChoice | null {
  const saved = read<SubtitleChoice | string | null>(SUBS, null);
  // It used to be only the name.
  return typeof saved === 'string' ? { label: saved, lang: '' } : saved;
}
export const saveSubtitleChoice = (choice: SubtitleChoice | null): void =>
  write(SUBS, choice && { label: choice.label, lang: choice.lang });

/** The subtitles of a video that fit the choice: "English 2" if it has that, or else any English. */
export function pickSubtitles(
  all: readonly Subtitles[],
  choice: SubtitleChoice | null,
): Subtitles | null {
  if (!choice) return null;
  return (
    all.find((s) => s.label === choice.label) ??
    all.find((s) => s.lang === choice.lang) ??
    // Chosen when nobody knew the language yet.
    (/^Subtitles/.test(choice.label) ? all.find((s) => s.lang === 'en') : undefined) ??
    null
  );
}

/** After signing out nothing of the user's stays behind on the phone. */
export function forgetPhone(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('jav-vr-')) localStorage.removeItem(key);
    }
  } catch {
    // blocked: then there was nothing either
  }
}

// ── Can this phone play it? ─────────────────────────────────────────────────────────────────

/** Videos of one kind either all play on a phone or none do. */
const kindOf = (f: PartDetail) => `${f.vcodec} ${resolution(f.width ?? 0)}`;
export const rememberPlays = (f: PartDetail, plays: boolean): void => {
  const all = read<string[]>(CANT, []);
  const kind = kindOf(f);
  if (plays !== all.includes(kind)) return;
  write(CANT, plays ? all.filter((k) => k !== kind) : [...all, kind]);
};

const OLD = /^(wmv\d?|vc1|mpeg[124]\w*|msmpeg4\w*|h263|rv\d+)$/;
const CODECS: Record<string, string> = {
  h264: 'video/mp4; codecs="avc1.640033"',
  hevc: 'video/mp4; codecs="hvc1.1.6.L183.B0"',
  vp9: 'video/mp4; codecs="vp09.00.61.08"',
  av1: 'video/mp4; codecs="av01.0.16M.08"',
};

/** Why a video doesn't play, in plain words. */
export function whyNot(f: PartDetail): string {
  if (/^(7|8)K$/.test(resolution(f.width ?? 0) ?? '')) {
    return `It’s ${resolution(f.width ?? 0)}. Most phone browsers can’t show that.`;
  }
  if (OLD.test(f.vcodec ?? '')) return 'It’s in an old video format that phones don’t know.';
  return 'This browser doesn’t know this kind of video.';
}

/** False when it most likely won't play. Browsers can be wrong both ways, so it never blocks. */
export async function likelyPlays(f: PartDetail): Promise<boolean> {
  if (read<string[]>(CANT, []).includes(kindOf(f))) return false;
  if (OLD.test(f.vcodec ?? '') || /\.(wmv|avi)$/.test(f.name)) return false;
  const contentType = CODECS[f.vcodec ?? ''];
  if (!contentType || !f.width || !f.height || !navigator.mediaCapabilities) return true;
  try {
    const info = await navigator.mediaCapabilities.decodingInfo({
      type: 'file',
      video: {
        contentType,
        width: f.width,
        height: f.height,
        bitrate: f.bitrate ?? 20_000_000,
        framerate: f.fps ?? 60,
      },
    });
    return info.supported;
  } catch {
    return true;
  }
}

/** The address of the video for any player. Works for some hours, without signing in. */
export const playerAddress = (part: WatchPart): string =>
  new URL(part.link, window.location.origin).href;

/** A link that opens the video in the VLC app. */
export function vlcLink(part: WatchPart, ua = navigator.userAgent): string {
  const url = new URL(part.link, window.location.origin);
  if (/android/i.test(ua)) {
    const rest = url.href.slice(url.protocol.length + 2);
    // Without a type: VLC opens links marked video/* in a way that shows the previous video again
    // when it still has one. It accepts this one because the address ends like a video file.
    return `intent://${rest}#Intent;scheme=${url.protocol.slice(0, -1)};package=org.videolan.vlc;end`;
  }
  // An iPad says it is a Mac.
  const ios =
    /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  return ios
    ? `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url.href)}`
    : `vlc://${url.href}`;
}
