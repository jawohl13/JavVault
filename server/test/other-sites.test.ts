/** What r18.dev doesn't have: JavCodex, JAVLibrary, then JavDB. The pages are real ones, cut down. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DB, openDb } from '../src/db/db.js';
import { saveMetadata } from '../src/db/scrape-repo.js';
import { AppStorage } from '../src/fs/app-storage.js';
import { CloudflareBlockedError, FlareSolverrError } from '../src/scrape/flaresolverr.js';
import { isAllowedImageUrl } from '../src/scrape/images.js';
import {
  Details,
  findInJavDb,
  findInJavLibrary,
  parseJavCodex,
  parseJavDb,
  parseJavLibrary,
} from '../src/scrape/other-sites.js';
import type { Person, ScrapedMetadata } from '../src/scrape/types.js';

const page = (name: string) =>
  readFileSync(path.join(__dirname, 'fixtures', `${name}.html`), 'utf8');
/** The cut-down pages without the part that names the site. */
const from = (site: string, name: string) => `<title>${site}</title>${page(name)}`;
const pages = {
  codex: page('javcodex-title'),
  codexBare: page('javcodex-bare'),
  jlSearch: from('JAVLibrary', 'javlibrary-search'),
  jl: from('JAVLibrary', 'javlibrary-title'),
  dbSearch: from('JavDB', 'javdb-search'),
  db: from('JavDB', 'javdb-title'),
};
const NOT_FOUND = '<html><head><title>404 Not Found</title></head></html>';
const ID = 'NAAC-026';

describe('reading the pages', () => {
  it('finds exactly this ID, not the Blu-ray or a neighbour', () => {
    expect(findInJavLibrary(pages.jlSearch, ID)).toBe('javmeyrlsq.html');
    expect(findInJavLibrary(pages.jlSearch, 'NAAC-27')).toBeNull();
    expect(findInJavDb(pages.dbSearch, ID)).toBe('/v/pkx06E');
    expect(findInJavDb(pages.dbSearch, 'NAAC-096')).toBe('/v/DR5OA4');
    expect(findInJavDb(pages.dbSearch, 'NAAC-09')).toBeNull();
  });

  it('reads JavCodex', () => {
    expect(parseJavCodex(pages.codex, ID)).toMatchObject({
      source: 'javcodex',
      contentId: 'n_1541naac026',
      dvdId: ID,
      titleJa: 'Best naked 03/木村玲衣',
      releaseDate: '2025-05-28',
      runtimeMins: 89,
      maker: { nameEn: 'INTEC Inc' },
      label: { nameEn: 'Naked Actress' },
      series: { nameEn: 'Best naked' },
      actresses: [{ nameKanji: '木村玲衣' }],
      genres: [
        { nameEn: 'Idol Video' },
        { nameEn: 'Beautiful Girl' },
        { nameEn: 'Sexy' },
        { nameEn: 'Featured Actress' },
        { nameEn: 'Idol & Celebrity' },
        { nameEn: 'Big Tits' },
      ],
      jacketFullUrl: 'https://pics.dmm.co.jp/mono/movie/adult/n_1541naac026b/n_1541naac026bpl.jpg',
      jacketThumbUrl: 'https://pics.dmm.co.jp/mono/movie/adult/n_1541naac026b/n_1541naac026bps.jpg',
    });
    expect(parseJavCodex(pages.codexBare, 'QE-035')).toMatchObject({
      contentId: 'javcodex:QE-035',
      titleJa: 'バトル エクスタシー : 綾乃梓',
      actresses: [{ nameKanji: '綾乃梓' }],
      maker: null,
      jacketFullUrl: null,
    });
    expect(parseJavCodex(pages.codex, 'NAAC-027')).toBeNull();
    expect(parseJavCodex('<title>404</title>', ID)).toBeNull();
  });

  it('reads JAVLibrary', () => {
    expect(parseJavLibrary(pages.jl, ID)).toMatchObject({
      source: 'javlibrary',
      contentId: 'n_1541naac026',
      dvdId: ID,
      titleEn: 'Best Naked 03/Kimura Rei',
      titleJa: null,
      releaseDate: '2025-05-28',
      runtimeMins: null,
      maker: { nameEn: 'Naked Actress' },
      label: null,
      directors: [],
      actresses: [{ nameRomaji: 'Rei Kimura' }], // the way DMM writes names
      genres: [
        { nameEn: 'Featured Actress' },
        { nameEn: 'Idol Video' },
        { nameEn: 'Idol & Celebrity' },
      ],
      jacketFullUrl: 'https://pics.dmm.co.jp/mono/movie/adult/n_1541naac026/n_1541naac026pl.jpg',
    });
    expect(parseJavLibrary(pages.jl, 'NAAC-027')).toBeNull();
  });

  it('reads JavDB', () => {
    const md = parseJavDb(pages.db, ID, '/v/pkx06E');
    expect(md).toMatchObject({
      source: 'javdb',
      contentId: 'javdb:pkx06E',
      dvdId: ID,
      titleEn: null,
      titleJa: 'Best naked 03/木村玲衣 チェキ付き',
      releaseDate: '2025-05-28',
      runtimeMins: null,
      maker: { nameEn: 'Naked Actress' },
      series: { nameEn: 'Best naked' },
      actresses: [{ nameKanji: '木村玲衣' }],
    });
    expect(isAllowedImageUrl(md?.jacketFullUrl ?? '')).toBe(true);
    expect(md?.gallery.length).toBeGreaterThan(0);
    for (const g of md?.gallery ?? []) expect(isAllowedImageUrl(g.full)).toBe(true);
    expect(parseJavDb(pages.db, 'NAAC-027', '/v/x')).toBeNull();
  });
});

describe('Details', () => {
  const sites = (over: (url: string) => string | Error | undefined = () => undefined) =>
    vi.fn(async (url: string) => {
      const html =
        over(url) ??
        // Not on JavCodex, unless a test says so.
        (url.includes('javcodex')
          ? NOT_FOUND
          : url.includes('javlibrary')
            ? url.includes('search')
              ? pages.jlSearch
              : pages.jl
            : url.includes('/search')
              ? pages.dbSearch
              : pages.db);
      if (html instanceof Error) throw html;
      return { status: 200, html };
    });
  const r18 = (md: ScrapedMetadata | null = null) => ({
    lookup: vi.fn(async () => ({ metadata: md, tried: ['naac00026'] })),
  });

  it('asks the others only when r18.dev has nothing, and once', async () => {
    const get = sites();
    const known = parseJavDb(pages.db, ID, '/v/x');
    expect((await new Details(r18(known), { get }, 0).lookup('NAAC', 26)).metadata).toBe(known);
    expect(get).not.toHaveBeenCalled();

    const first = r18();
    const d = new Details(first, { get }, 0);
    expect((await d.lookup('NAAC', 26, ['javdb:pkx06E', '1naac00026'])).metadata?.source).toBe(
      'javlibrary',
    );
    expect(first.lookup).toHaveBeenCalledWith('NAAC', 26, ['1naac00026']);
    await d.lookup('NAAC', 26);
    expect(get).toHaveBeenCalledTimes(3);
    d.forget();
    await d.lookup('NAAC', 26);
    expect(get).toHaveBeenCalledTimes(6);
  });

  it('asks JavCodex first', async () => {
    const get = sites(() => pages.codex);
    const { metadata } = await new Details(r18(), { get }, 0).lookup('NAAC', 26);
    expect(metadata?.source).toBe('javcodex');
    expect(get.mock.calls).toEqual([['https://javcodex.com/en/title/naac-26']]);
  });

  it('goes on to JavDB when JAVLibrary refuses, and leaves that alone for a while', async () => {
    for (const err of [
      new CloudflareBlockedError('blocked'),
      new FlareSolverrError('FlareSolverr request.get failed: net::ERR_NAME_NOT_RESOLVED'),
    ]) {
      const get = sites((url) => (url.includes('javlibrary') ? err : undefined));
      const d = new Details(r18(), { get }, 0);
      expect((await d.lookup('NAAC', 26)).metadata?.source).toBe('javdb');
      expect((await d.lookup('NAAC', 999)).metadata).toBeNull();
      expect(get.mock.calls.filter(([u]) => u.includes('javlibrary'))).toHaveLength(1);
    }
  });

  it('never takes JAVLibrary’s "no image" picture, but JavDB’s cover', async () => {
    const bare = pages.jl.replace(
      /(id="video_jacket_img" src=")[^"]+/,
      '$1https://www.javlibrary.com/img/noimagepl.gif',
    );
    expect(bare).not.toBe(pages.jl);
    expect(parseJavLibrary(bare, ID)?.jacketFullUrl).toBeNull();
    const get = sites((url) => (/en\/\w+\.html$/.test(url) ? bare : undefined));
    expect((await new Details(r18(), { get }, 0).lookup('NAAC', 26)).metadata).toMatchObject({
      source: 'javlibrary',
      titleEn: 'Best Naked 03/Kimura Rei',
      jacketFullUrl: 'https://c0.jdbstatic.com/covers/pk/pkx06E.jpg',
    });
  });

  it('says so when it found nothing but couldn’t ask everyone, and asks again next time', async () => {
    let down = true;
    const get = sites((url) =>
      url.includes('javcodex') && down ? new CloudflareBlockedError('blocked') : NOT_FOUND,
    );
    const d = new Details(r18(), { get }, 0);
    expect(await d.lookup('NAAC', 26)).toMatchObject({ metadata: null, incomplete: true });
    down = false;
    const asked = get.mock.calls.length;
    // JavCodex is still left alone, so it still isn't certain.
    expect(await d.lookup('NAAC', 26)).toMatchObject({ incomplete: true });
    expect(get.mock.calls.length).toBe(asked + 2);

    const all = new Details(r18(), { get: sites(() => NOT_FOUND) }, 0);
    expect((await all.lookup('NAAC', 26)).incomplete).toBeUndefined();
  });

  it.each([
    '<title>502 Bad Gateway</title><h1>JavCodex</h1>',
    '<title>javcodex.com | 521: Web server is down</title>',
    '<title>Just a moment...</title>',
    '<title>Domain for sale</title>',
    '',
  ])('never takes an error page for "nothing found": %s', async (html) => {
    const get = sites((url) => (url.includes('javcodex') ? html : NOT_FOUND));
    expect(await new Details(r18(), { get }, 0).lookup('NAAC', 26)).toMatchObject({
      metadata: null,
      incomplete: true,
    });
  });

  it('has other covers for when the first one is no use', async () => {
    const d = new Details(
      r18(),
      { get: sites((u) => (u.includes('codex') ? pages.codex : undefined)) },
      0,
    );
    const { metadata } = await d.lookup('NAAC', 26);
    const others: ScrapedMetadata[] = [];
    if (metadata) for await (const md of d.pictures(metadata, 'NAAC', 26)) others.push(md);
    expect(others.map((md) => [md.source, md.titleJa, md.jacketFullUrl])).toEqual([
      [
        'javcodex',
        metadata?.titleJa,
        'https://pics.dmm.co.jp/mono/movie/adult/n_1541naac026/n_1541naac026pl.jpg',
      ],
      ['javcodex', metadata?.titleJa, 'https://c0.jdbstatic.com/covers/pk/pkx06E.jpg'],
    ]);
  });

  it('stops when FlareSolverr itself is gone', async () => {
    const get = sites(() => new FlareSolverrError('FlareSolverr not reachable at x'));
    await expect(new Details(r18(), { get }, 0).lookup('NAAC', 26)).rejects.toThrow(
      FlareSolverrError,
    );
  });
});

describe('saving details without DMM’s numbers', () => {
  let tmp: string;
  let db: DB;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-sites-'));
    db = openDb(new AppStorage(tmp, [], {}));
    for (const key of ['A-1', 'A-2', 'A-3']) {
      db.prepare(
        `INSERT INTO titles (key, kind, display_name, shelf, folders, part_count, total_size,
           subtitle_count, first_seen, last_seen) VALUES (?, 'jav', ?, '', '[]', 1, 1, 0, 1, 1)`,
      ).run(key, key);
    }
  });
  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  const save = (key: string, md: ScrapedMetadata | null) => {
    if (md) saveMetadata(db, key, md, null, 'scraped');
  };
  const cast = () =>
    db.prepare('SELECT title_key k, actress_id id FROM title_actresses ORDER BY 1').all();
  const rei: Person = {
    id: 1050,
    nameRomaji: 'Rei Kimura',
    nameKanji: '木村玲衣',
    nameKana: null,
    imageUrl: null,
  };

  it('keeps one entry per actress and genre, and uses DMM’s once it is known', () => {
    const jl = parseJavLibrary(pages.jl, ID);
    save('A-1', jl);
    save('A-2', jl);
    expect(cast()).toEqual([
      { k: 'A-1', id: -1 },
      { k: 'A-2', id: -1 },
    ]);
    expect(db.prepare('SELECT count(*) n FROM genres').get()).toEqual({ n: 3 });
    // r18.dev knows her for another title.
    save('A-3', jl && { ...jl, source: 'r18dev', actresses: [rei] });
    expect(cast().map((r) => (r as { id: number }).id)).toEqual([1050, 1050, 1050]);
    expect(db.prepare('SELECT count(*) n FROM actresses').get()).toEqual({ n: 1 });
    // JavDB only has her Japanese name.
    save('A-1', parseJavDb(pages.db, ID, '/v/pkx06E'));
    expect(cast()[0]).toEqual({ k: 'A-1', id: 1050 });
    expect(db.prepare('SELECT count(*) n FROM actresses').get()).toEqual({ n: 1 });
  });
});
