import { describe, expect, it } from 'vitest';
import { parsePath } from '../src/App';
import { geometry, moveIndex } from '../src/components/Grid';
import {
  bytes,
  clock,
  hasJapanese,
  plural,
  resolution,
  runtime,
  shelfLabel,
} from '../src/lib/format';
import {
  exactId,
  type Filters,
  facetOptions,
  inScope,
  matchesSearch,
  matchTitles,
  parseQuery,
  type Query,
  sortTitles,
  toggleFilter,
  toParams,
  valueLabel,
} from '../src/lib/library';
import { partFacts } from '../src/lib/playback';
import { card, clip, part } from './server';

const a = card({ id: 'SAVR-271', size: 3 });
const b = card({
  id: 'DSVR-1482',
  width: 5760,
  shelf: 'sett/GAL/Kokono',
  size: 1,
  release: null,
  actresses: [{ id: 2, name: 'Hana Sample', ja: '見本花' }],
  genres: ['Drama', 'Office'],
});
const c = clip({ size: 2, width: 8192 });
const all = [a, b, c];
const ids = (l: { id: string }[]) => l.map((t) => t.id);

describe('format', () => {
  it('writes sizes, times and names for people', () => {
    expect(bytes(7.2 * 1024 ** 4)).toBe('7.2 TB');
    expect(bytes(3.34 * 1024 ** 3)).toBe('3.3 GB');
    expect(bytes(1)).toBe('1 MB');
    expect([clock(74), clock(3729), clock(-1)]).toEqual(['1:14', '1:02:09', '0:00']);
    expect([runtime(20), runtime(2880), runtime(10920)]).toEqual(['20 sec', '48 min', '3 h 02 m']);
    const widths = [8192, 6800, 5760, 5400, 3840, 1920, 0];
    expect(widths.map(resolution)).toEqual(['8K', '7K', '6K', '5K', '4K', 'HD', null]);
    expect([plural(1, 'part'), plural(1450, 'part')]).toEqual(['1 part', '1,450 parts']);
    expect([shelfLabel('sett/GAL/Alice'), shelfLabel('non')]).toEqual(['GAL › Alice', 'non']);
    expect([hasJapanese('見本'), hasJapanese('abc')]).toEqual([true, false]);
  });

  it('describes a video file', () => {
    expect(partFacts(part(1))).toEqual(['8K', '60 fps', 'HEVC', 'Side by side']);
    const bare = part(1, { width: null, fps: null, vcodec: 'vp9', layout: null });
    expect(partFacts(bare)).toEqual(['VP9']);
  });
});

describe('search', () => {
  it('finds IDs however they are written', () => {
    for (const q of ['savr271', 'SAVR-271', 'savr00271', 'Savr 271']) {
      expect(exactId(all, q)?.id, q).toBe('SAVR-271');
      expect(ids(matchTitles(all, { filters: {}, q })), q).toEqual(['SAVR-271']);
    }
    expect(exactId(all, '')).toBeUndefined();
  });

  it('needs every word, in any field', () => {
    expect(matchesSearch(b, 'hana office')).toBe(true);
    expect(matchesSearch(b, '見本花')).toBe(true);
    expect(matchesSearch(b, 'hana nothing')).toBe(false);
  });
});

describe('filters', () => {
  it('is OR within a facet and AND across facets', () => {
    const f = (filters: Filters) => ids(matchTitles(all, { filters, q: '' }));
    expect(f({ genre: ['Drama', 'Office'] })).toEqual(['SAVR-271', 'DSVR-1482']);
    expect(f({ genre: ['Drama'], res: ['8K'] })).toEqual(['SAVR-271']);
    expect(f({ shelf: ['sett/GAL'] })).toEqual(['SAVR-271', 'DSVR-1482']);
    expect(ids(inScope(all, 'nonvr'))).toEqual(['ABC-100']);
    expect(ids(inScope(all, 'vr'))).toEqual(['SAVR-271', 'DSVR-1482']);
    expect(inScope(all, 'both')).toBe(all);
  });

  it('counts what each option would give', () => {
    const q = { filters: { res: ['8K'] }, q: '' };
    const counts = (k: 'res' | 'shelf') =>
      Object.fromEntries(facetOptions(all, q, k).map((o) => [o.value, o.count]));
    expect(counts('res')).toEqual({ '8K': 2, '6K': 1 }); // its own choice doesn't count
    expect(counts('shelf')).toMatchObject({ 'sett/GAL': 1, 'sett/GAL/Kokono': 0 });
    const alice = facetOptions(all, q, 'shelf').find((o) => o.value === 'sett/GAL/Alice');
    expect(alice).toMatchObject({ label: 'Alice', depth: 1 });
  });

  it('names and toggles what is selected', () => {
    expect(valueLabel(all, 'actress', '2')).toBe('Hana Sample');
    expect(valueLabel(all, 'actress', '99')).toBe('#99');
    expect(valueLabel(all, 'subs', 'yes')).toBe('Has .srt');
    expect(toggleFilter({}, 'res', '8K')).toEqual({ res: ['8K'] });
    expect(toggleFilter({ res: ['8K'] }, 'res', '8K')).toEqual({});
  });
});

describe('sorting and URLs', () => {
  it('sorts, with unknown values last either way', () => {
    expect(ids(sortTitles(all, 'size', true))).toEqual(['SAVR-271', 'ABC-100', 'DSVR-1482']);
    expect(ids(sortTitles([b, a], 'release', true))).toEqual(['SAVR-271', 'DSVR-1482']);
    expect(ids(sortTitles([b, a], 'release', false))).toEqual(['SAVR-271', 'DSVR-1482']);
    expect(ids(sortTitles(all, 'id', false))).toEqual(['ABC-100', 'DSVR-1482', 'SAVR-271']);
    expect(ids(sortTitles(all, 'title', false))[0]).toBe('ABC-100');
  });

  it('round-trips through the URL', () => {
    const q: Query = {
      filters: { shelf: ['sett/GAL'], genre: ['A & B', 'C'] },
      q: '見本',
      sort: 'title',
      desc: false,
    };
    expect(parseQuery(new URLSearchParams(toParams(q).toString()))).toEqual(q);
    // With another usual order, also one that goes from A to Z.
    for (const usual of ['title', 'added'] as const) {
      for (const sort of ['title', 'added', 'release'] as const) {
        for (const desc of [true, false]) {
          const back = parseQuery(toParams({ ...q, sort, desc }, usual), usual);
          expect(back).toMatchObject({ sort, desc });
        }
      }
    }
    expect(parseQuery(new URLSearchParams(), 'title')).toMatchObject({
      sort: 'title',
      desc: false,
    });
    const bad = parseQuery(new URLSearchParams('sort=nonsense'));
    expect(bad).toMatchObject({ sort: 'release', desc: true });
    expect(parsePath('/title/SAVR-271/sheet/2')).toEqual({ id: 'SAVR-271', part: 2 });
    expect([parsePath('/'), parsePath('/title/%')]).toEqual([null, null]);
  });
});

describe('grid', () => {
  it('fits as many columns as the width allows', () => {
    expect(geometry(1240, 'm').cols).toBe(6);
    expect(geometry(100, 'l').cols).toBe(2);
  });

  it('moves with the keyboard', () => {
    // 3 columns, 8 titles: rows of 3, 3 and 2
    const go = (key: string, i: number, ctrl = false) => moveIndex(key, ctrl, i, 8, 3, 2);
    expect([go('ArrowRight', 7), go('ArrowLeft', 0)]).toEqual([7, 0]);
    expect([go('ArrowDown', 1), go('ArrowUp', 4), go('ArrowUp', 1)]).toEqual([4, 1, 1]);
    expect(go('ArrowDown', 5)).toBe(7); // above the short last row
    expect(go('ArrowDown', 6)).toBe(6);
    expect([go('Home', 4), go('End', 4)]).toEqual([3, 5]);
    expect([go('Home', 4, true), go('End', 4, true)]).toEqual([0, 7]);
    expect([go('PageDown', 0), go('PageUp', 7), go('x', 1)]).toEqual([6, 1, null]);
  });
});
