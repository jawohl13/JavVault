import { MagnifyingGlass, X } from '@phosphor-icons/react';
import { type ReactNode, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { count, plural } from '../lib/format';
import { useHotkeys, useScopedTitles } from '../lib/hooks';
import { SCOPE_LABEL } from '../lib/library';
import {
  type ActressSort,
  type ActressStats,
  actressStats,
  matchesActress,
  sortActresses,
  years,
} from '../lib/people';
import { isSmall, useLayout } from '../lib/remote';
import { usePrefs } from '../lib/store';
import { ScopeSwitch } from './ScopeSwitch';

const SORTS: Record<ActressSort, string> = {
  titles: 'Most titles',
  name: 'Name',
  latest: 'Latest release',
};
const isSort = (s: string | null): s is ActressSort => !!s && Object.hasOwn(SORTS, s);

export const actressHref = (id: string) => `/?actress=${encodeURIComponent(id)}`;

/** Her portrait, or the first letter of her name when there is none. */
export function Portrait({
  a,
  width,
  height,
  className = '',
  letter = 'text-2xl',
}: {
  a: Pick<ActressStats, 'id' | 'name' | 'ja'>;
  width: number;
  height: number;
  className?: string;
  letter?: string;
}) {
  return (
    <span
      className={`grid aspect-[3/4] place-items-center overflow-hidden rounded-sm border border-border-strong bg-surface-2 shadow-cover ${className}`}
    >
      <span
        className={`col-start-1 row-start-1 font-display font-extrabold text-text-muted ${letter}`}
        aria-hidden="true"
      >
        {(a.ja ?? a.name).slice(0, 1).toUpperCase()}
      </span>
      <img
        // A new actress gets a new picture: one that failed before stays hidden otherwise.
        key={a.id}
        src={`/img/actresses/${a.id}.jpg`}
        alt=""
        width={width}
        height={height}
        loading="lazy"
        className="pic col-start-1 row-start-1 size-full object-cover"
        onError={(e) => {
          e.currentTarget.hidden = true;
        }}
      />
    </span>
  );
}

function Message({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-140 py-20 text-center text-text-muted [&>p]:mb-4">
      <h2 className="mt-0 mb-2 font-display text-xl font-bold text-text">{heading}</h2>
      {children}
    </div>
  );
}

/** Everyone in the library; each card opens the library filtered to her titles. */
export function Actresses() {
  const { titles, all: everything, scope, error, isPending, refetch } = useScopedTitles();
  const set = usePrefs((s) => s.set);
  const layout = useLayout();
  const remote = layout !== 'pc';
  const small = isSmall(layout);
  const columns = small
    ? 'grid-cols-[repeat(auto-fill,minmax(100px,1fr))] gap-x-3 gap-y-5'
    : 'grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-x-4 gap-y-6';
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const box = useRef<HTMLInputElement>(null);
  const q = params.get('q') ?? '';
  const sort: ActressSort = isSort(params.get('sort'))
    ? (params.get('sort') as ActressSort)
    : 'titles';
  const multi = params.get('multi') === '1';

  const change = (key: string, value: string | null) => {
    const p = new URLSearchParams(params);
    if (value) p.set(key, value);
    else p.delete(key);
    setParams(p, { replace: true });
  };

  useHotkeys({ '/': () => box.current?.focus() }, true);

  const all = actressStats(titles ?? []);
  const shown = sortActresses(
    all.filter((a) => (!multi || a.titles > 1) && matchesActress(a, q)),
    sort,
  );
  const repeat = all.filter((a) => a.titles > 1).length;

  let body: ReactNode;
  if (isPending) {
    body = (
      <ul className={`m-0 grid list-none p-0 ${columns}`} aria-hidden="true">
        {Array.from({ length: 16 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders
          <li key={i}>
            <div className="aspect-[3/4] rounded-sm bg-skeleton" />
            <div className="mt-3 h-2.5 w-3/5 rounded-xs bg-skeleton" />
            <div className="mt-2 h-2.5 w-2/5 rounded-xs bg-skeleton" />
          </li>
        ))}
      </ul>
    );
  } else if (error) {
    body = (
      <Message heading="Can’t reach the library">
        <p>{error.message}</p>
        <button type="button" className="btn" onClick={() => void refetch()}>
          Try again
        </button>
      </Message>
    );
  } else if (all.length === 0 && scope !== 'both' && everything?.some((t) => t.actresses.length)) {
    body = (
      <Message heading={`No actresses in ${scope === 'vr' ? 'VR' : 'standard'} titles yet`}>
        <button type="button" className="btn" onClick={() => set({ scope: 'both' })}>
          Show all
        </button>
      </Message>
    );
  } else if (all.length === 0) {
    body = (
      <Message heading="No actresses yet">
        {remote ? (
          <p>Names and photos come with each title’s details, which the PC looks up.</p>
        ) : (
          <>
            <p>Names and photos come with each title’s details. Fetch them from the Queue.</p>
            <Link to="/queue" className="btn">
              Go to the Queue
            </Link>
          </>
        )}
      </Message>
    );
  } else if (shown.length === 0) {
    body = (
      <Message heading={q ? `No actress matches “${q}”` : 'No actresses match'}>
        <p>Try part of the name, in English letters or Japanese.</p>
        <div className="flex flex-wrap justify-center gap-2">
          {q && (
            <button type="button" className="btn" onClick={() => change('q', null)}>
              Clear search
            </button>
          )}
          {multi && (
            <button type="button" className="btn" onClick={() => change('multi', null)}>
              Show everyone
            </button>
          )}
        </div>
      </Message>
    );
  } else {
    body = (
      <ul className={`m-0 grid list-none p-0 ${columns}`}>
        {shown.map((a) => (
          <li key={a.id}>
            <Link
              to={actressHref(a.id)}
              data-testid="actress-card"
              className="group block text-text no-underline"
            >
              <Portrait
                a={a}
                width={150}
                height={200}
                letter="text-[48px]"
                className="w-full transition-shadow group-hover:shadow-glow group-focus-visible:shadow-glow"
              />
              <span
                className={`mt-2 ${small ? 'line-clamp-2' : 'block truncate'} font-display text-base font-semibold group-hover:text-accent-text`}
              >
                {a.name}
              </span>
              {a.ja && a.ja !== a.name && (
                <span lang="ja" className="block truncate text-sm text-text-muted">
                  {a.ja}
                </span>
              )}
              <span className="block font-mono text-xs text-text-faint">
                {[plural(a.titles, 'title'), years(a)].filter(Boolean).join(' · ')}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <main
      className={`relative min-w-0 flex-1 overflow-y-auto ${small ? 'pt-[calc(8px+env(safe-area-inset-top))] pr-[calc(16px+env(safe-area-inset-right))] pb-6 pl-4' : 'px-6 pt-5 pb-16'}`}
    >
      {/* On a phone the title says nothing about what this is. */}
      {!remote && <title>Actresses</title>}
      {small && (
        <div className="mb-3 flex">
          <ScopeSwitch row />
        </div>
      )}
      <header className="flex flex-wrap items-end gap-x-6 gap-y-1">
        <h1 className="m-0 font-display text-2xl font-extrabold">Actresses</h1>
        {scope !== 'both' && !small && (
          <span className="badge mb-2">{SCOPE_LABEL[scope]} only</span>
        )}
        {titles && all.length > 0 && (
          <p className="mt-0 mb-1.5 font-mono text-sm text-text-muted">
            {count(all.length)} · {count(repeat)} in more than one title
          </p>
        )}
      </header>
      <div className="mt-4 mb-6 flex flex-wrap items-center gap-x-4 gap-y-3">
        <search className="relative min-w-60 flex-1 basis-80 lg:max-w-110">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const [only] = shown;
              if (shown.length === 1 && only) navigate(actressHref(only.id));
            }}
          >
            <MagnifyingGlass
              size={18}
              aria-hidden
              className="pointer-events-none absolute top-2.75 left-3 text-text-faint"
            />
            <input
              ref={box}
              value={q}
              onChange={(e) => change('q', e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                if (q) change('q', null);
                else e.currentTarget.blur();
              }}
              aria-label="Find an actress"
              placeholder="Find an actress (any name)"
              className="h-10 w-full rounded-md border border-border-strong bg-surface-2 pr-10 pl-10 placeholder:text-text-faint"
            />
            {q ? (
              <button
                type="button"
                aria-label="Clear search"
                className="absolute top-1 right-1 grid size-8 place-items-center rounded-md text-text-muted hover:text-text"
                onClick={() => {
                  change('q', null);
                  box.current?.focus();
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
        <label className="sr-only" htmlFor="actress-sort">
          Sort by
        </label>
        <select
          id="actress-sort"
          value={sort}
          onChange={(e) => change('sort', e.target.value === 'titles' ? null : e.target.value)}
          className="h-10 rounded-md border border-border-strong bg-surface-1 px-3"
        >
          {Object.entries(SORTS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <label className="flex min-h-10 items-center gap-2">
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={multi}
            onChange={(e) => change('multi', e.target.checked ? '1' : null)}
          />
          Only actresses with 2+ titles
        </label>
        {titles && (
          // With everyone shown the header already says it.
          <p
            className={
              q || multi || shown.length !== all.length
                ? 'm-0 ml-auto font-mono text-sm text-text-muted'
                : 'sr-only'
            }
            role="status"
          >
            {shown.length === all.length
              ? count(all.length)
              : `${count(shown.length)} of ${count(all.length)}`}
          </p>
        )}
      </div>
      {body}
    </main>
  );
}
