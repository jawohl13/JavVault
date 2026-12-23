import { CaretDown } from '@phosphor-icons/react';
import { useState } from 'react';
import type { TitleCard } from '../api/types';
import { count } from '../lib/format';
import {
  activeFilters,
  FACET_LABEL,
  FACETS,
  type FacetKey,
  type FacetOption,
  facetOptions,
  type Query,
  toggleFilter,
} from '../lib/library';
import { usePrefs } from '../lib/store';

const TOP = 8;
/** Long lists hide values with no matches; short ones keep them, dimmed, so nothing jumps. */
const LONG: FacetKey[] = ['actress', 'maker', 'label', 'series', 'genre'];

interface Props {
  titles: TitleCard[];
  query: Query;
  onChange: (patch: Partial<Query>) => void;
  /** False when what it is in has that title already. */
  heading?: boolean;
}

function Group({ facet, titles, query, onChange }: Props & { facet: FacetKey }) {
  const { openFacets, set } = usePrefs();
  const [all, setAll] = useState(false);
  const [find, setFind] = useState('');
  const open = openFacets.includes(facet);
  const selected = query.filters[facet] ?? [];
  const long = LONG.includes(facet);
  const label = FACET_LABEL[facet];

  let options: FacetOption[] = [];
  let hidden = 0;
  if (open) {
    options = facetOptions(titles, query, facet);
    if (long) options = options.filter((o) => o.count > 0 || selected.includes(o.value));
    const needle = find.trim().toLowerCase();
    if (needle) {
      options = options.filter((o) => `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(needle));
    } else if (long && !all) {
      const shown = options.filter((o, i) => i < TOP || selected.includes(o.value));
      hidden = options.length - shown.length;
      options = shown;
    }
  }

  return (
    <fieldset
      className="m-0 min-w-0 border-0 border-b border-border p-0 pb-2"
      data-testid={`facet-${facet}`}
    >
      <legend className="float-left w-full p-0">
        <button
          type="button"
          aria-expanded={open}
          className="filter-row caps flex h-10 w-full items-center justify-between rounded-md px-2 hover:text-text"
          onClick={() =>
            set({
              openFacets: open ? openFacets.filter((f) => f !== facet) : [...openFacets, facet],
            })
          }
        >
          <span>
            {label}
            {selected.length > 0 && <span className="text-accent-text"> · {selected.length}</span>}
          </span>
          <CaretDown
            size={14}
            aria-hidden
            className={`transition-transform duration-140 ${open ? '' : '-rotate-90'}`}
          />
        </button>
      </legend>
      {open && (
        <div className="clear-both">
          {long && (
            <input
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder={`Find ${label.toLowerCase()}…`}
              aria-label={`Find ${label.toLowerCase()}`}
              className="mb-1 h-9 w-full rounded-md border border-border-strong bg-surface-2 px-2.5 text-sm placeholder:text-text-faint"
            />
          )}
          {options.map((o) => {
            const checked = selected.includes(o.value);
            const dead = o.count === 0 && !checked;
            return (
              <label
                key={o.value}
                className={`filter-row flex min-h-8 items-center gap-2 rounded-md pr-2 has-focus-visible:outline-2 has-focus-visible:outline-focus ${dead ? 'text-text-faint' : 'cursor-pointer hover:bg-surface-2'}`}
                style={{ paddingLeft: `${8 + o.depth * 18}px` }}
              >
                <input
                  type="checkbox"
                  className="m-0 size-4 shrink-0 accent-accent"
                  checked={checked}
                  disabled={dead}
                  onChange={() =>
                    onChange({ filters: toggleFilter(query.filters, facet, o.value) })
                  }
                />
                <span
                  className={`min-w-0 flex-1 truncate ${checked ? 'font-medium' : ''}`}
                  title={o.label}
                >
                  {o.label}
                </span>
                <span className="font-mono text-label text-text-faint tabular-nums">
                  {count(o.count)}
                </span>
              </label>
            );
          })}
          {find && options.length === 0 && (
            <p className="m-0 px-2 py-2 text-sm text-text-muted">
              No {label.toLowerCase()} matches “{find}”.
            </p>
          )}
          {(hidden > 0 || (all && !find)) && (
            <button
              type="button"
              className="btn-text px-2 py-1 text-sm"
              onClick={() => setAll(!all)}
            >
              {all ? 'Show fewer' : `Show ${count(hidden)} more`}
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}

export function Filters(props: Props) {
  const { titles, query, onChange, heading = true } = props;
  // Only worth showing while something isn't fully scraped.
  const incomplete = titles.some((t) => t.status !== 'scraped');
  const facets = FACETS.filter((f) => f !== 'status' || incomplete || query.filters.status);
  const any = activeFilters(query.filters).length > 0;
  return (
    <>
      <div className={`flex h-10 items-center px-2 ${heading ? 'justify-between' : 'justify-end'}`}>
        {heading && <h2 className="m-0 font-display text-lg font-bold">Filters</h2>}
        {any && (
          <button
            type="button"
            className="btn-text text-sm"
            onClick={() => onChange({ filters: {} })}
          >
            Clear all
          </button>
        )}
      </div>
      {facets.map((f) => (
        <Group key={f} facet={f} {...props} />
      ))}
    </>
  );
}
