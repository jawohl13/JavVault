import {
  ArrowLeft,
  FunnelSimple,
  MagnifyingGlass,
  SortAscending,
  SortDescending,
  Subtitles,
  X,
} from '@phosphor-icons/react';
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { bytes, count, plural, shelfLabel } from '../lib/format';
import {
  useDismiss,
  useHotkeys,
  useLibraryQuery,
  useMediaQuery,
  useScopedTitles,
  useStatus,
} from '../lib/hooks';
import {
  activeFilters,
  canTick,
  defaultDesc,
  exactId,
  FACET_LABEL,
  type Filters as FilterState,
  matchTitles,
  type Query,
  rangeIds,
  SCOPE_LABEL,
  SORTS,
  type SortKey,
  selectionSums,
  sortMenu,
  sortTitles,
  toggleFilter,
  valueLabel,
} from '../lib/library';
import { type ActressStats, actressStats, years } from '../lib/people';
import { isSmall, useLayers, useLayout } from '../lib/remote';
import { isRemote } from '../lib/session';
import {
  type Density,
  NOT_SELECTING,
  usePrefs,
  useResults,
  useSelection,
  useToasts,
} from '../lib/store';
import { useSubtitleActions } from '../lib/subtitles';
import { Choices, Panel } from '../remote/Panel';
import { Portrait } from './Actresses';
import { Filters } from './Filters';
import { Grid } from './Grid';
import { Mark } from './Logo';
import { ScopeSwitch } from './ScopeSwitch';
import { SelectBar } from './SelectBar';

/** A number in the heading that filters by itself. Big enough for a finger on a phone or tablet. */
const STAT = `border-b border-dotted border-border-strong hover:border-accent hover:text-accent-text ${isRemote() ? 'min-h-11 min-w-11' : 'min-h-6'}`;

const DENSITIES: { value: Density; name: string }[] = [
  { value: 's', name: 'Small' },
  { value: 'm', name: 'Medium' },
  { value: 'l', name: 'Large' },
];

function Message({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-140 py-20 text-center text-text-muted [&>p]:mb-4">
      <h2 className="mt-0 mb-2 font-display text-xl font-bold text-text">{heading}</h2>
      {children}
    </div>
  );
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span
      data-testid="applied-chip"
      className="chip inline-flex h-8 items-center gap-1 rounded-md bg-accent-tint pr-1 pl-3 text-sm text-accent-text"
    >
      {label}
      <button
        type="button"
        aria-label={`Remove filter ${label}`}
        className="grid size-6 place-items-center rounded-xs hover:bg-accent/20"
        onClick={onRemove}
      >
        <X size={14} />
      </button>
    </span>
  );
}

function SkeletonGrid() {
  return (
    <div
      className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-x-4 gap-y-7"
      aria-hidden="true"
    >
      {Array.from({ length: 14 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders
        <div key={i}>
          <div className="aspect-[7/10] rounded-sm bg-skeleton" />
          <div className="mt-3 h-2.5 w-3/5 rounded-xs bg-skeleton" />
          <div className="mt-2 h-2.5 w-2/5 rounded-xs bg-skeleton" />
        </div>
      ))}
    </div>
  );
}

/** In place of the Library heading while exactly one actress is picked. Counts cover all her titles. */
function ActressBand({
  a,
  filters,
  onFilters,
}: {
  a: ActressStats;
  filters: FilterState;
  onFilters: (f: FilterState) => void;
}) {
  const add = (key: 'res' | 'shelf', value: string) =>
    onFilters(filters[key]?.includes(value) ? filters : { ...filters, [key]: [value] });
  return (
    <header data-testid="actress-band" className="px-6 pt-4 pb-2">
      <Link to="/actresses" className="btn-text text-sm">
        <ArrowLeft size={16} aria-hidden /> All actresses
      </Link>
      <div className="mt-3 flex flex-wrap items-start gap-x-6 gap-y-3">
        <Portrait
          a={a}
          width={120}
          height={160}
          letter="text-[48px]"
          className="w-24 shrink-0 md:w-30"
        />
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="m-0 font-display text-2xl font-extrabold">{a.name}</h1>
          {a.ja && a.ja !== a.name && (
            <p lang="ja" className="mt-1 mb-0 text-base text-text-muted">
              {a.ja}
            </p>
          )}
          <p className="mt-2 mb-0 flex flex-wrap items-center gap-x-3 font-mono text-sm text-text-muted">
            <span>{plural(a.titles, 'title')}</span>
            {a.eightK > 0 && (
              <button type="button" className={STAT} onClick={() => add('res', '8K')}>
                {count(a.eightK)} in 8K
              </button>
            )}
            <span>{bytes(a.size)}</span>
            {years(a) && <span>{years(a)}</span>}
          </p>
          {a.shelves.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-sm text-text-muted">Shelves</span>
              {a.shelves.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  className="inline-flex h-8 items-center gap-2 rounded-md border border-border-strong px-3 text-sm hover:border-accent"
                  onClick={() => add('shelf', s.value)}
                >
                  {shelfLabel(s.value)}
                  <span className="font-mono text-text-muted">{s.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

const DIRECTIONS: Record<SortKey, [desc: string, asc: string]> = {
  release: ['Newest first', 'Oldest first'],
  added: ['Newest first', 'Oldest first'],
  title: ['Z to A', 'A to Z'],
  id: ['Z to A', 'A to Z'],
  size: ['Biggest first', 'Smallest first'],
  length: ['Longest first', 'Shortest first'],
};

interface Props {
  /** The detail view is open on top: keep the grid mounted, but out of reach. */
  covered: boolean;
  focusId: string | null;
  onFocused: () => void;
}

export function Library({ covered, focusId, onFocused }: Props) {
  const { titles, all: everything = [], scope, error, isPending, refetch } = useScopedTitles();
  const { data: status } = useStatus();
  const { query, update: change, search } = useLibraryQuery();
  const { density, sidebar, sortOrder, set } = usePrefs();
  const navigate = useNavigate();
  const scroller = useRef<HTMLElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const wideWindow = useMediaQuery('(min-width: 1024px)');
  const layout = useLayout();
  const remote = layout !== 'pc';
  const small = isSmall(layout);
  const layers = useLayers();
  const [drawerPc, setDrawerPc] = useState(false);
  // On a phone or tablet the drawer is a step in the history, so Back closes it.
  const drawer = remote ? layers.has('filters') : drawerPc;
  // A window that became too wide for a panel: its step in the history goes too.
  const stale =
    (layers.top === 'filters' && !small && wideWindow) || (layers.top === 'sort' && !small);
  const dropLayer = useEffectEvent(() => layers.close());
  useEffect(() => {
    if (remote && stale) dropLayer();
  }, [remote, stale]);
  const setDrawer = (on: boolean) => {
    if (!remote) setDrawerPc(on);
    else if (on) layers.open('filters');
    else layers.close();
  };
  const wide = wideWindow && !small;
  // Beside the grid on a wide window (remembered); a drawer over it on a narrow one.
  const drawerOpen = !wide && !small && drawer;
  const filtersOpen = wide ? sidebar : drawerOpen;
  const toggleFilters = () => (wide ? set({ sidebar: !sidebar }) : setDrawer(!drawer));
  const closeDrawer = () => {
    setDrawer(false);
    // The toolbar is out of reach until the drawer is gone.
    requestAnimationFrame(() => filterButton.current?.focus());
  };
  useDismiss(drawerRef, drawerOpen, closeDrawer);
  useEffect(() => {
    if (drawerOpen) drawerRef.current?.focus();
  }, [drawerOpen]);

  const all = titles ?? [];
  const text = query.q;

  // Choosing titles to make subtitles for.
  const selection = useSelection();
  const canSelect = !remote && !!status?.subtitles?.enabled;
  const selecting = canSelect && selection.on;
  const only = selecting ? selection.only : null;
  const startButton = useRef<HTMLButtonElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const { make } = useSubtitleActions();
  const show = useToasts((s) => s.show);
  const update = (patch: Partial<Query>, replace = false) => {
    // Looking for something else ends "only the ticked ones".
    if (only && (patch.filters || patch.q !== undefined)) useSelection.setState({ only: null });
    change(patch, replace);
  };
  const startSelecting = () => useSelection.setState({ ...NOT_SELECTING, on: true });
  const stopSelecting = (made = false) => {
    const was = useSelection.getState();
    if (document.activeElement?.closest('[data-testid="select-bar"]')) startButton.current?.focus();
    useSelection.setState(NOT_SELECTING);
    const { length } = selectionSums(everything, was.ids).ticked;
    if (made || !length) return;
    show(`${plural(length, 'title')} unticked.`, false, {
      label: 'Undo',
      run: () => {
        useSelection.setState(was);
        navigate({ pathname: '/', search });
      },
    });
  };

  const results = sortTitles(
    only ? everything.filter((t) => only.includes(t.id)) : matchTitles(all, query),
    query.sort,
    query.desc,
  );
  const chips = only ? [] : activeFilters(query.filters);
  const tick = (id: string, range: boolean) => {
    const { anchor } = selection;
    const next = new Set(selection.ids);
    const title = results.find((t) => t.id === id);
    const able = !!title && canTick(title);
    if (range && anchor && results.some((t) => t.id === anchor)) {
      for (const x of rangeIds(results, anchor, id)) {
        if (next.has(anchor)) next.add(x);
        else next.delete(x);
      }
    } else if (!able) return;
    else if (!next.delete(id)) next.add(id);
    useSelection.setState({ ids: next, anchor: able ? id : anchor });
  };
  const picked = query.filters.actress?.length === 1 ? query.filters.actress[0] : undefined;
  const actress = picked ? actressStats(all).find((a) => a.id === picked) : undefined;
  // What the VR switch keeps out of these results.
  const outside = scope === 'both' ? 0 : matchTitles(everything, query).length - results.length;
  const ids = results.map((t) => t.id);
  const idKey = ids.join('|');

  useEffect(() => {
    useResults.setState({ ids: idKey ? idKey.split('|') : [] });
  }, [idKey]);

  // A new result set starts at the top.
  const lastSearch = useRef(search);
  useEffect(() => {
    if (lastSearch.current === search) return;
    lastSearch.current = search;
    if (!covered) scroller.current?.scrollTo?.({ top: 0 });
  }, [search, covered]);

  const open = (id: string) =>
    navigate(
      { pathname: `/title/${encodeURIComponent(id)}`, search },
      { state: { fromGrid: true } },
    );
  const setQ = (q: string) => update({ q }, true);

  useHotkeys(
    {
      '/': () => searchBox.current?.focus(),
      f: toggleFilters,
      d: () => set({ density: density === 's' ? 'm' : density === 'm' ? 'l' : 's' }),
      x: () => canSelect && (selecting ? stopSelecting() : startSelecting()),
      escape: () => selecting && stopSelecting(),
      'ctrl+a': () => {
        if (!selecting) return false;
        const ids = results.filter(canTick).map((t) => t.id);
        useSelection.setState({ ids: new Set([...selection.ids, ...ids]) });
      },
    },
    !covered,
  );

  // The one filter whose removal brings back the most titles.
  const rescue =
    results.length === 0 && chips.length > 1
      ? chips
          .map((c) => ({
            ...c,
            n: matchTitles(all, { ...query, filters: toggleFilter(query.filters, c.key, c.value) })
              .length,
          }))
          .sort((a, b) => b.n - a.n)[0]
      : undefined;

  const showAll = (
    <button type="button" className="btn" onClick={() => set({ scope: 'both' })}>
      Show all
    </button>
  );
  const narrowed = !!only || chips.length > 0 || !!text || results.length !== all.length;
  let body: ReactNode;
  if (isPending) body = <SkeletonGrid />;
  else if (error) {
    body = (
      <Message heading="Can’t reach the library">
        <p>{error.message}</p>
        <button type="button" className="btn" onClick={() => void refetch()}>
          Try again
        </button>
      </Message>
    );
  } else if (everything.length === 0) {
    body = (
      <Message heading="Your library is empty">
        {remote ? (
          <p>Add titles on the PC.</p>
        ) : (
          <p>
            Use Update in the left bar to scan{' '}
            <span className="font-mono">{status?.folders[0]?.path}</span>.
          </p>
        )}
      </Message>
    );
  } else if (all.length === 0 && !only) {
    body = (
      <Message heading={`No ${scope === 'vr' ? 'VR' : 'standard'} titles yet`}>
        {remote ? (
          <p>
            There {everything.length === 1 ? 'is' : 'are'}{' '}
            {plural(everything.length, scope === 'vr' ? 'standard title' : 'VR title')}.
          </p>
        ) : (
          <p>
            {scope === 'vr'
              ? 'Add a folder in Settings, or show all.'
              : 'Add a folder of standard videos in Settings, or mark a title as Standard on its page.'}
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          {remote ? (
            <button
              type="button"
              className="btn"
              onClick={() => set({ scope: scope === 'vr' ? 'nonvr' : 'vr' })}
            >
              {scope === 'vr' ? 'Show standard' : 'Show VR'}
            </button>
          ) : (
            <>
              <Link to="/settings#folders" className="btn">
                Library folders
              </Link>
              {showAll}
            </>
          )}
        </div>
      </Message>
    );
  } else if (results.length === 0) {
    body = (
      <Message heading={text ? `Nothing matches “${text}”` : 'No titles match these filters'}>
        {text && <p>IDs work with or without the dash, like savr271.</p>}
        {picked &&
          !actress &&
          !everything.some((t) => t.actresses.some((a) => String(a.id) === picked)) && (
            <p>
              This actress isn’t in the library any more. <Link to="/actresses">All actresses</Link>
            </p>
          )}
        {outside > 0 && (
          <p>
            {plural(outside, `${scope === 'vr' ? 'standard' : 'VR'} title`)}{' '}
            {outside === 1 ? 'matches' : 'match'}.
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          {outside > 0 && showAll}
          {rescue && rescue.n > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                update({ filters: toggleFilter(query.filters, rescue.key, rescue.value) })
              }
            >
              Remove {valueLabel(everything, rescue.key, rescue.value)} ({plural(rescue.n, 'title')}
              )
            </button>
          )}
          {text && (
            <button type="button" className="btn" onClick={() => setQ('')}>
              Clear search
            </button>
          )}
          {chips.length > 0 && (
            <button type="button" className="btn" onClick={() => update({ filters: {} })}>
              Clear filters
            </button>
          )}
        </div>
      </Message>
    );
  } else {
    body = (
      <Grid
        titles={results}
        density={density}
        hrefFor={(id) => `/title/${encodeURIComponent(id)}${search}`}
        onOpen={open}
        focusId={focusId}
        onFocused={onFocused}
        small={small}
        anchor={remote}
        select={selecting ? { ids: selection.ids, onTick: tick } : undefined}
      />
    );
  }

  // Room for the notch of a phone held sideways.
  const pad = small ? 'pl-4 pr-[calc(16px+env(safe-area-inset-right))]' : 'px-6';
  const sort = sortMenu(sortOrder).map((k) => ({ value: k, label: SORTS[k] }));
  return (
    <div className="flex min-w-0 flex-1" inert={covered}>
      {small && layers.has('filters') && titles && (
        <Panel
          full
          title="Filters"
          testId="filters-sheet"
          onClose={layers.close}
          footer={
            <button type="button" className="btn-primary w-full" onClick={layers.close}>
              Show {plural(results.length, 'title')}
            </button>
          }
        >
          <Filters titles={titles} query={query} onChange={(p) => update(p)} heading={false} />
        </Panel>
      )}
      {small && layers.has('sort') && (
        <Panel title="Sort and size" testId="sort-sheet" onClose={layers.close}>
          <Choices
            legend="Sort by"
            name="sort"
            value={query.sort}
            options={sort}
            onChange={(k) => update({ sort: k, desc: defaultDesc(k) })}
          />
          <Choices
            legend="Order"
            name="order"
            value={query.desc ? 'desc' : 'asc'}
            options={[
              { value: 'desc', label: DIRECTIONS[query.sort][0] },
              { value: 'asc', label: DIRECTIONS[query.sort][1] },
            ]}
            onChange={(v) => update({ desc: v === 'desc' })}
          />
          <Choices
            legend="Cover size"
            name="cover-size"
            value={density === 's' ? 's' : 'm'}
            options={[
              { value: 's', label: 'Small' },
              { value: 'm', label: 'Medium' },
            ]}
            onChange={(v) => set({ density: v })}
          />
        </Panel>
      )}
      {filtersOpen && (
        <aside
          ref={drawerRef}
          tabIndex={-1}
          aria-label="Filters"
          className={`flex h-full w-66 shrink-0 flex-col border-r border-border bg-surface-1 outline-none max-lg:absolute max-lg:z-30 max-lg:shadow-2 ${remote ? 'max-lg:left-0' : 'max-lg:left-18'}`}
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-4 pb-10">
            {titles && <Filters titles={titles} query={query} onChange={(p) => update(p)} />}
          </div>
          {drawerOpen && (
            <button type="button" className="btn-primary m-3 h-10" onClick={closeDrawer}>
              Show {plural(results.length, 'title')}
            </button>
          )}
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col" inert={drawerOpen}>
        <main
          ref={scroller}
          className="relative min-h-0 flex-1 overflow-y-auto"
          style={{ scrollPaddingTop: 88 }}
        >
          {small && (
            <div className={`flex pt-[calc(8px+env(safe-area-inset-top))] ${pad}`}>
              <ScopeSwitch row />
            </div>
          )}
          {actress ? (
            <ActressBand
              a={actress}
              filters={query.filters}
              onFilters={(filters) => update({ filters })}
            />
          ) : small ? (
            <h1 className="sr-only">Library</h1>
          ) : (
            <header className="flex flex-wrap items-end gap-x-6 gap-y-1 px-6 pt-5 pb-2">
              <h1 className="m-0 flex items-baseline gap-3 font-display text-2xl font-extrabold whitespace-nowrap">
                <Mark className="h-9 w-13.5 shrink-0" />
                JavVault
              </h1>
              {scope !== 'both' && <span className="badge mb-2">{SCOPE_LABEL[scope]} only</span>}
              {titles && (
                <p className="mt-0 mb-1.5 flex flex-wrap items-center gap-x-4 font-mono text-sm leading-6 text-text-muted">
                  <span>{plural(all.length, 'title')}</span>
                  <span>{bytes(all.reduce((s, t) => s + t.size, 0))}</span>
                </p>
              )}
            </header>
          )}

          <div
            data-testid="toolbar"
            className={`sticky top-0 z-20 flex items-center gap-2 page-bar border-b border-border ${pad} ${small ? 'h-16' : 'flex-wrap py-3'}`}
          >
            {!small && (
              <button
                ref={filterButton}
                type="button"
                className="btn-icon w-auto gap-2 px-3"
                aria-pressed={filtersOpen}
                title="Show or hide filters (F)"
                onClick={toggleFilters}
              >
                <FunnelSimple size={18} aria-hidden />
                Filters{chips.length > 0 && ` · ${chips.length}`}
              </button>
            )}
            <search
              className={`relative flex-1 ${small ? 'min-w-0' : 'min-w-50 basis-72 lg:max-w-130'}`}
            >
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (remote) searchBox.current?.blur(); // hides the keyboard
                  const hit =
                    exactId(everything, text) ?? (results.length === 1 ? results[0] : undefined);
                  if (hit) open(hit.id);
                }}
              >
                <MagnifyingGlass
                  size={18}
                  aria-hidden
                  className="pointer-events-none absolute top-2.75 left-3 text-text-faint"
                />
                <input
                  ref={searchBox}
                  value={text}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    if (text) setQ('');
                    else e.currentTarget.blur();
                  }}
                  aria-label="Search titles"
                  placeholder={small ? 'Search' : 'ID, title, actress, maker or genre'}
                  {...(remote && {
                    type: 'search',
                    enterKeyHint: 'search' as const,
                    autoCapitalize: 'none',
                    autoCorrect: 'off',
                  })}
                  className="h-10 w-full rounded-md border border-border-strong bg-surface-2 pr-10 pl-10 placeholder:text-text-faint"
                />
                {text ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    className="absolute top-1 right-1 grid size-8 place-items-center rounded-md text-text-muted hover:text-text"
                    onClick={() => {
                      setQ('');
                      searchBox.current?.focus();
                    }}
                  >
                    <X size={16} />
                  </button>
                ) : remote ? null : (
                  <kbd className="pointer-events-none absolute top-2.5 right-3 rounded-xs border border-border px-1.5 font-mono text-label leading-5 text-text-faint">
                    /
                  </kbd>
                )}
              </form>
            </search>
            {small && (
              <>
                <button
                  type="button"
                  className="btn-icon relative size-12!"
                  aria-label={`Filters${chips.length ? `, ${chips.length} on` : ''}`}
                  aria-haspopup="dialog"
                  onClick={() => layers.open('filters')}
                >
                  <FunnelSimple size={22} aria-hidden />
                  {chips.length > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-1 -right-1 min-w-5 rounded-full bg-accent px-1 text-center text-xs leading-5 font-bold text-on-accent"
                    >
                      {chips.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className="btn-icon size-12!"
                  aria-label="Sort and size"
                  aria-haspopup="dialog"
                  onClick={() => layers.open('sort')}
                >
                  {query.desc ? <SortDescending size={22} /> : <SortAscending size={22} />}
                </button>
              </>
            )}
            {canSelect && (
              <button
                ref={startButton}
                type="button"
                className="btn-icon w-auto gap-2 px-3"
                aria-pressed={selecting}
                title="Choose titles to make English subtitles for (X)"
                onClick={() => (selecting ? stopSelecting() : startSelecting())}
              >
                <Subtitles size={18} aria-hidden /> Make subtitles…
              </button>
            )}
            {!small && (
              <>
                <div className="flex">
                  <label className="sr-only" htmlFor="sort">
                    Sort by
                  </label>
                  <select
                    id="sort"
                    value={query.sort}
                    onChange={(e) => {
                      const sort = e.target.value as SortKey;
                      update({ sort, desc: defaultDesc(sort) });
                    }}
                    className="h-10 rounded-l-md border border-border-strong bg-surface-1 px-3"
                  >
                    {sortMenu(sortOrder).map((k) => (
                      <option key={k} value={k}>
                        {SORTS[k]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-icon rounded-l-none border-l-0 border-border-strong"
                    aria-label={
                      query.desc
                        ? 'Descending. Switch to ascending'
                        : 'Ascending. Switch to descending'
                    }
                    onClick={() => update({ desc: !query.desc })}
                  >
                    {query.desc ? <SortDescending size={18} /> : <SortAscending size={18} />}
                  </button>
                </div>
                <fieldset className="m-0 flex overflow-hidden rounded-md border border-border-strong p-0">
                  <legend className="sr-only">Cover size</legend>
                  {DENSITIES.map((d) => (
                    <label
                      key={d.value}
                      title={`${d.name} covers (D)`}
                      className={`grid size-9.5 cursor-pointer place-items-center font-mono text-sm has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-focus ${density === d.value ? 'bg-accent-tint text-accent-text' : 'text-text-muted hover:text-text'}`}
                    >
                      <input
                        type="radio"
                        name="density"
                        className="sr-only"
                        aria-label={d.name}
                        checked={density === d.value}
                        onChange={() => set({ density: d.value })}
                      />
                      {d.value.toUpperCase()}
                    </label>
                  ))}
                </fieldset>
              </>
            )}
          </div>

          <div
            className={`flex items-center gap-2 ${pad} ${small ? 'overflow-x-auto whitespace-nowrap [&>*]:shrink-0' : 'flex-wrap'} ${narrowed ? 'min-h-12 py-2' : 'h-4'}`}
          >
            {only && (
              <Chip label="Ticked titles" onRemove={() => useSelection.setState({ only: null })} />
            )}
            {chips.map(({ key, value }) => (
              <Chip
                key={`${key}:${value}`}
                label={`${FACET_LABEL[key]}: ${valueLabel(everything, key, value)}`}
                onRemove={() => update({ filters: toggleFilter(query.filters, key, value) })}
              />
            ))}
            {chips.length > 0 && (
              <button
                type="button"
                className="btn-text text-sm"
                onClick={() => update({ filters: {} })}
              >
                Clear all
              </button>
            )}
            {titles && (
              // Without a search or filter the header already says it; screen readers hear changes here.
              <p
                className={narrowed ? 'm-0 ml-auto font-mono text-sm text-text-muted' : 'sr-only'}
                role="status"
              >
                {results.length === all.length
                  ? plural(all.length, 'title')
                  : `${count(results.length)} of ${plural(all.length, 'title')}`}
              </p>
            )}
          </div>
          <div className={`${pad} ${small ? 'pb-6' : 'pb-16'}`}>{body}</div>
        </main>
        {/* Below what scrolls, not over it, so it never covers a title. */}
        {selecting && titles && status?.subtitles && (
          <SelectBar
            all={everything}
            results={results}
            status={status.subtitles}
            selectAll={selectAll}
            onCancel={() => stopSelecting()}
            onMake={(ticked) => {
              const was = useSelection.getState();
              stopSelecting(true);
              void make(sortTitles(ticked, query.sort, query.desc).map((t) => t.id)).then((ok) => {
                // It didn't work: nothing has to be ticked again.
                if (!ok && !useSelection.getState().on) useSelection.setState(was);
              });
            }}
          />
        )}
      </div>
    </div>
  );
}
