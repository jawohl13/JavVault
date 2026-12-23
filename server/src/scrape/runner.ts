import type { DB } from '../db/db.js';
import {
  dropOtherProduct,
  markScrape,
  type ScrapeStatus,
  type ScrapeTarget,
  saveMetadata,
} from '../db/scrape-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import { contentIdCandidates } from './content-ids.js';
import { CloudflareBlockedError, FlareSolverrError, PageLoadError } from './flaresolverr.js';
import { type FetchLike, findJacketOnCdn, type SavedCovers, saveCovers } from './images.js';
import type { Details } from './other-sites.js';
import type { R18Dev } from './r18dev.js';
import { withRetry } from './rate-limit.js';
import type { ScrapedMetadata } from './types.js';

/**
 * Content ids embedded in the user's own file names are the best first guess
 * ("4k2.com@55tmavr00241_1_8k.mp4" → 55tmavr00241, "h_1270ccvr00028vrv1uhqe1" → h_1270ccvr00028).
 */
export function contentIdsFromFileNames(
  fileNames: string[],
  label: string,
  number: number,
): string[] {
  const l = label.toLowerCase().replace(/^3dsvr$/, 'dsvr');
  const n5 = String(number).padStart(5, '0');
  const re = new RegExp(`(?:^|[@\\]_\\s/-])((?:h_\\d{3,4}|\\d{1,3})?${l}${n5})(?![0-9])`, 'i');
  const out = new Set<string>();
  for (const name of fileNames) {
    const base = name.split('/').pop() ?? name;
    const m = re.exec(base) ?? re.exec(`_${base}`);
    if (m?.[1]) out.add(m[1].toLowerCase());
  }
  return [...out];
}

export interface RunnerDeps {
  db: DB;
  storage: AppStorage;
  r18: Pick<R18Dev, 'lookup'> & Partial<Pick<Details, 'pictures'>>;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** Checked between titles; return true to stop cleanly (e.g. after Ctrl+C). */
  shouldStop?: () => boolean;
  /** Runs between titles and during cooldowns (which can take half an hour). */
  between?: () => Promise<void>;
  /** Cooldowns after Cloudflare blocks, in ms (escalating). Default 5, 10, 20, 30 min. */
  cooldownsMs?: number[];
}

export type ScrapeEvent =
  | { type: 'start'; index: number; total: number; target: ScrapeTarget }
  | {
      type: 'done';
      index: number;
      total: number;
      target: ScrapeTarget;
      status: ScrapeStatus;
      info: string;
    }
  | { type: 'cooldown'; target: ScrapeTarget; ms: number; attempt: number; message: string };

export interface RunSummary {
  counts: Record<ScrapeStatus, number>;
  aborted: string | null;
}

const CHANGED = 'its ID was changed meanwhile; not saved';
const INCOMPLETE = 'r18.dev has nothing, and not all of the other sites could be asked';

export async function scrapeTargets(
  deps: RunnerDeps,
  targets: ScrapeTarget[],
  onEvent: (e: ScrapeEvent) => void = () => undefined,
): Promise<RunSummary> {
  const counts: Record<ScrapeStatus, number> = {
    pending: 0,
    scraped: 0,
    'cover-only': 0,
    'not-found': 0,
    failed: 0,
  };
  // Never retry a FlareSolverr outage: abort the run instead of hammering a dead endpoint.
  const retryIf = (err: unknown) =>
    err instanceof PageLoadError ||
    (!(err instanceof FlareSolverrError) && !(err instanceof CloudflareBlockedError));
  const cooldowns = deps.cooldownsMs ?? [5, 10, 20, 30].map((m) => m * 60_000);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retryOpts = deps.sleep ? { sleep: deps.sleep, retryIf } : { retryIf };
  let blocks = 0;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i] as ScrapeTarget;
    await deps.between?.();
    if (deps.shouldStop?.()) return { counts, aborted: 'stopped by user' };
    onEvent({ type: 'start', index: i, total: targets.length, target: t });
    const files = (t.file_names ?? '').split('\n').filter(Boolean);
    const fromFiles = [
      ...new Set([
        ...(t.content_id ? [t.content_id] : []),
        ...contentIdsFromFileNames(files, t.label, t.number),
      ]),
    ];
    let status: ScrapeStatus;
    let info: string;
    // The user can fix this title's ID (or undo that) while it is being looked up. The answer is
    // about the wrong product then, and the new request goes next.
    const changed = () => {
      const now = deps.db.prepare('SELECT content_id c FROM titles WHERE key = ?').get(t.key) as
        | { c: string | null }
        | undefined;
      return now !== undefined && now.c !== (t.content_id ?? null);
    };
    try {
      const { metadata, tried, incomplete } = await withRetry(
        () => deps.r18.lookup(t.label, t.number, fromFiles),
        retryOpts,
      );
      let md: ScrapedMetadata | null = metadata;
      status = 'scraped';
      // A re-scrape that finds nothing must not replace the full record we already have.
      const keep = !md && t.scrape_status === 'scraped';
      if (!md && !keep) {
        const cdn = await findJacketOnCdn(
          [...new Set([...fromFiles, ...contentIdCandidates(t.label, t.number)])],
          deps.fetchImpl,
        );
        if (cdn) {
          md = emptyMetadata(cdn.contentId, cdn.url);
          status = 'cover-only';
        } else {
          status = 'not-found';
        }
        // No proof that nobody has it. The next update asks again.
        if (incomplete) status = 'failed';
      }
      if (changed()) {
        info = CHANGED;
      } else if (keep) {
        info = 'no entry this time; kept the existing details';
      } else if (md) {
        // A cover download failure must not throw away metadata we already have.
        let covers: SavedCovers | null = null;
        let coverNote = md.jacketFullUrl ? '' : ' (no cover image)';
        if (md.jacketFullUrl) {
          const url = md.jacketFullUrl;
          try {
            covers = await withRetry(
              () => saveCovers(deps.storage, t.key, url, deps.fetchImpl, () => !changed()),
              retryOpts,
            );
          } catch (err) {
            if (err instanceof FlareSolverrError || err instanceof CloudflareBlockedError)
              throw err;
            coverNote = ` (cover download failed: ${err instanceof Error ? err.message : String(err)})`;
          }
        }
        // No picture, or the site's "no image": the details stay, the cover is from the next site.
        if (!covers && !/failed/.test(coverNote) && md.source !== 'dmm-cdn') {
          for await (const other of deps.r18.pictures?.(md, t.label, t.number) ?? []) {
            const url = other.jacketFullUrl;
            if (!url || changed()) break;
            covers = await saveCovers(
              deps.storage,
              t.key,
              url,
              deps.fetchImpl,
              () => !changed(),
            ).catch(() => null);
            if (!covers) continue;
            md = other;
            coverNote = '';
            break;
          }
          if (!covers) coverNote = ' (no cover image)';
        }
        if (changed()) {
          info = CHANGED;
        } else {
          saveMetadata(deps.db, t.key, md, covers, status);
          info = `${md.contentId}${coverNote} · ${md.actresses.length} actresses`;
          if (status === 'failed') {
            info = INCOMPLETE;
            markScrape(deps.db, t.key, status, INCOMPLETE);
          }
        }
      } else if (status === 'failed') {
        info = INCOMPLETE;
        markScrape(deps.db, t.key, status, INCOMPLETE);
      } else {
        dropOtherProduct(deps.db, t.key, t.content_id ?? null);
        markScrape(
          deps.db,
          t.key,
          status,
          `Nothing on r18.dev, JavCodex, JAVLibrary or JavDB, and no DMM cover for: ${tried.join(', ')}`,
        );
        info = `tried ${tried.join(', ')}`;
      }
    } catch (err) {
      if (err instanceof FlareSolverrError) {
        return { counts, aborted: err.message };
      }
      if (err instanceof CloudflareBlockedError) {
        if (blocks >= cooldowns.length) {
          return {
            counts,
            aborted: `Cloudflare keeps blocking r18.dev after ${blocks} cooldowns: ${err.message}`,
          };
        }
        const ms = cooldowns[blocks] as number;
        blocks++;
        onEvent({ type: 'cooldown', target: t, ms, attempt: blocks, message: err.message });
        // Sleep in slices so Ctrl+C during a long cooldown stops promptly.
        for (let left = ms; left > 0 && !deps.shouldStop?.(); left -= 5000) {
          await sleep(Math.min(left, 5000));
          await deps.between?.();
        }
        i--; // retry the same title (the loop head checks shouldStop)
        continue;
      }
      status = 'failed';
      info = String(err instanceof Error ? err.message : err).slice(0, 300);
      if (t.scrape_status !== 'scraped' && !changed()) {
        markScrape(deps.db, t.key, 'failed', info);
      }
    }
    blocks = 0;
    counts[status]++;
    onEvent({ type: 'done', index: i, total: targets.length, target: t, status, info });
  }
  return { counts, aborted: null };
}

function emptyMetadata(contentId: string, jacketUrl: string): ScrapedMetadata {
  return {
    source: 'dmm-cdn',
    contentId,
    dvdId: null,
    titleEn: null,
    titleEnMachine: false,
    titleJa: null,
    description: null,
    releaseDate: null,
    runtimeMins: null,
    maker: null,
    label: null,
    series: null,
    directors: [],
    actresses: [],
    genres: [],
    jacketFullUrl: jacketUrl,
    jacketThumbUrl: jacketUrl.replace(/pl\.jpg$/, 'ps.jpg'),
    gallery: [],
    sampleUrl: null,
    raw: null,
  };
}
