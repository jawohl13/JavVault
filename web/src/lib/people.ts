/** Actresses, worked out from the title list the app already has. */
import type { TitleCard } from '../api/types';
import { resolution } from './format';

export interface ActressStats {
  /** The actress filter value (her numeric id as text). */
  id: string;
  name: string;
  ja: string | null;
  titles: number;
  eightK: number;
  size: number;
  /** Release years of her oldest and newest titles. */
  first: string | null;
  last: string | null;
  /** Her newest release date, for sorting. */
  latest: string | null;
  shelves: { value: string; count: number }[];
}

export function actressStats(titles: TitleCard[]): ActressStats[] {
  const out = new Map<string, ActressStats & { shelfCounts: Map<string, number> }>();
  for (const t of titles) {
    for (const a of t.actresses) {
      const id = String(a.id);
      let s = out.get(id);
      if (!s) {
        s = {
          id,
          name: a.name,
          ja: a.ja,
          titles: 0,
          eightK: 0,
          size: 0,
          first: null,
          last: null,
          latest: null,
          shelves: [],
          shelfCounts: new Map(),
        };
        out.set(id, s);
      }
      s.titles++;
      s.size += t.size;
      if (resolution(t.width) === '8K') s.eightK++;
      if (t.release) {
        const y = t.release.slice(0, 4);
        if (!s.first || y < s.first) s.first = y;
        if (!s.last || y > s.last) s.last = y;
        if (!s.latest || t.release > s.latest) s.latest = t.release;
      }
      s.shelfCounts.set(t.shelf, (s.shelfCounts.get(t.shelf) ?? 0) + 1);
    }
  }
  return [...out.values()].map(({ shelfCounts, ...s }) => ({
    ...s,
    shelves: [...shelfCounts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
  }));
}

/** "2019–2025", "2023", or "" */
export const years = (a: Pick<ActressStats, 'first' | 'last'>): string =>
  !a.first ? '' : a.first === a.last ? a.first : `${a.first}–${a.last}`;

/** Lower case, no spaces or dashes, long vowels written short: "Yūri Ōtsuka" ≈ "yuri ootsuka". */
export function foldName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0304\u0302]/g, '')
    .toLowerCase()
    .replace(/[\s\-_.'’·]/g, '')
    .replace(/ou/g, 'o')
    .replace(/oo/g, 'o')
    .replace(/uu/g, 'u');
}

export const matchesActress = (a: Pick<ActressStats, 'name' | 'ja'>, q: string): boolean => {
  const want = foldName(q);
  return !want || [a.name, a.ja].some((n) => n && foldName(n).includes(want));
};

export type ActressSort = 'titles' | 'name' | 'latest';

export function sortActresses(list: ActressStats[], sort: ActressSort): ActressStats[] {
  const byName = (a: ActressStats, b: ActressStats) => a.name.localeCompare(b.name);
  return [...list].sort((a, b) => {
    if (sort === 'name') return byName(a, b);
    if (sort === 'latest') return (b.latest ?? '').localeCompare(a.latest ?? '') || byName(a, b);
    return b.titles - a.titles || byName(a, b);
  });
}
