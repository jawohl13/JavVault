import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { api } from '../api/client';
import { inScope, parseQuery, type Query, sortMenu, toParams } from './library';
import { isRemote } from './session';
import { usePrefs, useToasts } from './store';
import { type ShownTheme, shownTheme, themeIcon } from './themes';

/** Library status. Checked every second while something is running, otherwise now and then. */
export function useStatus() {
  return useQuery({
    queryKey: ['status'],
    queryFn: api.status,
    // A phone is only told when the library changed.
    refetchInterval: (q) =>
      isRemote()
        ? 15_000
        : q.state.data?.job.running || q.state.data?.scraper.queue.length
          ? 1000
          : 5000,
  });
}

/**
 * Everything that shows library data loads again. Not what other sites said about an ID ('lookup'):
 * that takes a while, and only changes along with an ID (see IdPicker). Done when what is on the page is
 * up to date.
 */
export async function refreshLibrary(client: QueryClient): Promise<void> {
  const keys = [
    'titles',
    'title',
    'watch',
    'cues',
    'review',
    'identity',
    'queue',
    'status',
    'duplicates',
    'unlisted',
    'headset-folders',
    'settings',
    'subtitles',
  ];
  await Promise.all(keys.map((key) => client.invalidateQueries({ queryKey: [key] })));
}

/** Reloads the title list when the library changed, whoever changed it. Mount once. */
export function useLibraryRefresh(): void {
  const client = useQueryClient();
  const revision = useStatus().data?.revision;
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!revision) return;
    const previous = seen.current;
    seen.current = revision;
    // The first revision describes the list that is being loaded right now anyway.
    if (!previous || previous === revision) return;
    void refreshLibrary(client);
  }, [revision, client]);
}

export const useTitles = () => useQuery({ queryKey: ['titles'], queryFn: api.titles });

/** The titles the VR / Standard / All switch lets through (`all` ignores it). */
export function useScopedTitles() {
  const { data, ...rest } = useTitles();
  const scope = usePrefs((s) => s.scope);
  return { ...rest, scope, all: data, titles: data && inScope(data, scope) };
}

export function useTitle(id: string) {
  return useQuery({ queryKey: ['title', id], queryFn: () => api.title(id) });
}

/** Filters, search and sort live in the URL, so Back works and views can be bookmarked. */
export function useLibraryQuery() {
  const { search, pathname, state } = useLocation();
  const navigate = useNavigate();
  // The first choice of the sort menu is how the library opens.
  const [usual] = sortMenu(usePrefs((s) => s.sortOrder));
  const query = parseQuery(new URLSearchParams(search), usual);
  const update = (patch: Partial<Query>, replace = false) => {
    const s = toParams({ ...query, ...patch }, usual).toString();
    const to = { pathname: pathname.startsWith('/title/') ? '/' : pathname, search: s };
    // From inside a panel on a phone: it stays open, in the same step of the history.
    const inPanel = !!(state as { layers?: string[] } | null)?.layers?.length;
    navigate(to, inPanel ? { replace: true, state } : { replace });
  };
  return { query, update, search };
}

/** Runs an action and reports failures as a toast. */
export function useAction() {
  const show = useToasts((s) => s.show);
  return async (run: () => Promise<string | undefined>) => {
    try {
      const text = await run();
      if (text) show(text);
    } catch (err) {
      show(err instanceof Error ? err.message : String(err), true);
    }
  };
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(el.type)));

/**
 * Shortcuts ("x", or "ctrl+a"). Ignored while typing; single letters also when turned off in
 * Settings. Handlers get the event (the key is `e.key`, lower-cased) and return false to leave
 * it alone. While a dialog is open only the shortcuts of that dialog work: `scope` is the dialog,
 * or an element inside it.
 */
export function useHotkeys(
  map: Record<string, (e: KeyboardEvent) => unknown>,
  enabled = true,
  scope?: RefObject<Element | null>,
): void {
  const shortcuts = usePrefs((s) => s.shortcuts);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (!shortcuts && !ctrl && e.key.length === 1) return;
    // Holding a key only repeats moving around, never actions like Play.
    if (e.repeat && !/^([jk[\]]|arrow.*)$/i.test(e.key)) return;
    if (e.defaultPrevented || e.altKey || typing(e.target)) return;
    const dialogs = document.querySelectorAll('dialog[open]');
    const top = dialogs[dialogs.length - 1];
    if (top && !(scope?.current && top.contains(scope.current))) return;
    const run = map[`${ctrl ? 'ctrl+' : ''}${e.key.toLowerCase()}`];
    if (!run || run(e) === false) return;
    e.preventDefault();
  });
  useEffect(() => {
    if (!enabled) return;
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [enabled]);
}

/** Closes a popover on outside click or Escape. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  const onClose = useEffectEvent(() => {
    // The focused item is about to disappear: hand focus back to the button that opened this.
    if (ref.current?.contains(document.activeElement)) {
      ref.current.querySelector<HTMLElement>('[aria-expanded]')?.focus();
    }
    close();
  });
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key, true);
    };
  }, [open, ref]);
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const m = window.matchMedia(query);
      m.addEventListener('change', changed);
      return () => m.removeEventListener('change', changed);
    },
    () => window.matchMedia(query).matches,
  );
}

/** Opens a <dialog> as modal, and shows messages inside it (it covers the ones on the page). */
export function useModal(ref: RefObject<HTMLDialogElement | null>): void {
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    // (Not ??=, which the React Compiler doesn't know.)
    if (!opener.current) opener.current = document.activeElement;
    ref.current?.showModal();
    useToasts.setState((s) => ({ dialogs: s.dialogs + 1 }));
    return () => {
      useToasts.setState((s) => ({ dialogs: s.dialogs - 1 }));
      // The browser gives focus back when a dialog is closed, but not when Back removes it.
      if (document.activeElement === document.body && opener.current instanceof HTMLElement) {
        opener.current.focus({ preventScroll: true });
      }
    };
  }, [ref]);
}

/** The theme on screen: "Like Windows" is dark or light. */
export function useShownTheme(): ShownTheme {
  const theme = usePrefs((s) => s.theme);
  return shownTheme(theme, useMediaQuery('(prefers-color-scheme: dark)'));
}

/** Applies theme and discreet mode to <html>, and the theme to the tab's icon and a phone's bars. */
export function useDocumentPrefs(): void {
  const discreet = usePrefs((s) => s.discreet);
  const shown = useShownTheme();
  useEffect(() => {
    const el = document.documentElement;
    el.dataset.theme = shown;
    document.querySelector('link[rel="icon"]')?.setAttribute('href', themeIcon(shown));
    const bg = getComputedStyle(el).getPropertyValue('--color-bg').trim();
    if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  }, [shown]);
  useEffect(() => {
    document.documentElement.toggleAttribute('data-discreet', discreet);
  }, [discreet]);
}

/**
 * Roughly how long until `done` reaches `total`, from how fast it has been going while watched. Only
 * while `running`: a pause in between says nothing about the speed.
 */
export function useEta(done: number, total: number, running: boolean): string | null {
  const first = useRef<{ at: number; done: number } | null>(null);
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    if (!running) {
      first.current = null;
      setRate(null);
      return;
    }
    const now = Date.now();
    if (!first.current || done < first.current.done) {
      first.current = { at: now, done };
      setRate(null);
      return;
    }
    const made = done - first.current.done;
    // A few items in: enough to say something sensible.
    if (made >= 3) setRate(made / (now - first.current.at));
  }, [done, running]);
  if (!running || !rate || total <= done) return null;
  const min = Math.max(1, Math.round((total - done) / rate / 60_000));
  return min < 60
    ? `about ${min} min left`
    : `about ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min left`;
}
