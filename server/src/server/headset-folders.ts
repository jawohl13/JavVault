/** The folders a headset shows: chosen by the user in Settings, or a list made by itself. */
import type { TitleCard } from '../db/library-repo.js';

/** "recent", "all", "genre:<name>", "shelf:<path>" or "actress:<id>". */
export type FolderKey = string;

export interface FolderOption {
  key: FolderKey;
  kind: 'basic' | 'genre' | 'shelf' | 'actress';
  name: string;
  /** An actress's name in Japanese. */
  ja: string | null;
  titles: number;
}

export interface HeadsetFolders {
  /** In the user's order; null = the automatic list. */
  chosen: FolderKey[] | null;
  /** How many folders the automatic list has. */
  automatic: number;
  /** Everything that can be a folder, the one with most titles first within each kind. */
  options: FolderOption[];
}

type Card = Pick<TitleCard, 'id' | 'genres' | 'shelf' | 'actresses' | 'added' | 'release'>;

const RECENT = 40;

export const shelfName = (shelf: string) =>
  shelf
    .replace(/^sett\//, '')
    .split('/')
    .join(' › ');

/** DMM's sales and format labels: true for nearly every title, so useless to browse by. */
const NO_GENRE = /VR|^(Exclusive Distribution|FANZA Exclusive|Set Items|Sale \(limited time\))$/;
/** With many genres, those with fewer titles than this aren't in the automatic list. */
const GENRE_MIN = 5;
const MANY_GENRES = 40;

function tally<T>(titles: T[], values: (t: T) => string[]): [value: string, n: number][] {
  const counts = new Map<string, number>();
  for (const v of titles.flatMap(values)) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const genres = (titles: Pick<Card, 'genres'>[]) =>
  tally(titles, (t) => t.genres.filter((g) => !NO_GENRE.test(g)));

/** The genres of the automatic list, the one with most titles first. */
export function genreFolders(titles: Pick<Card, 'genres'>[]): string[] {
  const all = genres(titles);
  const min = all.length > MANY_GENRES ? GENRE_MIN : 1;
  return all.filter(([, n]) => n >= min).map(([g]) => g);
}

/** "sett/GAL/Alice" is in "sett/GAL" as well. ("sett" itself holds almost everything.) */
const shelves = (shelf: string) => {
  const parts = shelf.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/')).filter((s) => s !== 'sett' && s);
};

export function folderOptions(titles: Card[]): FolderOption[] {
  const people = new Map(titles.flatMap((t) => t.actresses.map((a) => [String(a.id), a] as const)));
  const option = (
    kind: FolderOption['kind'],
    value: string,
    name: string,
    n: number,
    ja: string | null = null,
  ) => ({ key: `${kind}:${value}`, kind, name, ja, titles: n });
  return [
    {
      key: 'recent',
      kind: 'basic',
      name: 'Recently added',
      ja: null,
      titles: Math.min(RECENT, titles.length),
    },
    { key: 'all', kind: 'basic', name: 'All titles', ja: null, titles: titles.length },
    ...genres(titles).map(([g, n]) => option('genre', g, g, n)),
    ...tally(titles, (t) => shelves(t.shelf)).map(([s, n]) => option('shelf', s, shelfName(s), n)),
    ...tally(titles, (t) => t.actresses.map((a) => String(a.id))).map(([id, n]) => {
      const a = people.get(id);
      return option('actress', id, a?.name ?? id, n, a?.ja ?? null);
    }),
  ];
}

/** Recently added, all titles, the common genres, then every shelf that holds titles itself. */
export function automaticFolders(titles: Card[]): FolderKey[] {
  const own = [...new Set(titles.map((t) => t.shelf))].filter(Boolean);
  return [
    'recent',
    'all',
    ...genreFolders(titles).map((g) => `genre:${g}`),
    ...own.sort((a, b) => shelfName(a).localeCompare(shelfName(b))).map((s) => `shelf:${s}`),
  ];
}

export interface Folder<T> {
  name: string;
  items: T[];
}

/** The folders with their titles, newest release first. Empty ones are left out. */
export function buildFolders<T extends Card>(
  titles: T[],
  chosen: readonly FolderKey[] | null | undefined,
): Folder<T>[] {
  const byAdded = [...titles].sort((a, b) => b.added - a.added || a.id.localeCompare(b.id));
  const byRelease = [...byAdded].sort((a, b) => (b.release ?? '').localeCompare(a.release ?? ''));
  const make = (key: FolderKey): Folder<T> => {
    const value = key.slice(key.indexOf(':') + 1);
    if (key === 'recent') return { name: 'Recently added', items: byAdded.slice(0, RECENT) };
    if (key.startsWith('genre:')) {
      return { name: value, items: byRelease.filter((t) => t.genres.includes(value)) };
    }
    if (key.startsWith('shelf:')) {
      const items = byRelease.filter((t) => shelves(t.shelf).includes(value));
      return { name: `Shelf: ${shelfName(value)}`, items };
    }
    if (key.startsWith('actress:')) {
      const items = byRelease.filter((t) => t.actresses.some((a) => String(a.id) === value));
      const name = items[0]?.actresses.find((a) => String(a.id) === value)?.name ?? value;
      return { name, items };
    }
    return { name: 'All titles', items: byRelease };
  };
  const folders = (keys: readonly FolderKey[]) => keys.map(make).filter((f) => f.items.length > 0);
  const own = chosen ? folders(chosen) : folders(automaticFolders(titles));
  // Never an empty library just because everything that was chosen is gone.
  return own.length ? own : folders(['all']);
}
