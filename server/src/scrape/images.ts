/**
 * Cover images: download from DMM's CDN, crop the portrait front cover from the landscape
 * jacket (right 47.2%, same rule as javinizer-go), encode WebP. Everything is written via
 * AppStorage into data/covers/<key>/ — never next to the movies.
 */
import sharp from 'sharp';
import type { AppStorage } from '../fs/app-storage.js';

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** Fraction of a landscape jacket that is the front cover (right-hand side). */
export const FRONT_COVER_FRACTION = 0.472;
/** DMM serves tiny "now printing" placeholders for some missing images. */
const MIN_IMAGE_BYTES = 4096;

export type FetchLike = typeof fetch;

/** Image hosts we download from. Anything else in scraped data is ignored. */
const IMAGE_HOSTS = /^((pics|awsimgsrc)\.dmm\.co\.jp|c0\.jdbstatic\.com)$/i;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export function isAllowedImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && IMAGE_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

export async function downloadImage(
  url: string,
  fetchImpl: FetchLike = fetch,
): Promise<Buffer | null> {
  if (!isAllowedImageUrl(url)) throw new Error(`Image host not allowed: ${url}`);
  const res = await fetchImpl(url, {
    headers: {
      'User-Agent': UA,
      ...(url.includes('.dmm.co.jp/') ? { Referer: 'https://www.dmm.co.jp/' } : {}),
    },
    signal: AbortSignal.timeout(30_000),
    redirect: 'follow',
  });
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new Error(`Image HTTP ${res.status}: ${url}`);
  if (!(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
  // DMM redirects missing images to a "now_printing" placeholder.
  if (/now_printing|noimage/i.test(res.url)) return null;
  if (res.url && !isAllowedImageUrl(res.url))
    throw new Error(`Image redirected off-host: ${res.url}`);
  if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) {
    throw new Error(`Image too large: ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error(`Image too large: ${url}`);
  return buf.length >= MIN_IMAGE_BYTES ? buf : null;
}

export interface PosterResult {
  poster: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
  /** Dominant colour as #rrggbb, used as the card background while the image loads. */
  color: string;
}

/** Portrait poster from a jacket: landscape → right 47.2%; portrait/square → used as is. */
export async function makePoster(jacket: Buffer): Promise<PosterResult> {
  const img = sharp(jacket, { failOn: 'error' });
  const meta = await img.metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) throw new Error('Unreadable jacket image');
  let pipeline = sharp(jacket);
  if (w / h > 1.2) {
    const cropW = Math.round(w * FRONT_COVER_FRACTION);
    pipeline = pipeline.extract({ left: w - cropW, top: 0, width: cropW, height: h });
  }
  const posterBuf = await pipeline.webp({ quality: 84 }).toBuffer({ resolveWithObject: true });
  const thumb = await sharp(posterBuf.data).resize({ width: 240 }).webp({ quality: 78 }).toBuffer();
  const { dominant } = await sharp(posterBuf.data).stats();
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return {
    poster: posterBuf.data,
    thumb,
    width: posterBuf.info.width,
    height: posterBuf.info.height,
    color: `#${hex(dominant.r)}${hex(dominant.g)}${hex(dominant.b)}`,
  };
}

export const safeName = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, '_');

export const coverDirFor = (key: string) => `covers/${safeName(key)}`;

export interface SavedCovers {
  dir: string;
  width: number;
  height: number;
  color: string;
}

/** Downloads jacket (+thumb), builds poster images, stores them under data/covers/<key>/. */
export async function saveCovers(
  storage: AppStorage,
  key: string,
  jacketUrl: string,
  fetchImpl: FetchLike = fetch,
  /** Asked right before saving, because downloading takes a while. */
  wanted: () => boolean = () => true,
): Promise<SavedCovers | null> {
  const jacket = await downloadImage(jacketUrl, fetchImpl);
  if (!jacket) return null;
  const p = await makePoster(jacket);
  if (!wanted()) return null;
  const dir = coverDirFor(key);
  await storage.writeFile(`${dir}/jacket.jpg`, jacket);
  await storage.writeFile(`${dir}/poster.webp`, p.poster);
  await storage.writeFile(`${dir}/poster-240.webp`, p.thumb);
  return { dir, width: p.width, height: p.height, color: p.color };
}

/** Fallback when r18.dev has no entry: probe DMM's CDN directly for each content id. */
export async function findJacketOnCdn(
  contentIds: string[],
  fetchImpl: FetchLike = fetch,
): Promise<{ contentId: string; url: string } | null> {
  for (const cid of contentIds) {
    const url = `https://pics.dmm.co.jp/digital/video/${cid}/${cid}pl.jpg`;
    const res = await fetchImpl(url, {
      method: 'HEAD',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (
      res?.ok &&
      !/now_printing|noimage/i.test(res.url) &&
      Number(res.headers.get('content-length') ?? MIN_IMAGE_BYTES) >= MIN_IMAGE_BYTES
    ) {
      return { contentId: cid, url };
    }
  }
  return null;
}

/** Actress portrait → data/actresses/<id>.jpg (skips if already stored). */
export async function saveActressImage(
  storage: AppStorage,
  id: number,
  url: string,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  const buf = await downloadImage(url, fetchImpl);
  if (!buf) return null;
  const rel = `actresses/${id}.jpg`;
  await storage.writeFile(rel, buf);
  return rel;
}
