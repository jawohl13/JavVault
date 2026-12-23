/** Looks up what an ID would be, before anything is saved: lets the user recognise the cover. */
import type { IdMatch } from '../scan/id-matcher.js';
import { contentIdCandidates } from './content-ids.js';
import { downloadImage, type FetchLike, findJacketOnCdn } from './images.js';
import type { R18Dev } from './r18dev.js';
import { contentIdsFromFileNames } from './runner.js';

export interface LookupHit {
  dvdId: string;
  status: 'found' | 'cover-only' | 'not-found';
  title: string | null;
  titleJa: string | null;
  maker: string | null;
  release: string | null;
  actresses: string[];
  cover: string | null;
  /** Set when the library already holds this ID. */
  titleId: string | null;
}

export class Lookups {
  /** Only pictures that belong to a lookup are fetched for the browser. */
  private readonly images = new Map<string, string>();
  private readonly contentIds = new Map<string, string>();

  constructor(
    private readonly r18: Pick<R18Dev, 'lookup'>,
    private readonly fetchImpl?: FetchLike,
  ) {}

  /** `names`: text that may hold an exact content id (file names, or what the user typed). */
  async find(id: IdMatch, names: string[]): Promise<LookupHit> {
    const extra = contentIdsFromFileNames(names, id.label, id.number);
    const { metadata: md, incomplete } = await this.r18.lookup(id.label, id.number, extra);
    if (md) {
      const people = md.actresses.map((a) => a.nameRomaji ?? a.nameKanji);
      return {
        dvdId: id.dvdId,
        status: 'found',
        title: md.titleEn,
        titleJa: md.titleJa,
        maker: md.maker?.nameEn ?? md.maker?.nameJa ?? null,
        release: md.releaseDate,
        actresses: people.filter((n) => n !== null),
        cover: this.remember(id.key, md.contentId, md.jacketThumbUrl ?? md.jacketFullUrl),
        titleId: null,
      };
    }
    const cids = [...new Set([...extra, ...contentIdCandidates(id.label, id.number)])];
    const cdn = await findJacketOnCdn(cids, this.fetchImpl);
    if (!cdn && incomplete) {
      throw new Error('Not every site could be asked just now. Try again in ten minutes.');
    }
    return {
      dvdId: id.dvdId,
      status: cdn ? 'cover-only' : 'not-found',
      title: null,
      titleJa: null,
      maker: null,
      release: null,
      actresses: [],
      cover: cdn
        ? this.remember(id.key, cdn.contentId, cdn.url.replace(/pl\.jpg$/, 'ps.jpg'))
        : null,
      titleId: null,
    };
  }

  private remember(key: string, contentId: string, url: string | null): string | null {
    this.contentIds.set(key, contentId);
    if (!url) return null;
    this.images.set(contentId, url);
    return `/img/lookup/${encodeURIComponent(contentId)}`;
  }

  /** The exact product a lookup found, so scraping it takes one request. */
  contentIdFor(key: string): string | null {
    return this.contentIds.get(key) ?? null;
  }

  async image(contentId: string): Promise<Buffer | null> {
    const url = this.images.get(contentId);
    return url ? downloadImage(url, this.fetchImpl) : null;
  }
}
