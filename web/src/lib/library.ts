/** Filtering, facet counts, search and sorting — plain functions over the full title list. */
import type { TitleCard } from '../api/types';
import { resolution, shelfLabel } from './format';

/** What the switch at the top of the rail shows. Not a filter: clearing filters leaves it. */
export type Scope = 'vr' | 'nonvr' | 'both';
export const SCOPE_LABEL: Record<Scope, string> = { vr: 'VR', nonvr: 'Standard', both: 'All' };
export const inScope = (titles: TitleCard[], scope: Scope): TitleCard[] =>
  scope === 'both' ? titles : titles.filter((t) => t.vr === (scope === 'vr'));

export const FACETS = [
  'shelf',
  'actress',
  'maker',
  'label',
  'series',
  'genre',
  'year',
  'res',
  'subs',
  'parts',
  'status',
] as const;
export type FacetKey = (typeof FACETS)[number];
export type Filters = Partial<Record<FacetKey, string[]>>;

export const SORTS = {
  release: 'Release date',
  added: 'Date added',
  title: 'Title',
  id: 'ID',
  size: 'Size',
  length: 'Length',
} as const;
export type SortKey = keyof typeof SORTS;

/** The sort menu in the user's order. Choices that order doesn't know (yet) come last. */
export function sortMenu(order: readonly SortKey[]): SortKey[] {
  const all = Object.keys(SORTS) as SortKey[];
  return [...new Set([...order.filter((k) => all.includes(k)), ...all])];
}

export interface Query {
  filters: Filters;
  q: string;
  sort: SortKey;
  desc: boolean;
}

export const FACET_LABEL: Record<FacetKey, string> = {
  shelf: 'Shelf',
  actress: 'Actress',
  maker: 'Maker',
  label: 'Label',
  series: 'Series',
  genre: 'Genre',
  year: 'Year',
  res: 'Resolution',
  subs: 'Subtitles',
  parts: 'Parts',
  status: 'Status',
};

const VALUE_LABEL: Partial<Record<FacetKey, Record<string, string>>> = {
  subs: { yes: 'Has .srt', no: 'No .srt' },
  status: {
    scraped: 'Complete',
    'cover-only': 'Cover only',
    pending: 'Not scraped yet',
    failed: 'Scrape failed',
    'not-found': 'Not found',
  },
};

const partsBucket = (n: number) => (n <= 1 ? '1' : n <= 3 ? '2–3' : n <= 5 ? '4–5' : '6+');

/** "sett/GAL/Alice" belongs to both "sett/GAL" and "sett/GAL/Alice". */
export function shelfValues(shelf: string): string[] {
  const segs = shelf.split('/');
  return segs.map((_, i) => segs.slice(0, i + 1).join('/')).filter((p) => p !== 'sett');
}

export function facetValues(t: TitleCard, key: FacetKey): string[] {
  const one = (v: string | null) => (v ? [v] : []);
  switch (key) {
    case 'shelf':
      return shelfValues(t.shelf);
    case 'actress':
      return t.actresses.map((a) => String(a.id));
    case 'maker':
      return one(t.maker);
    case 'label':
      return one(t.labelName);
    case 'series':
      return one(t.series);
    case 'genre':
      return t.genres;
    case 'year':
      return one(t.release?.slice(0, 4) ?? null);
    case 'res':
      return one(resolution(t.width));
    case 'subs':
      return [t.srt > 0 ? 'yes' : 'no'];
    case 'parts':
      return [partsBucket(t.parts)];
    case 'status':
      return [t.status];
  }
}

/** OR within a facet, AND across facets. */
function matchesFacets(t: TitleCard, filters: Filters, except?: FacetKey): boolean {
  for (const key of FACETS) {
    const wanted = filters[key];
    if (!wanted?.length || key === except) continue;
    const have = facetValues(t, key);
    if (!wanted.some((v) => have.includes(v))) return false;
  }
  return true;
}

/** "SAVR-271", "savr271", "savr00271" → "savr271" */
export const compactId = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/([a-z])0+(?=\d)/g, '$1');

const haystacks = new WeakMap<TitleCard, string>();
function haystack(t: TitleCard): string {
  let h = haystacks.get(t);
  if (h === undefined) {
    h = [
      t.dvdId,
      t.title,
      t.titleJa,
      ...t.actresses.flatMap((a) => [a.name, a.ja]),
      t.maker,
      t.labelName,
      t.series,
      ...t.genres,
      shelfLabel(t.shelf),
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    haystacks.set(t, h);
  }
  return h;
}

export function matchesSearch(t: TitleCard, q: string): boolean {
  const text = q.trim().toLowerCase();
  if (!text) return true;
  const id = compactId(text);
  if (/[a-z]\d/.test(id) && t.dvdId && compactId(t.dvdId).includes(id)) return true;
  const h = haystack(t);
  return text.split(/\s+/).every((w) => h.includes(w));
}

/** The one title whose ID is exactly what was typed, if any. */
export const exactId = (titles: TitleCard[], q: string): TitleCard | undefined => {
  const id = compactId(q);
  return id ? titles.find((t) => t.dvdId && compactId(t.dvdId) === id) : undefined;
};

export const matchTitles = (titles: TitleCard[], query: Pick<Query, 'filters' | 'q'>) =>
  titles.filter((t) => matchesFacets(t, query.filters) && matchesSearch(t, query.q));

function byId(a: TitleCard, b: TitleCard): number {
  if (!a.dvdId !== !b.dvdId) return a.dvdId ? -1 : 1;
  return (
    (a.label ?? '').localeCompare(b.label ?? '') ||
    (a.number ?? 0) - (b.number ?? 0) ||
    a.title.localeCompare(b.title)
  );
}

const SORT_VALUE: Record<
  Exclude<SortKey, 'id' | 'title'>,
  (t: TitleCard) => string | number | null
> = {
  release: (t) => t.release,
  added: (t) => t.added,
  size: (t) => t.size,
  length: (t) => t.duration,
};

export function sortTitles(titles: TitleCard[], sort: SortKey, desc: boolean): TitleCard[] {
  const dir = desc ? -1 : 1;
  return [...titles].sort((a, b) => {
    if (sort === 'id') return byId(a, b) * (a.dvdId && b.dvdId ? dir : 1);
    if (sort === 'title') return a.title.localeCompare(b.title) * dir || byId(a, b);
    const [x, y] = [SORT_VALUE[sort](a), SORT_VALUE[sort](b)];
    if (x === y) return byId(a, b);
    if (x === null) return 1; // unknown values always go last
    if (y === null) return -1;
    return (x < y ? -1 : 1) * dir;
  });
}

export interface FacetOption {
  value: string;
  label: string;
  sub?: string | null;
  count: number;
  depth: number;
}

const ORDERED: Partial<Record<FacetKey, string[]>> = {
  res: ['8K', '7K', '6K', '5K', '4K', 'HD'],
  subs: ['yes', 'no'],
  parts: ['1', '2–3', '4–5', '6+'],
};

/**
 * Options for one facet. Counts apply every other filter but not the facet's own, so they say
 * "how many would I get if I picked this".
 */
export function facetOptions(
  titles: TitleCard[],
  query: Pick<Query, 'filters' | 'q'>,
  key: FacetKey,
): FacetOption[] {
  const counts = new Map<string, number>();
  const people = new Map<string, { name: string; ja: string | null }>();
  for (const t of titles) {
    const hit = matchesFacets(t, query.filters, key) && matchesSearch(t, query.q);
    for (const v of facetValues(t, key)) counts.set(v, (counts.get(v) ?? 0) + (hit ? 1 : 0));
    if (key === 'actress') for (const a of t.actresses) people.set(String(a.id), a);
  }
  const options = [...counts].map(([value, count]): FacetOption => {
    const person = people.get(value);
    if (person) return { value, label: person.name, sub: person.ja, count, depth: 0 };
    if (key === 'shelf') {
      const segs = shelfLabel(value).split(' › ');
      return { value, label: segs.at(-1) ?? value, count, depth: segs.length - 1 };
    }
    return { value, label: VALUE_LABEL[key]?.[value] ?? value, count, depth: 0 };
  });
  const order = ORDERED[key];
  if (order) return options.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
  if (key === 'year') return options.sort((a, b) => b.value.localeCompare(a.value));
  if (key === 'shelf') return options.sort((a, b) => a.value.localeCompare(b.value));
  return options.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Human label for an applied filter chip. */
export function valueLabel(titles: TitleCard[], key: FacetKey, value: string): string {
  if (key === 'actress') {
    for (const t of titles) {
      const a = t.actresses.find((x) => String(x.id) === value);
      if (a) return a.name;
    }
    return `#${value}`;
  }
  return key === 'shelf' ? shelfLabel(value) : (VALUE_LABEL[key]?.[value] ?? value);
}

// ── Choosing titles for subtitles ───────────────────────────────────────────────────────────

/** Why a title can't be ticked, or null. */
export function noTick(t: TitleCard): string | null {
  if (t.subs === 'waiting') return 'In the queue';
  return t.subsAllowed ? null : 'Folder not allowed';
}
export const canTick = (t: TitleCard): boolean => noTick(t) === null;

/** The titles that can be ticked from one to another, in the order shown. */
export function rangeIds(results: TitleCard[], from: string | null, to: string): string[] {
  const a = results.findIndex((t) => t.id === from);
  const b = results.findIndex((t) => t.id === to);
  if (b < 0) return [];
  const [lo, hi] = a < 0 ? [b, b] : a < b ? [a, b] : [b, a];
  return results
    .slice(lo, hi + 1)
    .filter(canTick)
    .map((t) => t.id);
}

/** What would be made for the ticked titles. */
export function selectionSums(titles: TitleCard[], ids: ReadonlySet<string>) {
  const ticked = titles.filter((t) => ids.has(t.id) && canTick(t));
  const sum = (of: (t: TitleCard) => number) => ticked.reduce((s, t) => s + of(t), 0);
  return {
    ticked,
    videos: sum((t) => t.noEnglish || t.parts),
    seconds: sum((t) => (t.noEnglish ? t.noEnglishSeconds : t.duration)),
    /** Videos that keep the English they have: only the others of their title are made. */
    kept: sum((t) => (t.noEnglish ? Math.max(0, t.parts - t.noEnglish) : 0)),
    /** Videos that have English already and get it again. */
    again: sum((t) => (t.noEnglish ? 0 : t.parts)),
  };
}

// ── URL ⇄ query ────────────────────────────────────────────────────────────────────────────

const isSort = (s: string): s is SortKey => s in SORTS;
/** Dates, sizes and lengths are most useful newest/biggest first; names A→Z. */
export const defaultDesc = (s: SortKey): boolean => s !== 'title' && s !== 'id';

/** `usual`: how the library is sorted when the address doesn't say. */
export function parseQuery(p: URLSearchParams, usual: SortKey = 'release'): Query {
  const filters: Filters = {};
  for (const key of FACETS) {
    const v = p.getAll(key).filter(Boolean);
    if (v.length) filters[key] = v;
  }
  const [name = '', dir] = (p.get('sort') ?? '').split('.');
  const sort = isSort(name) ? name : usual;
  const desc = dir === 'asc' ? false : dir === 'desc' ? true : defaultDesc(sort);
  return { filters, q: p.get('q') ?? '', sort, desc };
}

export function toParams(q: Query, usual: SortKey = 'release'): URLSearchParams {
  const p = new URLSearchParams();
  for (const key of FACETS) for (const v of q.filters[key] ?? []) p.append(key, v);
  if (q.q) p.set('q', q.q);
  if (q.sort !== usual || q.desc !== defaultDesc(usual)) {
    p.set('sort', `${q.sort}.${q.desc ? 'desc' : 'asc'}`);
  }
  return p;
}

export function toggleFilter(filters: Filters, key: FacetKey, value: string): Filters {
  const now = filters[key] ?? [];
  const next = now.includes(value) ? now.filter((v) => v !== value) : [...now, value];
  const out = { ...filters };
  if (next.length) out[key] = next;
  else delete out[key];
  return out;
}

export const activeFilters = (filters: Filters): { key: FacetKey; value: string }[] =>
  FACETS.flatMap((key) => (filters[key] ?? []).map((value) => ({ key, value })));
