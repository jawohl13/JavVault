import {
  DotsThree,
  Eye,
  EyeSlash,
  FilmReel,
  type Icon,
  SignOut,
  UsersThree,
  WifiSlash,
} from '@phosphor-icons/react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useNavigationType } from 'react-router';
import { api } from '../api/client';
import { Actresses } from '../components/Actresses';
import { Library } from '../components/Library';
import { ON, ScopeSwitch } from '../components/ScopeSwitch';
import { ThemePicker } from '../components/ThemePicker';
import { Toasts } from '../components/Toasts';
import { useLibraryRefresh, useStatus, useTitles } from '../lib/hooks';
import {
  forgetPhone,
  isSmall,
  type Layout,
  type NavState,
  useAway,
  useKeepSearch,
  useLayers,
  useLayout,
} from '../lib/remote';
import { usePrefs, useResults, useToasts } from '../lib/store';
import { Panel } from './Panel';
import { Player } from './Player';
import { RemoteTitle } from './RemoteTitle';

/** /title/:id and /title/:id/play/:part, which open on top of the library. */
export function parseRemotePath(pathname: string): { id: string; part: number | null } | null {
  const m = /^\/title\/([^/]+)(?:\/play\/(\d{1,5}))?\/?$/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return { id: decodeURIComponent(m[1]), part: m[2] ? Number(m[2]) : null };
  } catch {
    return null;
  }
}

const ITEM =
  'flex min-h-14 flex-col items-center justify-center gap-1 rounded-md py-1.5 text-center text-label leading-tight text-text-muted no-underline';
const ACTIVE = 'bg-accent-tint text-accent-text!';

function NavLink({
  to,
  icon: I,
  label,
  active,
  className,
}: {
  to: string;
  icon: Icon;
  label: string;
  active: boolean;
  className: string;
}) {
  return (
    <Link
      to={to}
      className={`${ITEM} ${className} ${active ? ACTIVE : ''}`}
      aria-current={active ? 'page' : undefined}
      onClick={(e) => {
        const main = document.querySelector('main');
        if (!active || !main || window.location.search) return;
        e.preventDefault();
        main.scrollTo?.({ top: 0 });
      }}
    >
      <I size={24} aria-hidden />
      {label}
    </Link>
  );
}

/** A bar at the bottom of a phone, a rail beside the page on everything wider. */
function Navigation({
  layout,
  covered,
  onMore,
}: {
  layout: Layout;
  covered: boolean;
  onMore: () => void;
}) {
  const { discreet, set } = usePrefs();
  const { pathname, search } = useLocation();
  const bottom = layout === 'phone';
  const actresses =
    pathname.startsWith('/actresses') ||
    (pathname === '/' && new URLSearchParams(search).getAll('actress').length === 1);
  const item = bottom ? 'flex-1' : 'w-full';
  return (
    <nav
      aria-label="Main"
      inert={covered}
      data-testid={bottom ? 'bottom-bar' : 'side-bar'}
      className={
        bottom
          ? 'z-40 flex shrink-0 gap-1 border-t border-border bg-surface-1 px-2 pt-1 pb-[calc(4px+env(safe-area-inset-bottom))]'
          : `z-40 flex h-full shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border bg-surface-1 pt-[calc(8px+env(safe-area-inset-top))] pr-1.5 pb-2 pl-[calc(6px+env(safe-area-inset-left))] ${layout === 'short' ? 'min-w-16' : 'min-w-18'}`
      }
    >
      {!isSmall(layout) && <ScopeSwitch />}
      <NavLink
        to="/"
        icon={FilmReel}
        label="Library"
        active={!actresses && pathname === '/'}
        className={item}
      />
      <NavLink
        to="/actresses"
        icon={UsersThree}
        label="Actresses"
        active={actresses}
        className={item}
      />
      {layout !== 'phone' && layout !== 'short' && <div className="flex-1" />}
      <button
        type="button"
        className={`${ITEM} ${item} ${discreet ? (bottom ? ACTIVE : ON) : ''}`}
        aria-pressed={discreet}
        onClick={() => set({ discreet: !discreet })}
      >
        {discreet ? <EyeSlash size={24} aria-hidden /> : <Eye size={24} aria-hidden />}
        Discreet
      </button>
      <button type="button" className={`${ITEM} ${item}`} aria-haspopup="dialog" onClick={onMore}>
        <DotsThree size={24} weight="bold" aria-hidden />
        More
      </button>
    </nav>
  );
}

function More({ onClose }: { onClose: () => void }) {
  const show = useToasts((s) => s.show);
  const signOut = async () => {
    try {
      await api.signOut();
    } catch (err) {
      show(err instanceof Error ? err.message : String(err), true);
      return;
    }
    forgetPhone();
    // A fresh page, so nothing that was loaded stays in memory either.
    window.location.replace('/');
  };
  return (
    <Panel title="More" testId="more-sheet" onClose={onClose}>
      <ThemePicker name="theme" small systemLabel="Same as this device" />
      <h3 className="caps mt-5 mb-1">Help</h3>
      <div className="grid gap-2 text-sm text-text-muted [&>p]:m-0">
        <p>
          <b className="text-text">Like an app, on an iPhone or iPad:</b> choose Share, then “Add to
          Home Screen”. It asks for the PIN once more. On Android the same choice makes a shortcut
          to this page.
        </p>
        <p>
          <b className="text-text">“Not secure”</b> in the address bar is normal here: this page
          stays inside your home network.
        </p>
        <p>
          <b className="text-text">VR videos</b> show the left eye only. The edges look curved; that
          is how they were filmed.
        </p>
      </div>
      <button
        type="button"
        data-testid="sign-out"
        className="btn mt-5 h-12 w-full"
        onClick={() => void signOut()}
      >
        <SignOut size={20} aria-hidden /> Sign out
      </button>
    </Panel>
  );
}

/** Says so when the PC doesn't answer. What was loaded stays usable. */
function OfflineStrip() {
  const { error, refetch, isFetching } = useStatus();
  return (
    <div role="status">
      {error && (
        <p
          data-testid="offline-strip"
          className="m-0 flex items-center gap-3 border-t border-border bg-danger-tint px-4 py-2 text-sm"
        >
          <WifiSlash size={20} aria-hidden className="shrink-0 text-danger" />
          <span className="flex-1">{error.message}</span>
          <button
            type="button"
            className="btn"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            Try again
          </button>
        </p>
      )}
    </div>
  );
}

/** Keeps the blur in a cookie too; Safari may empty a page's own storage. */
function useKeepDiscreet(): void {
  const discreet = usePrefs((s) => s.discreet);
  const last = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    const el = document.documentElement;
    // One after another: two at a time can arrive in any order.
    last.current = last.current
      .then(async () => {
        if (discreet === el.hasAttribute('data-discreet-kept')) return;
        await api.keepDiscreet(discreet);
        el.toggleAttribute('data-discreet-kept', discreet);
      })
      .catch(() => undefined);
  }, [discreet]);
}

export function RemoteApp() {
  useLibraryRefresh();
  useAway();
  useKeepSearch();
  useKeepDiscreet();
  const layout = useLayout();
  const { pathname, search, state, key } = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const layers = useLayers();
  const { data: titles } = useTitles();
  const ids = useResults((s) => s.ids);
  const inDialog = useToasts((s) => s.dialogs > 0);
  const [focusId, setFocusId] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusId(null), []);
  const nav = state as (NavState & { fromTitle?: boolean }) | null;
  const open = parseRemotePath(pathname);
  const playing = open?.part ?? null;
  const actressId = /^\/actresses\/([^/]+)\/?$/.exec(pathname)?.[1];
  const onActresses = /^\/actresses\/?$/.test(pathname);
  const known = open || onActresses || pathname === '/';

  // Back closes a title: focus its card again.
  const openId = open?.id;
  const lastOpen = useRef(openId);
  useEffect(() => {
    // Back can also lead to the actresses. The library must not take the focus there later.
    if (onActresses) setFocusId(null);
    else if (!openId && lastOpen.current && type === 'POP') setFocusId(lastOpen.current);
    lastOpen.current = openId;
  }, [openId, type, onActresses]);

  // Closing the player: focus goes back to what opened it.
  const opener = useRef<Element | null>(null);
  const watching = playing !== null;
  const wasWatching = useRef(watching);
  useEffect(() => {
    if (wasWatching.current && !watching) {
      const from = opener.current?.isConnected ? opener.current : null;
      const to = from ?? document.querySelector('[data-testid="play-here"]');
      if (to instanceof HTMLElement) to.focus({ preventScroll: true });
      opener.current = null;
    }
    wasWatching.current = watching;
  }, [watching]);

  const leaving = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new history entry re-arms Back
  useEffect(() => {
    leaving.current = false;
  }, [key]);
  /** Back when that is where the user came from, otherwise to `to`. */
  const leave = (came: boolean, to: string) => {
    if (leaving.current) return;
    leaving.current = true;
    if (came) navigate(-1);
    else navigate({ pathname: to, search }, { replace: true });
  };

  const titlePath = (id: string) => `/title/${encodeURIComponent(id)}`;
  const at = open ? ids.indexOf(open.id) : -1;
  const step = (to: number) => {
    const id = ids[to];
    return at >= 0 && id
      ? () =>
          navigate(
            { pathname: titlePath(id), search },
            { replace: true, state: { ...nav, layers: [] } },
          )
      : undefined;
  };
  const start = (part: number, t?: number) => {
    if (!open) return;
    const from = document.activeElement;
    // Not from the picture viewer, which is gone by then, or when a tap gave nothing the focus.
    opener.current = from === document.body || from?.closest('dialog') ? null : from;
    navigate(
      {
        pathname: `${titlePath(open.id)}/play/${part + 1}`,
        // The library's filters stay in the address, for the way back.
        search,
      },
      { state: { fromTitle: true, ...(t !== undefined && { t }) } },
    );
  };

  let page: ReactNode = null;
  if (onActresses) page = <Actresses />;
  else if (known) {
    page = <Library covered={!!open} focusId={open ? null : focusId} onFocused={clearFocus} />;
  }

  return (
    <div className={`flex h-full overflow-hidden ${layout === 'phone' ? 'flex-col' : ''}`}>
      <title>Library</title>
      {actressId ? (
        <Navigate replace to={`/?actress=${encodeURIComponent(actressId)}`} />
      ) : (
        !known && <Navigate replace to="/" />
      )}
      {layout !== 'phone' && (
        <Navigation layout={layout} covered={playing !== null} onMore={() => layers.open('more')} />
      )}
      <div
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        inert={playing !== null}
        data-testid="page"
      >
        <div className="relative flex min-h-0 flex-1">
          {page}
          {open && (
            <RemoteTitle
              key={open.id}
              id={open.id}
              layout={layout}
              card={titles?.find((t) => t.id === open.id)}
              onPrev={step(at - 1)}
              onNext={step(at + 1)}
              onClose={() => leave(!!nav?.fromGrid, '/')}
              onPlay={start}
              covered={watching}
            />
          )}
        </div>
        <OfflineStrip />
      </div>
      {layout === 'phone' && (
        <Navigation layout={layout} covered={playing !== null} onMore={() => layers.open('more')} />
      )}
      {open && playing !== null && (
        <Player
          id={open.id}
          part={playing - 1}
          start={(state as { t?: number } | null)?.t}
          onPart={(part) =>
            navigate(
              { pathname: `${titlePath(open.id)}/play/${part + 1}`, search },
              { replace: true, state: { fromTitle: nav?.fromTitle, t: 0 } },
            )
          }
          onClose={() => leave(!!nav?.fromTitle, titlePath(open.id))}
        />
      )}
      {layers.has('more') && <More onClose={layers.close} />}
      {!inDialog && playing === null && <Toasts />}
    </div>
  );
}
