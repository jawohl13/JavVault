import {
  ArrowLeft,
  Copy,
  Files,
  MagnifyingGlassMinus,
  Question,
  Warning,
} from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api/client';
import type { IdentityInfo, ReviewReason } from '../api/types';
import { plural } from '../lib/format';
import { useHotkeys, useMediaQuery, useStatus } from '../lib/hooks';
import { type Duplicate, DuplicatePanel } from './DuplicatePanel';
import { IdPicker, REASON } from './IdPicker';

type Entry =
  | { id: string; reason: ReviewReason; text: string; info: IdentityInfo }
  | { id: string; reason: Duplicate['reason']; text: string; dup: Duplicate };

const LABEL: Record<Entry['reason'], string> = {
  ...REASON,
  duplicate: 'Same ID in more than one folder',
  'same-file': 'Same file twice?',
};

const ICON: Record<Entry['reason'], typeof Question> = {
  duplicate: Copy,
  'same-file': Files,
  conflict: Warning,
  'no-id': Question,
  'not-found': MagnifyingGlassMinus,
  'cover-only': MagnifyingGlassMinus,
};

type Filter = ReviewReason | 'duplicate' | 'all';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'conflict', label: 'Disagree' },
  { value: 'no-id', label: 'No ID' },
  { value: 'not-found', label: 'Not found' },
  { value: 'cover-only', label: 'Cover only' },
  { value: 'duplicate', label: 'Duplicates' },
];

const passes = (e: Entry, f: Filter) =>
  f === 'all' || e.reason === f || (f === 'duplicate' && 'dup' in e);

/** Titles whose ID needs a decision, one after the other, like an inbox. */
export function Review() {
  const review = useQuery({ queryKey: ['review'], queryFn: api.review });
  const dups = useQuery({ queryKey: ['duplicates'], queryFn: api.duplicates });
  const error = review.error ?? dups.error;
  const isPending = review.isPending || dups.isPending;
  const items: Entry[] | undefined = review.data &&
    dups.data && [
      ...review.data.flatMap((i): Entry[] =>
        i.reason ? [{ id: i.id, reason: i.reason, text: i.dvdId ?? i.file, info: i }] : [],
      ),
      ...dups.data.titles.map(
        (t): Entry => ({
          id: t.group,
          reason: 'duplicate',
          text: t.id,
          dup: { reason: 'duplicate', group: t.group, title: t },
        }),
      ),
      ...dups.data.sameSize.map(
        (g): Entry => ({
          id: g.group,
          reason: 'same-file',
          text: g.files.map((f) => f.name).join(', '),
          dup: { reason: 'same-file', group: g.group, same: g },
        }),
      ),
    ];
  const { data: status } = useStatus();
  const wide = useMediaQuery('(min-width: 1024px)');
  const [params] = useSearchParams();
  const [wanted, setFilter] = useState<Filter>(
    params.get('reason') === 'duplicate' ? 'duplicate' : 'all',
  );
  // The last one of its kind was decided on: then its button is gone too.
  const filter = items?.some((i) => passes(i, wanted)) ? wanted : 'all';
  const [activeId, setActiveId] = useState<string | null>(null);
  // On a narrow window the list and the decision take turns.
  const [showPanel, setShowPanel] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const shown = (items ?? []).filter((i) => passes(i, filter));
  const active = shown.find((i) => i.id === activeId) ?? shown[0];
  const at = active ? shown.indexOf(active) : -1;
  const panelVisible = wide || showPanel;

  const select = (item: Entry | undefined, focus: 'list' | 'panel' | null) => {
    if (!item) return;
    setActiveId(item.id);
    if (focus === 'panel') {
      setShowPanel(true);
      requestAnimationFrame(() => heading.current?.focus());
    }
    if (focus === 'list') {
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(item.id)}"]`)?.focus(),
      );
    }
  };
  /** After a decision: on to the next one (it is gone from the list once saved). */
  const next = () => select(shown[at + 1] ?? shown[at - 1], 'panel');

  const skip = () => select(shown[at + 1] ?? shown[0], 'panel');

  const radio = (e: KeyboardEvent) =>
    e.target instanceof HTMLInputElement && e.target.type === 'radio';
  useHotkeys({
    arrowdown: (e) => (radio(e) ? false : select(shown[at + 1], 'list')),
    arrowup: (e) => (radio(e) ? false : select(shown[at - 1], 'list')),
  });

  const total = status?.counts.titles ?? 0;
  return (
    <main className="relative min-w-0 flex-1 overflow-y-auto px-6 pt-5 pb-16">
      <title>Issues</title>
      <header className="flex flex-wrap items-end gap-x-4 gap-y-1">
        <h1 className="m-0 font-display text-2xl font-extrabold">Issues</h1>
        {items && (
          <p className="mt-0 mb-1.5 font-mono text-sm text-text-muted" role="status">
            {items.length ? `${plural(items.length, 'title')} to check` : 'Nothing to check'}
          </p>
        )}
      </header>

      {isPending && <p className="text-text-muted">Loading…</p>}
      {error && <p className="text-danger">{error.message}</p>}
      {items && items.length === 0 && (
        <div className="mx-auto max-w-140 py-20 text-center text-text-muted">
          <h2 className="mt-0 mb-2 font-display text-xl font-bold text-text">No issues</h2>
          <p className="mb-4">All {plural(total, 'ID')} are confirmed.</p>
          <Link className="btn" to="/">
            Back to the library
          </Link>
        </div>
      )}

      {items && items.length > 0 && (
        <div className="mt-5 grid items-start gap-6 lg:grid-cols-[340px_1fr]">
          {!(showPanel && !wide) && (
            <section aria-label="Titles to check">
              <fieldset className="m-0 mb-3 flex min-w-0 flex-wrap gap-1 border-0 p-0">
                <legend className="sr-only">Show</legend>
                {FILTERS.filter((f) => items.some((i) => passes(i, f.value))).map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={filter === f.value}
                    className={`h-8 rounded-md px-3 text-sm ${filter === f.value ? 'bg-accent-tint text-accent-text' : 'text-text-muted hover:bg-surface-2'}`}
                    onClick={() => setFilter(f.value)}
                  >
                    {f.label}
                  </button>
                ))}
              </fieldset>
              <ul ref={list} className="m-0 grid list-none gap-1 p-0">
                {shown.map((i) => {
                  const Icon = ICON[i.reason];
                  const current = i === active;
                  return (
                    <li key={i.id}>
                      <button
                        type="button"
                        data-id={i.id}
                        aria-current={current ? 'true' : undefined}
                        className={`flex w-full items-start gap-3 rounded-md border-l-3 px-3 py-2 text-left ${current ? 'border-accent bg-surface-2' : 'border-transparent hover:bg-surface-1'}`}
                        onClick={() => select(i, wide ? null : 'panel')}
                      >
                        <Icon size={18} className="mt-0.5 shrink-0 text-text-muted" aria-hidden />
                        <span className="min-w-0">
                          <span className="block text-sm font-medium">{LABEL[i.reason]}</span>
                          <span className="block truncate font-mono text-sm text-text-muted">
                            {i.text}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-4 text-sm text-text-muted">
                ↑ ↓ move · 1–3 pick · E type an ID · Enter confirm · H don’t list · K keep both · S
                skip
              </p>
            </section>
          )}
          {active && panelVisible && (
            <section aria-label="Decision" className="rounded-lg bg-surface-1 p-5">
              {!wide && (
                <button
                  type="button"
                  className="btn mb-4"
                  onClick={() => {
                    setShowPanel(false);
                    select(active, 'list');
                  }}
                >
                  <ArrowLeft size={18} aria-hidden /> All titles
                </button>
              )}
              {'dup' in active ? (
                <DuplicatePanel
                  key={active.id}
                  item={active.dup}
                  headingRef={heading}
                  onDone={next}
                  onUndone={() => setActiveId(active.id)}
                  onSkip={skip}
                />
              ) : (
                <IdPicker
                  key={active.id}
                  info={active.info}
                  headingRef={heading}
                  onDone={next}
                  onUndone={(id) => setActiveId(id)}
                  onSkip={skip}
                />
              )}
            </section>
          )}
        </div>
      )}
    </main>
  );
}
