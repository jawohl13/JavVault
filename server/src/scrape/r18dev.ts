import { contentIdCandidates } from './content-ids.js';
import { CloudflareBlockedError, extractJsonFromHtml, type FlareSolverr } from './flaresolverr.js';
import { RateLimiter } from './rate-limit.js';
import type { Named, Person, ScrapedMetadata } from './types.js';

const BASE = 'https://r18.dev/videos/vod/movies/detail/-';
const ACTRESS_IMG = 'https://pics.dmm.co.jp/mono/actjpgs/';

type Json = Record<string, unknown>;
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = (v: unknown): Json[] =>
  Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : [];

function person(p: Json, imageBase: string | null): Person {
  const img = str(p.image_url);
  return {
    id: num(p.id),
    nameRomaji: str(p.name_romaji) ?? str(p.name),
    nameKanji: str(p.name_kanji),
    nameKana: str(p.name_kana),
    imageUrl: img ? (img.startsWith('http') ? img : imageBase ? imageBase + img : null) : null,
  };
}

function named(j: Json, idKey: string, prefix: string): Named | null {
  const nameEn = str(j[`${prefix}_name_en`]) ?? str(j[`${prefix}_name`]);
  const nameJa = str(j[`${prefix}_name_ja`]);
  const id = num(j[idKey]);
  return nameEn || nameJa ? { id, nameEn, nameJa } : null;
}

/** Maps r18.dev's "combined" JSON to our model. Exported for tests. */
export function mapR18Dev(j: Json): ScrapedMetadata | null {
  const contentId = str(j.content_id);
  if (!contentId) return null;
  return {
    source: 'r18dev',
    contentId,
    dvdId: str(j.dvd_id),
    titleEn: str(j.title_en),
    titleEnMachine: j.title_en_is_machine_translation === true,
    titleJa: str(j.title_ja),
    description: str(j.comment_en) ?? str(j.description_en),
    releaseDate: str(j.release_date),
    runtimeMins: num(j.runtime_mins),
    maker: named(j, 'maker_id', 'maker'),
    label: named(j, 'label_id', 'label'),
    series: named(j, 'series_id', 'series'),
    directors: arr(j.directors).map((p) => person(p, null)),
    actresses: arr(j.actresses).map((p) => person(p, ACTRESS_IMG)),
    genres: arr(j.categories).map((c) => ({
      id: num(c.id),
      nameEn: str(c.name_en),
      nameJa: str(c.name_ja),
    })),
    jacketFullUrl: str(j.jacket_full_url),
    jacketThumbUrl: str(j.jacket_thumb_url),
    gallery: arr(j.gallery)
      .map((g) => ({ full: str(g.image_full) ?? '', thumb: str(g.image_thumb) }))
      .filter((g) => g.full !== ''),
    sampleUrl: str(j.sample_url),
    raw: j,
  };
}

export interface LookupResult {
  metadata: ScrapedMetadata | null;
  tried: string[];
  /** A site couldn't be asked, so "nothing found" isn't certain. */
  incomplete?: boolean;
}

/** "h_1270ccvr00028" and "ccvr00028" are the same title, for as far as this can tell. */
const plainCid = (cid: string): string => {
  const m = /([a-z]+)0*(\d+)[a-z]*$/i.exec(cid);
  return m ? `${m[1]?.toLowerCase()}-${m[2]}` : cid.toLowerCase();
};

export class R18Dev {
  private readonly limiter: RateLimiter;
  private readonly seen = new Map<string, { at: number; md: ScrapedMetadata | null }>();

  constructor(
    private readonly fs: Pick<FlareSolverr, 'get'>,
    /** r18.dev (Cloudflare) bans bursts: ~1 request per 3–5 s is sustainable. */
    minIntervalMs = 3000,
    jitterMs = 2000,
    /** Remember answers this long, so confirming what was just looked up costs no request. */
    private readonly rememberMs = 0,
  ) {
    this.limiter = new RateLimiter(minIntervalMs, Date.now, undefined, jitterMs);
  }

  /** Ask r18.dev again instead of using what is remembered. */
  forget(): void {
    this.seen.clear();
  }

  async fetchContentId(contentId: string): Promise<ScrapedMetadata | null> {
    const known = this.seen.get(contentId);
    if (known && Date.now() - known.at < this.rememberMs) return known.md;
    const md = await this.request(contentId);
    if (this.rememberMs > 0) {
      this.seen.delete(contentId);
      this.seen.set(contentId, { at: Date.now(), md });
      const oldest = this.seen.keys().next().value;
      if (this.seen.size > 200 && oldest !== undefined) this.seen.delete(oldest);
    }
    return md;
  }

  private async request(contentId: string): Promise<ScrapedMetadata | null> {
    await this.limiter.wait();
    const res = await this.fs.get(`${BASE}/combined=${encodeURIComponent(contentId)}/json`);
    const json = extractJsonFromHtml(res.html);
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      const md = mapR18Dev(json as Json);
      if (md && plainCid(md.contentId) !== plainCid(contentId)) {
        throw new Error(`r18.dev answered about ${md.contentId} instead of ${contentId}`);
      }
      return md;
    }
    // r18.dev serves its 404 page with HTTP 200 (seen through FlareSolverr), so check the title too.
    if (res.status === 404 || /<title>\s*404\b/i.test(res.html)) return null;
    if (
      res.status === 403 ||
      res.status === 429 ||
      /cf-chl|just a moment|attention required|cf-error-code/i.test(res.html)
    ) {
      throw new CloudflareBlockedError(`r18.dev soft block (HTTP ${res.status})`);
    }
    // Anything else (5xx, empty body, unexpected HTML) is NOT evidence the title doesn't exist:
    // throw so the runner retries instead of marking it not-found / cover-only.
    throw new Error(`r18.dev unexpected response (HTTP ${res.status}, ${res.html.length} B)`);
  }

  /** Tries each content-id candidate for a DVD id until one resolves. */
  async lookup(
    label: string,
    number: number,
    extraCandidates: string[] = [],
  ): Promise<LookupResult> {
    const candidates = [...new Set([...extraCandidates, ...contentIdCandidates(label, number)])];
    const tried: string[] = [];
    for (const cid of candidates) {
      tried.push(cid);
      const md = await this.fetchContentId(cid);
      if (md) return { metadata: md, tried };
    }
    return { metadata: null, tried };
  }
}
