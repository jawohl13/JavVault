import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useNavigationType } from 'react-router';
import { Actresses } from './components/Actresses';
import { Detail } from './components/Detail';
import { Library } from './components/Library';
import { Queue } from './components/Queue';
import { Rail } from './components/Rail';
import { Review } from './components/Review';
import { Settings } from './components/Settings';
import { Sheet } from './components/Sheet';
import { Shortcuts } from './components/Shortcuts';
import { Toasts } from './components/Toasts';
import { useDocumentPrefs, useHotkeys, useLibraryRefresh, useTitles } from './lib/hooks';
import { usePrefs, useResults, useToasts } from './lib/store';

/** /title/:id and /title/:id/sheet/:part open on top of the library, which stays mounted. */
export function parsePath(pathname: string): { id: string; part: number | null } | null {
  const m = /^\/title\/([^/]+)(?:\/sheet\/(\d+))?\/?$/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return { id: decodeURIComponent(m[1]), part: m[2] ? Number(m[2]) : null };
  } catch {
    return null;
  }
}

export function App() {
  useDocumentPrefs();
  useLibraryRefresh();
  const { pathname, search, hash, state, key } = useLocation();
  const navigationType = useNavigationType();
  const inDialog = useToasts((s) => s.dialogs > 0);
  const navigate = useNavigate();
  const { data: titles } = useTitles();
  const ids = useResults((s) => s.ids);
  const { discreet, set } = usePrefs();
  const [help, setHelp] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusId(null), []);
  const open = parsePath(pathname);
  const page = /^\/(review|queue|settings|actresses)\/?$/.exec(pathname)?.[1];
  // An actress's own page is the library filtered to her titles.
  const actressId = /^\/actresses\/([^/]+)\/?$/.exec(pathname)?.[1];
  const fromGrid = !!(state as { fromGrid?: boolean } | null)?.fromGrid;

  useHotkeys({ b: () => set({ discreet: !discreet }), '?': () => setHelp(true) }, !help);

  const path = (id: string, part?: number) => ({
    pathname: `/title/${encodeURIComponent(id)}${part ? `/sheet/${part}` : ''}`,
    search,
  });
  const at = open ? ids.indexOf(open.id) : -1;

  // The browser's Back button closes a title too: focus its card then as well.
  const openId = open?.id;
  const lastOpen = useRef(openId);
  useEffect(() => {
    // Back can also lead to another page. The library must not take the focus there later.
    if (page) setFocusId(null);
    else if (!openId && lastOpen.current && navigationType === 'POP') setFocusId(lastOpen.current);
    lastOpen.current = openId;
  }, [openId, navigationType, page]);

  // Going back takes a moment; a double click must not go back twice.
  const closing = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new history entry re-arms Close
  useEffect(() => {
    closing.current = false;
  }, [key]);
  const closeDetail = () => {
    if (closing.current) return;
    closing.current = true;
    if (open) setFocusId(open.id);
    if (fromGrid) navigate(-1);
    else navigate({ pathname: '/', search });
  };

  return (
    <div className="flex h-full overflow-hidden">
      <Rail covered={!!open && open.part !== null} />
      {actressId && <Navigate replace to={`/?actress=${actressId}`} />}
      {page === 'actresses' && <Actresses />}
      {/^\/overview\/?$/.test(pathname) && (
        <Navigate replace to={hash === '#duplicates' ? '/review?reason=duplicate' : '/'} />
      )}
      {page === 'review' && <Review />}
      {page === 'queue' && <Queue />}
      {page === 'settings' && <Settings onKeys={() => setHelp(true)} />}
      {!page && (
        <>
          <title>Library</title>
          <Library covered={!!open} focusId={open ? null : focusId} onFocused={clearFocus} />
        </>
      )}
      {open && (
        <Detail
          id={open.id}
          card={titles?.find((t) => t.id === open.id)}
          prev={at > 0 ? ids[at - 1] : undefined}
          next={at >= 0 ? ids[at + 1] : undefined}
          sheetPart={open.part}
          onStep={(id) => navigate(path(id), { replace: true, state })}
          onClose={closeDetail}
          onSheet={(part) => navigate(path(open.id, part), { replace: true, state })}
          // Without an ID it isn't listed any more, so there is no page to go to.
          onRenamed={(id) =>
            id.startsWith('o-') ? closeDetail() : navigate(path(id), { replace: true, state })
          }
        />
      )}
      {open && open.part !== null && (
        <Sheet
          id={open.id}
          part={open.part}
          onPart={(part) => navigate(path(open.id, part), { replace: true, state })}
          onClose={() => navigate(path(open.id), { replace: true, state })}
        />
      )}
      {help && <Shortcuts onClose={() => setHelp(false)} />}
      {!inDialog && <Toasts />}
    </div>
  );
}
