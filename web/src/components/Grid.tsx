import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { TitleCard } from '../api/types';
import type { Density } from '../lib/store';
import { CoverCard } from './CoverCard';

const GEOMETRY: Record<Density, { min: number; gap: number; row: number; meta: number }> = {
  s: { min: 132, gap: 12, row: 20, meta: 28 },
  m: { min: 168, gap: 16, row: 28, meta: 94 },
  l: { min: 224, gap: 20, row: 32, meta: 114 },
};
/** A phone, either way up. Three small covers or two bigger ones fit side by side. */
const SMALL: typeof GEOMETRY = {
  s: { min: 100, gap: 12, row: 16, meta: 28 },
  m: { min: 136, gap: 16, row: 24, meta: 94 },
  l: { min: 136, gap: 16, row: 24, meta: 94 },
};
const OVERSCAN = 2;
/** Space kept above a card that is scrolled to, so the sticky toolbar never covers it. */
const STICKY = 88;

/** Every card's size follows from the width, so rows need no measuring and nothing shifts. */
export function geometry(width: number, density: Density, small = false) {
  const g = (small ? SMALL : GEOMETRY)[density];
  const cols = Math.max(2, Math.floor((width + g.gap) / (g.min + g.gap)));
  const card = (width - g.gap * (cols - 1)) / cols;
  const cover = card / 0.7;
  return { ...g, cols, card, cover, rowHeight: cover + g.meta + g.row };
}

/** Where an arrow/Home/End/Page key moves to, or null for other keys. */
export function moveIndex(
  key: string,
  ctrl: boolean,
  i: number,
  total: number,
  cols: number,
  pageRows: number,
): number | null {
  const rowStart = i - (i % cols);
  const clamp = (n: number) => Math.min(total - 1, Math.max(0, n));
  switch (key) {
    case 'ArrowRight':
      return clamp(i + 1);
    case 'ArrowLeft':
      return clamp(i - 1);
    case 'ArrowDown':
      // From above a short last row, go to its last title rather than nowhere.
      return rowStart + cols < total ? clamp(i + cols) : i;
    case 'ArrowUp':
      return i - cols >= 0 ? i - cols : i;
    case 'Home':
      return ctrl ? 0 : rowStart;
    case 'End':
      return ctrl ? total - 1 : clamp(rowStart + cols - 1);
    case 'PageDown':
      return clamp(i + cols * pageRows);
    case 'PageUp':
      return clamp(i - cols * pageRows);
    default:
      return null;
  }
}

interface Props {
  titles: TitleCard[];
  density: Density;
  hrefFor: (id: string) => string;
  onOpen: (id: string) => void;
  /** Card to focus (after closing the detail view). */
  focusId: string | null;
  onFocused: () => void;
  /** On a phone. */
  small?: boolean;
  /** Keep the first visible title in view when the number of columns changes. */
  anchor?: boolean;
  /** While choosing titles: which are ticked, and what a click or Space does. */
  select?: { ids: ReadonlySet<string>; onTick: (id: string, range: boolean) => void } | undefined;
}

/**
 * The part of the page that scrolls. Looked up instead of passed as a ref: when the library is
 * opened again with its titles already loaded, the ref of a parent isn't set yet at the moment the
 * grid measures itself.
 */
const scrollerOf = (ul: HTMLElement | null) => ul?.closest<HTMLElement>('main') ?? null;

export function Grid({
  titles,
  density,
  hrefFor,
  onOpen,
  focusId,
  onFocused,
  small = false,
  anchor = false,
  select,
}: Props) {
  const box = useRef<HTMLUListElement>(null);
  const cards = useRef(new Map<string, HTMLAnchorElement>());
  const [width, setWidth] = useState(1120);
  const [view, setView] = useState({ top: 0, height: 900 });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [wantFocus, setWantFocus] = useState<string | null>(null);

  const g = geometry(width, density, small);
  const rows = Math.ceil(titles.length / g.cols);
  const first = Math.max(0, Math.floor(view.top / g.rowHeight) - OVERSCAN);
  const last = Math.min(rows, Math.ceil((view.top + view.height) / g.rowHeight) + OVERSCAN);
  const found = titles.findIndex((t) => t.id === activeId);
  const active = Math.max(0, found);
  const [focusInside, setFocusInside] = useState(false);
  const shown = Array.from(
    { length: Math.max(0, Math.min(titles.length, last * g.cols) - first * g.cols) },
    (_, n) => first * g.cols + n,
  );
  const activeShown = shown.includes(active);
  // Scrolling away must not remove the card that has focus.
  if (focusInside && !activeShown && found >= 0) {
    if (active < first * g.cols) shown.unshift(active);
    else shown.push(active);
  }
  // One card is always reachable with Tab: the last used one, or the first whole row in view.
  const tabStop =
    activeShown || focusInside
      ? active
      : Math.min(titles.length - 1, Math.ceil(view.top / g.rowHeight) * g.cols);

  /** First title in view. Read while scrolling: after a turn the shorter list has moved already. */
  const inView = useRef<number | null>(null);

  const measure = useEffectEvent(() => {
    const ul = box.current;
    const el = scrollerOf(ul);
    if (!el || !ul) return;
    const top = Math.max(0, el.scrollTop - ul.offsetTop);
    const height = el.clientHeight || 900;
    if (!ul.clientWidth || ul.clientWidth === width) {
      // One pixel more: browsers round where they scroll to down to whole pixels.
      const r = Math.floor((el.scrollTop - ul.offsetTop + STICKY + 1) / g.rowHeight);
      if (el.scrollTop < ul.offsetTop) inView.current = null;
      // The same row still: keep the title itself, or every turn moves the list up a little.
      else if (inView.current === null || Math.floor(inView.current / g.cols) !== r) {
        inView.current = Math.max(0, r) * g.cols;
      }
    }
    // Only re-render when the visible rows change, not on every scrolled pixel.
    const row = (n: number) => Math.floor(n / g.rowHeight);
    if (row(top) !== row(view.top) || height !== view.height) setView({ top, height });
    if (ul.clientWidth && ul.clientWidth !== width) setWidth(ul.clientWidth);
  });

  useLayoutEffect(() => {
    const ul = box.current;
    const el = scrollerOf(ul);
    if (!el || !ul) return;
    const onScroll = () => measure();
    measure();
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(onScroll);
    ro.observe(ul);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
    };
  }, []);

  // Turning a phone: other columns, other rows, but the same titles on screen.
  const { cols, rowHeight } = g;
  const before = useRef({ cols, rowHeight });
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { cols, rowHeight };
    const ul = box.current;
    const el = scrollerOf(ul);
    if (!anchor || !ul || !el || (was.cols === cols && was.rowHeight === rowHeight)) return;
    const title = inView.current;
    if (title === null) return;
    el.scrollTop = Math.max(0, ul.offsetTop + Math.floor(title / cols) * rowHeight - STICKY);
    measure();
  }, [anchor, cols, rowHeight]);

  /** Scrolls a card fully into view, below the sticky toolbar. */
  const show = useEffectEvent((index: number) => {
    const ul = box.current;
    const el = scrollerOf(ul);
    if (!el || !ul) return;
    const top = ul.offsetTop + Math.floor(index / g.cols) * g.rowHeight;
    const bottom = top + g.rowHeight;
    if (top - STICKY < el.scrollTop) el.scrollTop = Math.max(0, top - STICKY);
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    measure();
  });

  useEffect(() => {
    if (!focusId) return;
    setActiveId(focusId);
    setWantFocus(focusId);
    onFocused();
  }, [focusId, onFocused]);

  // Off-screen cards don't exist yet: scroll first, then focus once the card is rendered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check after the rows change
  useEffect(() => {
    if (!wantFocus) return;
    const index = titles.findIndex((t) => t.id === wantFocus);
    if (index < 0) {
      setWantFocus(null);
      return;
    }
    show(index);
    const card = cards.current.get(wantFocus);
    if (card) {
      card.focus({ preventScroll: true });
      setWantFocus(null);
    }
  }, [wantFocus, first, last, titles]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.metaKey) return;
    const page = Math.max(1, Math.floor(view.height / g.rowHeight));
    const next = moveIndex(e.key, e.ctrlKey, active, titles.length, g.cols, page);
    const target = next === null ? undefined : titles[next];
    if (!target) return;
    e.preventDefault();
    setActiveId(target.id);
    setWantFocus(target.id);
  };

  return (
    <>
      <p id="grid-help" className="sr-only">
        {select
          ? 'Use the arrow keys to move between titles, Space to tick one and Enter to open it.'
          : 'Use the arrow keys to move between titles and Enter to open one.'}
      </p>
      <ul
        ref={box}
        aria-label="Titles"
        aria-describedby="grid-help"
        className={`relative m-0 list-none p-0 ${select ? 'select-none' : ''}`}
        style={{ height: rows * g.rowHeight }}
        onKeyDown={onKeyDown}
        onFocus={() => setFocusInside(true)}
        onBlur={(e) => setFocusInside(e.currentTarget.contains(e.relatedTarget))}
      >
        {shown.map((i) => {
          const t = titles[i];
          if (!t) return null;
          return (
            <li
              key={t.id}
              aria-setsize={titles.length}
              aria-posinset={i + 1}
              className="group/card absolute top-0 left-0"
              style={{
                transform: `translate(${(i % g.cols) * (g.card + g.gap)}px, ${Math.floor(i / g.cols) * g.rowHeight}px)`,
              }}
            >
              <CoverCard
                title={t}
                width={g.card}
                coverHeight={g.cover}
                density={density}
                small={small}
                href={hrefFor(t.id)}
                active={i === tabStop}
                eager={i < g.cols * 2}
                linkRef={(el) => {
                  if (el) cards.current.set(t.id, el);
                  else cards.current.delete(t.id);
                }}
                onOpen={() => {
                  setActiveId(t.id);
                  onOpen(t.id);
                }}
                onFocus={() => setActiveId(t.id)}
                tick={
                  select && {
                    on: select.ids.has(t.id),
                    toggle: (range) => select.onTick(t.id, range),
                  }
                }
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}
