import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsIn,
  ArrowsOut,
  CircleNotch,
  ClosedCaptioning,
  CornersOut,
  Pause,
  Play,
  SpeakerHigh,
  SpeakerSlash,
  X,
} from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { useNavigationType } from 'react-router';
import { api } from '../api/client';
import type { Cue, PartDetail, WatchPart } from '../api/types';
import { clock } from '../lib/format';
import { useDismiss, useMediaQuery, useTitle } from '../lib/hooks';
import {
  pickSubtitles,
  placeOf,
  playerAddress,
  rememberPlays,
  savePlace,
  saveSubtitleChoice,
  saveView,
  subtitleChoice,
  type View,
  viewFor,
  vlcLink,
  whyNot,
} from '../lib/remote';
import { useSession } from '../lib/session';
import { usePrefs } from '../lib/store';

/** Controls go away after this long while a video plays. */
const HIDE_MS = 3000;
const SKIP = 10;

type Problem =
  /** The browser doesn't know this kind of video. */
  | { kind: 'cant' }
  /** Something else, in words, that trying again may solve. */
  | { kind: 'other'; text: string };

interface Props {
  id: string;
  part: number;
  start: number | undefined;
  onPart: (part: number) => void;
  onClose: () => void;
}

/** The same for every part of a title. */
interface Sound {
  muted: boolean;
  onMuted: (muted: boolean) => void;
}

/** "12 minutes 5 seconds" */
function spoken(seconds: number): string {
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  return `${m ? `${m} minute${m === 1 ? '' : 's'} ` : ''}${s % 60} second${s % 60 === 1 ? '' : 's'}`;
}

/** Where the parts of a title are streamed from. */
export const useWatch = (id: string) =>
  useQuery({ queryKey: ['watch', id], queryFn: () => api.watch(id), staleTime: 60 * 60_000 });

/** Full-page player: one eye of a VR video, with controls of our own. */
export function Player(props: Props) {
  const { id, part, onClose } = props;
  const { data: t, error } = useTitle(id);
  const watch = useWatch(id);
  // The choice for one part counts for the next one too.
  const [muted, setMuted] = useState(usePrefs((s) => s.discreet));
  const root = useRef<HTMLElement>(null);
  // Also with every new part, whose list of parts had the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => root.current?.focus({ preventScroll: true }), [part]);
  useEffect(
    () => () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    },
    [],
  );
  const file = t?.files[part];
  const source = watch.data?.parts[part];
  const wrong = error ?? watch.error;
  const gone = !!t && !!watch.data && (!file || !source);
  return (
    <section
      ref={root}
      tabIndex={-1}
      aria-label="Player"
      data-testid="player"
      data-theme="dark" // always dark, whatever the theme
      className="fixed inset-0 z-50 bg-black text-text outline-none"
    >
      {t && file && source ? (
        // A new part is a new video: nothing of the last one is left.
        <Stage
          key={part}
          {...props}
          muted={muted}
          onMuted={setMuted}
          name={t.dvdId ?? t.title}
          file={file}
          source={source}
          parts={t.files}
        />
      ) : (
        <Notice onClose={onClose}>
          {wrong || gone ? (
            <p className="m-0">{wrong?.message ?? 'This part isn’t there any more.'}</p>
          ) : (
            <CircleNotch size={32} className="animate-spin" aria-label="Loading" />
          )}
        </Notice>
      )}
    </section>
  );
}

function Notice({
  onClose,
  focused = false,
  children,
}: {
  onClose: () => void;
  /** It came up over the controls, which can't be used now. */
  focused?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) box.current?.focus({ preventScroll: true });
  }, [focused]);
  return (
    <div
      ref={box}
      tabIndex={-1}
      data-testid="player-notice"
      className="absolute inset-0 z-20 grid place-items-center overflow-y-auto bg-[#050403] p-6 text-[#E6DDCE] outline-none"
    >
      <div className="grid max-w-100 justify-items-center gap-4 text-center">
        {children}
        <button type="button" className="player-text" onClick={onClose}>
          Back
        </button>
      </div>
    </div>
  );
}

function CantPlay({
  file,
  source,
  onRetry,
  onClose,
}: {
  file: PartDetail;
  source: WatchPart;
  onRetry: () => void;
  onClose: () => void;
}) {
  const [tried, setTried] = useState(false);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!tried) return;
    // Still here after a while: the app didn't open.
    const timer = setTimeout(() => setMissing(document.visibilityState === 'visible'), 2500);
    return () => clearTimeout(timer);
  }, [tried]);
  const address = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  /** navigator.clipboard only exists on https pages, which this isn't. */
  const copy = () => {
    address.current?.select();
    setCopied(document.execCommand('copy'));
  };
  return (
    <Notice focused onClose={onClose}>
      <div data-testid="cant-play" role="alert" className="grid gap-2">
        <h2 className="m-0 font-display text-lg font-bold">This device can’t play this video</h2>
        <p className="m-0">
          {whyNot(file)} It does play on the PC
          {source.layout === 'flat' ? '' : ' and in the headset'}.
        </p>
      </div>
      <a
        data-testid="open-vlc"
        className="btn-primary no-underline"
        href={vlcLink(source)}
        onClick={() => {
          setMissing(false);
          setTried(true);
        }}
      >
        Open in VLC
      </a>
      <p className="m-0 text-sm text-[#B5AB9B]" role="status">
        {missing
          ? 'Nothing happened? Check that VLC is installed, or use the address below.'
          : `VLC is a free player app.${source.layout === 'flat' ? '' : ' It shows both eyes, and may struggle with 8K too.'}`}
      </p>
      <details className="text-sm">
        <summary className="min-h-8 cursor-pointer content-center">Open it by hand</summary>
        <div className="mt-2 grid gap-2">
          <p className="m-0">
            Copy this address. In VLC, choose “New stream” (on Android under More) and paste it. It
            works for some hours; don’t share it.
          </p>
          <input
            ref={address}
            readOnly
            aria-label="Address of this video"
            value={playerAddress(source)}
            onFocus={(e) => e.target.select()}
            className="h-10 w-full min-w-0 rounded-md border border-current bg-transparent px-3 font-mono text-sm"
          />
          <button type="button" className="player-text" onClick={copy}>
            {copied ? 'Copied' : 'Copy address'}
          </button>
        </div>
      </details>
      <button type="button" className="player-text" onClick={onRetry}>
        Try again here
      </button>
    </Notice>
  );
}

function Stage({
  id,
  part,
  start,
  onPart,
  onClose,
  name,
  file,
  source,
  parts,
  muted,
  onMuted,
}: Props & Sound & { name: string; file: PartDetail; source: WatchPart; parts: PartDetail[] }) {
  const video = useRef<HTMLVideoElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  // Coming back to this page (a reload, or Forward) goes on where it was, without playing at once.
  const back = useNavigationType() === 'POP';
  const [from] = useState(() => {
    const place = placeOf(id);
    const saved = place?.part === part ? place.t : 0;
    return back ? saved || (start ?? 0) : (start ?? saved);
  });
  const [attempt, setAttempt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(from);
  const [length, setLength] = useState(file.duration ?? 0);
  const [shown, setShown] = useState(true);
  const [menu, setMenu] = useState<'part' | 'subs' | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [waiting, setWaiting] = useState(!back);
  const [slow, setSlow] = useState<'no' | 'a bit' | 'very'>('no');
  const [nextIn, setNextIn] = useState<number | null>(null);
  const [full, setFull] = useState(() => !!document.fullscreenElement);
  const upright = useMediaQuery('(orientation: portrait)');
  const way = upright ? 'upright' : 'sideways';
  const [views, setViews] = useState<{ upright: View; sideways: View }>(() => ({
    upright: viewFor('upright'),
    sideways: viewFor('sideways'),
  }));
  const flat = source.layout === 'flat';
  // An ordinary video has nothing worth cutting off.
  const view: View = flat ? 'whole' : views[way];
  const [size, setSize] = useState({ w: file.width ?? 16, h: file.height ?? 9 });
  const eye =
    source.layout === 'sbs'
      ? size.w / 2 / size.h
      : source.layout === 'ou'
        ? size.w / (size.h / 2)
        : size.w / size.h;

  const [choice, setChoice] = useState(subtitleChoice);
  const subs = pickSubtitles(source.subtitles, choice);
  const cues = useQuery({
    queryKey: ['cues', subs?.url],
    queryFn: () => api.cues(subs?.url ?? ''),
    enabled: !!subs,
  });
  const line = subs
    ? (cues.data ?? [])
        .filter((c: Cue) => time >= c[0] && time < c[1])
        .map((c) => c[2])
        .join('\n')
    : '';

  useDismiss(menuBox, menu !== null, () => setMenu(null));

  const play = async () => {
    setNextIn(null);
    // Never sound from a phone that is locked or in a pocket.
    if (document.visibilityState === 'hidden') {
      setWaiting(false);
      return;
    }
    const v = video.current;
    if (!v) return;
    setWaiting(true);
    try {
      await v.play();
    } catch (err) {
      // The browser wants a tap first: the big button is there. Real problems come as `error`.
      if ((err as Error).name === 'NotAllowedError') setWaiting(false);
    }
  };
  const toggle = () => {
    if (video.current?.paused) void play();
    else video.current?.pause();
  };
  const seek = (to: number) => {
    const v = video.current;
    if (!v) return;
    const end = Number.isFinite(v.duration) ? v.duration : length;
    v.currentTime = Math.max(0, Math.min(to, Math.max(0, end - 0.5)));
    setTime(v.currentTime);
    setNextIn(null);
  };
  const hasNext = part + 1 < parts.length;
  const remember = useEffectEvent(() => {
    const v = video.current;
    if (v && v.currentTime > 0) savePlace(id, part, v.currentTime, v.duration || length, hasNext);
  });

  // Play begins inside the tap that opened this: the title page already loaded the addresses.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per attempt
  useEffect(() => {
    if (!back || attempt > 0) void play();
  }, [attempt]);

  // The place is kept every ten seconds, and whenever the page may go away.
  useEffect(() => {
    const timer = setInterval(() => remember(), 10_000);
    const hide = () => {
      if (document.visibilityState !== 'hidden') return;
      video.current?.pause();
      setNextIn(null);
      remember();
    };
    const leave = () => remember();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
    };
  }, []);
  const more = useEffectEvent(() => hasNext);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every attempt has its own element
  useEffect(() => {
    const v = video.current;
    return () => {
      if (v && v.currentTime > 0) savePlace(id, part, v.currentTime, v.duration || 0, more());
      // Stops the download at once, also on phones that keep the element around.
      v?.pause();
      v?.removeAttribute('src');
      v?.load();
    };
  }, [id, part, attempt]);

  // Nothing about the video on the lock screen.
  useEffect(() => {
    const media = navigator.mediaSession;
    if (!media || typeof MediaMetadata === 'undefined') return;
    media.metadata = new MediaMetadata({ title: 'Video' });
    return () => {
      media.metadata = null;
    };
  }, []);

  // Controls hide while playing, never from under a finger, a menu or the keyboard.
  const [touched, setTouched] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every touch starts the wait again
  useEffect(() => {
    if (!shown || !playing || menu) return;
    const timer = setTimeout(() => {
      if (root.current?.querySelector(':focus-visible')) return;
      setShown(false);
    }, HIDE_MS);
    return () => clearTimeout(timer);
  }, [shown, playing, menu, touched]);
  const wake = () => {
    setShown(true);
    setTouched((n) => n + 1);
  };

  // Loading: a spinner after a second, words after eight.
  useEffect(() => {
    if (!waiting) {
      setSlow('no');
      return;
    }
    const bit = setTimeout(() => setSlow('a bit'), 1000);
    const very = setTimeout(() => setSlow('very'), 8000);
    return () => {
      clearTimeout(bit);
      clearTimeout(very);
    };
  }, [waiting]);

  const cant = () => {
    rememberPlays(file, false);
    video.current?.pause();
    setProblem({ kind: 'cant' });
  };

  /** The browser only says "no source": ask the PC whether that is the video or something else. */
  const failed = async () => {
    remember();
    const code = video.current?.error?.code;
    if (code === MediaError.MEDIA_ERR_ABORTED) return;
    const res = await fetch(source.url, { headers: { Range: 'bytes=0-0' } }).catch(() => null);
    if (!res) {
      setProblem({
        kind: 'other',
        text: 'Can’t reach the PC. Is it on, and is this device on your home Wi-Fi?',
      });
    } else if (res.status === 401) {
      useSession.setState({ signedIn: false, ended: true });
    } else if (!res.ok) {
      setProblem({
        kind: 'other',
        text:
          res.status === 410
            ? 'This video isn’t there right now. Is its drive or NAS turned on?'
            : 'The PC couldn’t open this video.',
      });
    } else if (code === MediaError.MEDIA_ERR_NETWORK) {
      setProblem({ kind: 'other', text: 'Lost the connection to the PC.' });
    } else cant();
  };

  // Sound without a picture is a video this phone can't play either.
  const frame = useRef(false);
  const began = useRef<number | null>(null);
  const watchFrames = () => {
    const v = video.current;
    if (!v || frame.current) return;
    if ('requestVideoFrameCallback' in v) {
      v.requestVideoFrameCallback(() => {
        frame.current = true;
        rememberPlays(file, true);
      });
    }
  };
  const ticking = () => {
    const v = video.current;
    if (!v || problem) return;
    setTime(v.currentTime);
    setWaiting(false);
    if (v.paused || v.seeking || document.visibilityState === 'hidden') return;
    if (began.current === null) began.current = v.currentTime;
    const played = v.currentTime - began.current;
    const blind =
      v.videoWidth === 0 || ('requestVideoFrameCallback' in v && !frame.current && played > 6);
    if (played > 2 && blind) cant();
  };

  const retry = () => {
    frame.current = false;
    began.current = null;
    setProblem(null);
    setAttempt((n) => n + 1);
    // The button that had the focus is gone now.
    root.current?.closest('section')?.focus({ preventScroll: true });
  };

  // The next part starts by itself, with time to say no.
  const goNext = useEffectEvent(() => onPart(part + 1));
  useEffect(() => {
    if (nextIn === null) return;
    const timer = setTimeout(() => (nextIn <= 1 ? goNext() : setNextIn(nextIn - 1)), 1000);
    return () => clearTimeout(timer);
  }, [nextIn]);

  useEffect(() => {
    const change = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  // An iPhone can only fill the screen with the bare video, both eyes and all.
  const canFill = document.fullscreenEnabled === true;
  const fillScreen = () => {
    const done = document.fullscreenElement
      ? document.exitFullscreen()
      : root.current?.closest('section')?.requestFullscreen();
    void done?.catch(() => undefined);
  };

  const close = () => {
    remember();
    onClose();
  };
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.defaultPrevented && !document.fullscreenElement) close();
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const visible = shown || !playing || menu !== null;
  const many = parts.length > 1;

  return (
    <div
      ref={root}
      className="absolute inset-0 text-[#E6DDCE]"
      style={{ '--eye': eye } as CSSProperties}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a shortcut; every control is a button */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: focus shows the controls */}
      <div
        className="player-stage"
        data-testid="player-stage"
        data-view={view}
        onClick={() => (visible && playing ? setShown(false) : wake())}
      >
        <div className="player-eye" data-layout={source.layout}>
          <video
            key={attempt}
            ref={video}
            src={source.url}
            playsInline
            preload="auto"
            muted={muted}
            disablePictureInPicture
            disableRemotePlayback
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (Number.isFinite(v.duration)) setLength(v.duration);
              if (v.videoWidth) setSize({ w: v.videoWidth, h: v.videoHeight });
              if (time > 0 && time < v.duration - 1) v.currentTime = time;
              watchFrames();
            }}
            onPlay={() => setPlaying(true)}
            onPlaying={() => setWaiting(false)}
            onPause={() => {
              setPlaying(false);
              setWaiting(false);
              setShown(true);
              remember();
            }}
            onWaiting={() => setWaiting(true)}
            onSeeking={() => setWaiting(true)}
            onSeeked={() => setWaiting(false)}
            onTimeUpdate={ticking}
            onError={() => void failed()}
            onEnded={() => {
              remember();
              setShown(true);
              if (hasNext) setNextIn(5);
              else onClose();
            }}
          />
        </div>
      </div>

      {line && (
        <p
          data-testid="player-subs-line"
          className={`pointer-events-none absolute inset-x-4 z-10 m-0 text-center text-[18px] leading-snug whitespace-pre-line md:text-[22px] ${visible ? 'bottom-36' : 'bottom-[calc(24px+env(safe-area-inset-bottom))]'}`}
          lang={subs?.lang}
        >
          <span className="rounded-xs bg-[rgb(5_4_3/0.78)] box-decoration-clone px-2 py-0.5">
            {line}
          </span>
        </p>
      )}

      {slow !== 'no' && waiting && !problem && (
        <div
          className="pointer-events-none absolute inset-x-0 top-1/2 z-10 mt-14 grid justify-items-center gap-2 px-6 text-center"
          role="status"
        >
          <CircleNotch size={32} className="animate-spin" aria-label="Loading" />
          {slow === 'very' && (
            <p className="m-0 rounded-md bg-[rgb(5_4_3/0.78)] px-3 py-2 text-sm">
              Loading is slow. This video needs fast Wi-Fi.
            </p>
          )}
        </div>
      )}

      {/* biome-ignore lint/a11y/noStaticElementInteractions: only keeps the buttons in it on screen */}
      <div
        className={`absolute inset-0 z-10 flex flex-col justify-between transition-opacity duration-140 ${visible ? '' : 'opacity-0'} pointer-events-none`}
        data-testid="player-controls"
        data-visible={visible}
        inert={problem !== null}
        onFocus={wake}
        onPointerDown={wake}
      >
        <div className="player-bar flex items-center gap-2 pt-[calc(8px+env(safe-area-inset-top))]">
          <button type="button" className="player-button" aria-label="Close" onClick={close}>
            <X size={24} />
          </button>
          <h1 className="m-0 truncate font-mono text-sm font-medium">
            {name}
            {many && ` · Part ${part + 1} of ${parts.length}`}
          </h1>
        </div>

        <div className="flex items-center justify-center gap-6">
          <button
            type="button"
            className="player-button"
            aria-label="Back 10 seconds"
            onClick={() => seek(time - SKIP)}
          >
            <ArrowCounterClockwise size={24} />
          </button>
          <button
            type="button"
            data-testid="player-play"
            className="player-button size-16!"
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={toggle}
          >
            {playing ? <Pause size={32} weight="fill" /> : <Play size={32} weight="fill" />}
          </button>
          <button
            type="button"
            className="player-button"
            aria-label="Forward 10 seconds"
            onClick={() => seek(time + SKIP)}
          >
            <ArrowClockwise size={24} />
          </button>
        </div>

        <div className="player-bar pb-[calc(8px+env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-3 font-mono text-sm tabular-nums">
            <span>{clock(time)}</span>
            <input
              type="range"
              data-testid="player-seek"
              className="player-seek"
              aria-label="Position"
              aria-valuetext={`${spoken(time)} of ${spoken(length)}`}
              min={0}
              max={Math.max(1, Math.floor(length))}
              step={1}
              value={Math.floor(time)}
              onChange={(e) => seek(Number(e.target.value))}
            />
            <span>{clock(length)}</span>
          </div>
          <div ref={menuBox} className="relative flex flex-wrap items-center gap-2">
            {many && (
              <button
                type="button"
                data-testid="player-part"
                className="player-text"
                aria-expanded={menu === 'part'}
                onClick={() => setMenu(menu === 'part' ? null : 'part')}
              >
                Part {part + 1}
              </button>
            )}
            {source.subtitles.length > 0 && (
              <button
                type="button"
                data-testid="player-subs"
                className="player-text"
                aria-expanded={menu === 'subs'}
                aria-label={`Subtitles: ${subs?.label ?? 'off'}`}
                onClick={() => setMenu(menu === 'subs' ? null : 'subs')}
              >
                <ClosedCaptioning size={22} weight={subs ? 'fill' : 'regular'} aria-hidden />
                {subs?.label ?? 'Off'}
              </button>
            )}
            <span className="flex-1" />
            <button
              type="button"
              data-testid="player-sound"
              className={muted ? 'player-text' : 'player-button'}
              aria-label={muted ? 'Sound on' : 'Sound off'}
              onClick={() => onMuted(!muted)}
            >
              {muted ? (
                <>
                  <SpeakerSlash size={22} aria-hidden /> Sound on
                </>
              ) : (
                <SpeakerHigh size={22} />
              )}
            </button>
            {!flat && (
              <button
                type="button"
                data-testid="player-view"
                className="player-button"
                aria-label={view === 'fill' ? 'Whole picture' : 'Fill screen'}
                onClick={() => {
                  const next = view === 'fill' ? 'whole' : 'fill';
                  setViews({ ...views, [way]: next });
                  saveView(way, next);
                }}
              >
                {view === 'fill' ? <ArrowsIn size={22} /> : <ArrowsOut size={22} />}
              </button>
            )}
            {canFill && (
              <button
                type="button"
                className="player-button"
                aria-label="Full screen"
                aria-pressed={full}
                onClick={fillScreen}
              >
                <CornersOut size={22} />
              </button>
            )}
            {menu && (
              <ul className="popover absolute bottom-14 left-0 z-20 m-0 max-h-[50dvh] w-60 list-none overflow-y-auto p-2 text-text">
                {menu === 'part'
                  ? parts.map((p, i) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          className="player-row"
                          aria-current={i === part ? 'true' : undefined}
                          onClick={() => {
                            setMenu(null);
                            if (i !== part) onPart(i);
                          }}
                        >
                          <span className="flex-1">Part {i + 1}</span>
                          <span className="font-mono text-sm text-text-muted">
                            {p.duration ? clock(p.duration) : ''}
                          </span>
                        </button>
                      </li>
                    ))
                  : [null, ...source.subtitles].map((s) => (
                      <li key={s?.label ?? 'off'}>
                        <button
                          type="button"
                          className="player-row"
                          aria-pressed={subs === s}
                          onClick={() => {
                            setChoice(s);
                            saveSubtitleChoice(s);
                            setMenu(null);
                          }}
                        >
                          {s?.label ?? 'Off'}
                        </button>
                      </li>
                    ))}
              </ul>
            )}
          </div>
          {cues.error && subs && (
            <p role="status" className="m-0 mt-2 text-sm">
              {cues.error.message}
            </p>
          )}
        </div>
      </div>

      {nextIn !== null && (
        <div
          data-testid="player-next"
          className="absolute inset-x-4 bottom-40 z-20 mx-auto flex max-w-100 flex-wrap items-center justify-center gap-3 rounded-lg bg-[rgb(5_4_3/0.92)] p-4"
        >
          <p className="m-0 w-full text-center" role="status">
            <span className="sr-only">The next part starts in a few seconds.</span>
            <span aria-hidden="true">
              Part {part + 2} starts in {nextIn}
            </span>
          </p>
          <button type="button" className="btn-primary" onClick={() => onPart(part + 1)}>
            Play now
          </button>
          <button type="button" className="player-text" onClick={() => setNextIn(null)}>
            Cancel
          </button>
        </div>
      )}

      {problem?.kind === 'cant' && (
        <CantPlay file={file} source={source} onRetry={retry} onClose={close} />
      )}
      {problem?.kind === 'other' && (
        <Notice focused onClose={close}>
          <p role="alert" className="m-0">
            {problem.text}
          </p>
          <button type="button" className="btn-primary" onClick={retry}>
            Try again
          </button>
        </Notice>
      )}
    </div>
  );
}
