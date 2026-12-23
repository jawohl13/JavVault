/**
 * Where to look when r18.dev doesn't know a title, mostly small labels and discs DMM doesn't
 * stream: JavCodex first (most complete, with DMM's own cover), then JAVLibrary, then JavDB.
 */
import {
  CloudflareBlockedError,
  decodeEntities,
  type FlareSolverr,
  FlareSolverrError,
} from './flaresolverr.js';
import type { LookupResult, R18Dev } from './r18dev.js';
import { RateLimiter } from './rate-limit.js';
import type { Named, Person, ScrapedMetadata } from './types.js';

type Get = Pick<FlareSolverr, 'get'>;

const JAVCODEX = 'https://javcodex.com/en/title/';
const JAVLIBRARY = 'https://www.javlibrary.com/en/';
const JAVDB = 'https://javdb.com';

const text = (html: string): string =>
  decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
/** Empty fields are "----" or "N/A" there. */
const value = (html: string | undefined): string | null => {
  const s = text(html ?? '');
  return s && !/^(-+|n\/a)$/i.test(s) ? s : null;
};
const date = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const minutes = (s: string | null) => Number.parseInt(s ?? '', 10) || null;
const isJapanese = (s: string) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(s);
const links = (html: string | undefined): string[] =>
  [...(html ?? '').matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].flatMap((m) => value(m[1]) ?? []);

/** Same label and number: "NAAC-26" is NAAC-026, but NAAC-026b (the Blu-ray) is another product. */
function sameId(a: string, b: string): boolean {
  const plain = (s: string) =>
    s
      .trim()
      .toUpperCase()
      .replace(/-0+(?=\d)/, '-');
  return plain(a) === plain(b);
}

/** What these sites call things differently. The rest is spelled as DMM does, or is a new genre. */
const GENRES: Record<string, string> = {
  solowork: 'Featured Actress',
  'solo work': 'Featured Actress',
  entertainer: 'Idol & Celebrity',
  idol: 'Idol & Celebrity',
  'image video': 'Idol Video',
  'blow job': 'Blowjob',
  cowgirl: 'Cowgirl',
  'beautiful girl': 'Beautiful Girl',
  'big tits': 'Big Tits',
  cuckold: 'Cheating Wife',
  'married woman': 'Married Woman',
  vr: 'VR Exclusive',
};
const genre = (name: string): Named => ({
  id: null,
  nameEn: GENRES[name.toLowerCase()] ?? name,
  nameJa: null,
});
const named = (name: string | null): Named | null =>
  name
    ? { id: null, nameEn: isJapanese(name) ? null : name, nameJa: isJapanese(name) ? name : null }
    : null;
const person = (name: string, familyFirst: boolean): Person => {
  const words = name.split(' ');
  const romaji = familyFirst && words.length === 2 ? `${words[1]} ${words[0]}` : name;
  const ja = isJapanese(name);
  return {
    id: null,
    nameRomaji: ja ? null : romaji,
    nameKanji: ja ? name : null,
    nameKana: null,
    imageUrl: null,
  };
};
const titles = (title: string) => {
  const ja = isJapanese(title);
  return { titleEn: ja ? null : title, titleEnMachine: false, titleJa: ja ? title : null };
};
/** What sites show when they have no cover ("noimageps.gif"). */
const NO_IMAGE = /noimage|now_printing/i;
const EMPTY = { description: null, sampleUrl: null, raw: null };

/** JavCodex describes a title in the page's structured data; the table below it has the rest. */
export function parseJavCodex(html: string, dvdId: string): ScrapedMetadata | null {
  const json = [
    ...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),
  ].find((m) => m[1]?.includes('"Movie"'))?.[1];
  if (!json) return null;
  const movie = JSON.parse(json) as {
    name?: string;
    identifier?: { propertyID?: string; value?: string }[];
    datePublished?: string;
    duration?: string;
    actor?: { name?: string }[];
    partOfSeries?: { name?: string };
    genre?: string[];
    image?: string;
  };
  const id = movie.identifier?.find((i) => i.propertyID === 'product_code')?.value;
  if (!id || !sameId(id, dvdId)) return null;
  const fact = (name: string) =>
    new RegExp(`<dt[^>]*>\\s*${name}\\s*</dt>\\s*<dd[^>]*>([\\s\\S]*?)</dd>`).exec(html)?.[1];
  // The small picture is named; the full one is beside it.
  const small = movie.image && !NO_IMAGE.test(movie.image) ? movie.image : null;
  const genres = [...(movie.genre ?? []), ...links(fact('Genres'))].map(genre);
  return {
    ...EMPTY,
    source: 'javcodex',
    contentId: value(fact('DMM CID')) ?? `javcodex:${id}`,
    dvdId: id,
    ...titles(value(movie.name) ?? id),
    releaseDate: date(movie.datePublished ?? null),
    runtimeMins: minutes(/^PT(\d+)M/.exec(movie.duration ?? '')?.[1] ?? null),
    maker: named(value(fact('Studio'))),
    label: named(value(fact('Label'))),
    series: named(value(movie.partOfSeries?.name)),
    directors: links(fact('Director')).map((n) => person(n, false)),
    actresses: (movie.actor ?? []).flatMap((a) => {
      const name = value(a.name);
      return name ? person(name, false) : [];
    }),
    genres: genres.filter((g, i) => genres.findIndex((x) => x.nameEn === g.nameEn) === i),
    jacketFullUrl: small?.replace(/ps\.jpg$/, 'pl.jpg') ?? null,
    jacketThumbUrl: small,
    gallery: [],
  };
}

/** The page of the one title with this ID in JAVLibrary's search results. */
export function findInJavLibrary(html: string, dvdId: string): string | null {
  const hits = [...html.matchAll(/<a href="\.\/(\w+\.html)"[^>]*><div class="id">([^<]*)<\/div>/g)];
  return hits.find((m) => sameId(m[2] ?? '', dvdId))?.[1] ?? null;
}

export function parseJavLibrary(html: string, dvdId: string): ScrapedMetadata | null {
  const block = (id: string) =>
    new RegExp(`id="${id}"[\\s\\S]*?class="text">([\\s\\S]*?)</t[dr]>`).exec(html)?.[1];
  const id = value(block('video_id'));
  if (!id || !sameId(id, dvdId)) return null;
  const heading = value(/id="video_title"[\s\S]*?<a [^>]*>([\s\S]*?)<\/a>/.exec(html)?.[1]) ?? id;
  const src = /id="video_jacket_img"[^>]*\ssrc="([^"]+)"/.exec(html)?.[1];
  const cover =
    src && !NO_IMAGE.test(src) ? decodeEntities(src).replace(/^\/\//, 'https://') : null;
  // ".../n_1541naac026/n_1541naac026pl.jpg": the name DMM has for it.
  const contentId = /\/(\w+)pl\.jpg$/.exec(cover ?? '')?.[1] ?? null;
  return {
    ...EMPTY,
    source: 'javlibrary',
    contentId: contentId ?? `javlibrary:${id}`,
    dvdId: id,
    ...titles(heading.slice(id.length).trim() || heading),
    releaseDate: date(value(block('video_date'))),
    runtimeMins: minutes(value(block('video_length'))),
    maker: named(links(block('video_maker'))[0] ?? null),
    label: named(links(block('video_label'))[0] ?? null),
    series: null,
    directors: links(block('video_director')).map((n) => person(n, true)),
    actresses: links(block('video_cast')).map((n) => person(n, true)),
    genres: links(block('video_genres')).map(genre),
    jacketFullUrl: contentId ? cover : null,
    jacketThumbUrl: contentId ? (cover?.replace(/pl\.jpg$/, 'ps.jpg') ?? null) : null,
    gallery: [],
  };
}

export function findInJavDb(html: string, dvdId: string): string | null {
  const hits = html.matchAll(
    /<a href="(\/v\/\w+)" class="box"[\s\S]*?class="video-title"><strong>([^<]*)<\/strong>/g,
  );
  return [...hits].find((m) => sameId(m[2] ?? '', dvdId))?.[1] ?? null;
}

export function parseJavDb(html: string, dvdId: string, page: string): ScrapedMetadata | null {
  const fields = new Map(
    [
      ...html.matchAll(
        /<strong>([^<:]+):<\/strong>\s*(?:&nbsp;|\u00a0)?\s*<span class="value">([\s\S]*?)<\/span>\s*(?:&nbsp;|\u00a0|<a class="button|<\/div>)/g,
      ),
    ].map((m) => [m[1] ?? '', m[2]]),
  );
  const id = value(fields.get('ID'))?.replace(/\s/g, '');
  if (!id || !sameId(id, dvdId)) return null;
  const title = value(/class="current-title">([\s\S]*?)<\/strong>/.exec(html)?.[1]) ?? id;
  const cover = /class="video-cover"[^>]*\ssrc="([^"]+)"/.exec(html)?.[1] ?? null;
  const women = [
    ...(fields.get('Actor(s)') ?? '').matchAll(/<a class="actor-female"[^>]*>([^<]*)<\/a>/g),
  ].flatMap((m) => value(m[1]) ?? []);
  return {
    ...EMPTY,
    source: 'javdb',
    contentId: `javdb:${page.split('/').pop()}`,
    dvdId: id,
    ...titles(title),
    releaseDate: date(value(fields.get('Released Date'))),
    runtimeMins: minutes(value(fields.get('Duration'))),
    maker: named(value(fields.get('Maker'))),
    label: named(value(fields.get('Publisher'))),
    series: named(value(fields.get('Series'))),
    directors: links(fields.get('Director')).map((n) => person(n, false)),
    actresses: women.map((n) => person(n, false)),
    genres: links(fields.get('Tags')).map(genre),
    jacketFullUrl: cover,
    jacketThumbUrl: cover,
    gallery: [
      ...html.matchAll(/class="tile-item" href="([^"]+\.jpg)"[\s\S]*?<img[^>]*\ssrc="([^"]+)"/g),
    ].map((m) => ({ full: m[1] ?? '', thumb: m[2] ?? null })),
  };
}

const pageTitle = (html: string) => text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
/**
 * FlareSolverr calls every page a success (status 200), so what went wrong is only in the page:
 * "502 Bad Gateway", "javdb.com | 502: Bad gateway", "Just a moment...".
 */
const ERROR_TITLE =
  /(^|\|\s*)(403|429|5\d\d)\b(?=:|\s+[a-z])|bad gateway|service (temporarily )?unavailable|gateway time-?out|too many requests|just a moment|attention required|access denied/i;

/** One of the sites: at its own pace, and left alone for a while when it doesn't cooperate. */
class Site {
  private readonly limiter: RateLimiter;
  private restUntil = 0;

  constructor(
    readonly name: string,
    private readonly fs: Get,
    private readonly search: (get: (url: string) => Promise<string>, id: string) => Found,
    minIntervalMs: number,
  ) {
    this.limiter = new RateLimiter(minIntervalMs);
  }

  /** Null: it has nothing. Undefined: it couldn't be asked. */
  async find(dvdId: string): Promise<ScrapedMetadata | null | undefined> {
    if (Date.now() < this.restUntil) return undefined;
    try {
      return await this.search((url) => this.page(url), dvdId);
    } catch (err) {
      // Without FlareSolverr nothing works, so that is for the caller. A site that is down or
      // refuses is a pity, no more.
      if (err instanceof FlareSolverrError && /^FlareSolverr not reachable/.test(err.message)) {
        throw err;
      }
      this.restUntil = Date.now() + 10 * 60_000;
      return undefined;
    }
  }

  private async page(url: string): Promise<string> {
    await this.limiter.wait();
    const res = await this.fs.get(url);
    const title = pageTitle(res.html);
    if (res.status === 404 || /^404\b/.test(title)) return '';
    if (res.status !== 200) throw new CloudflareBlockedError(`${this.name}: HTTP ${res.status}`);
    // Every page of theirs has their name in it. Without it, this is no answer to the question.
    if (ERROR_TITLE.test(title) || !res.html.toLowerCase().includes(this.name.toLowerCase())) {
      throw new CloudflareBlockedError(`${this.name}: not one of its pages (“${title}”)`);
    }
    return res.html;
  }
}
type Found = Promise<ScrapedMetadata | null>;

const javCodex = async (get: (url: string) => Promise<string>, id: string): Found =>
  parseJavCodex(await get(JAVCODEX + id.toLowerCase().replace(/-0+(?=\d)/, '-')), id);
const javLibrary = async (get: (url: string) => Promise<string>, id: string): Found => {
  const found = await get(`${JAVLIBRARY}vl_searchbyid.php?keyword=${encodeURIComponent(id)}`);
  // A search with one result shows the title itself.
  const direct = parseJavLibrary(found, id);
  if (direct) return direct;
  const page = findInJavLibrary(found, id);
  return page ? parseJavLibrary(await get(JAVLIBRARY + page), id) : null;
};
const javDb = async (get: (url: string) => Promise<string>, id: string): Found => {
  const page = findInJavDb(await get(`${JAVDB}/search?q=${encodeURIComponent(id)}&f=all`), id);
  return page ? parseJavDb(await get(JAVDB + page), id, page) : null;
};

/** Details without a cover keep everything else; only the pictures come from the next site. */
const withPictures = (md: ScrapedMetadata, from: ScrapedMetadata): ScrapedMetadata => ({
  ...md,
  jacketFullUrl: from.jacketFullUrl,
  jacketThumbUrl: from.jacketThumbUrl,
  gallery: from.gallery,
});

/** r18.dev, and the other sites for what it doesn't have. Used wherever details are looked up. */
export class Details {
  private readonly sites: Site[];
  /** Confirming what was just looked up costs no new requests. */
  private readonly seen = new Map<string, { at: number; md: ScrapedMetadata | null }>();

  constructor(
    private readonly r18: Pick<R18Dev, 'lookup'> & Partial<Pick<R18Dev, 'forget'>>,
    fs: Get,
    minIntervalMs = 3000,
    private readonly rememberMs = 60 * 60_000,
  ) {
    this.sites = [
      new Site('JavCodex', fs, javCodex, minIntervalMs),
      new Site('JAVLibrary', fs, javLibrary, minIntervalMs),
      new Site('JavDB', fs, javDb, minIntervalMs),
    ];
  }

  forget(): void {
    this.r18.forget?.();
    this.seen.clear();
  }

  async lookup(label: string, number: number, extra: string[] = []): Promise<LookupResult> {
    // Names the other sites gave a title mean nothing to r18.dev.
    const ids = extra.filter((id) => /^\w+$/.test(id));
    const first = await this.r18.lookup(label, number, ids);
    if (first.metadata) return first;
    const dvdId = `${label}-${String(number).padStart(3, '0')}`;
    const known = this.seen.get(dvdId);
    if (known && Date.now() - known.at < this.rememberMs) {
      return { ...first, metadata: known.md };
    }
    let complete = true;
    let best: ScrapedMetadata | null = null;
    for (const site of this.sites) {
      const md = await site.find(dvdId);
      complete &&= md !== undefined;
      if (md) best = best ? withPictures(best, md) : md;
      if (best?.jacketFullUrl) break;
    }
    if (complete || best?.jacketFullUrl) this.remember(dvdId, best);
    return { ...first, metadata: best, ...(complete || best ? {} : { incomplete: true }) };
  }

  /** The title again with the pictures of the sites after its own, for when those are no use. */
  async *pictures(
    md: ScrapedMetadata,
    label: string,
    number: number,
  ): AsyncGenerator<ScrapedMetadata> {
    const dvdId = `${label}-${String(number).padStart(3, '0')}`;
    const own = this.sites.findIndex((s) => s.name.toLowerCase() === md.source);
    for (const site of this.sites.slice(own + 1)) {
      const other = await site.find(dvdId);
      if (other?.jacketFullUrl && other.jacketFullUrl !== md.jacketFullUrl) {
        yield withPictures(md, other);
      }
    }
  }

  private remember(id: string, md: ScrapedMetadata | null): void {
    this.seen.set(id, { at: Date.now(), md });
    const oldest = this.seen.keys().next().value;
    if (this.seen.size > 200 && oldest !== undefined) this.seen.delete(oldest);
  }
}
