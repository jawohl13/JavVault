/**
 * Gets details for single titles the user asked for (a fixed ID, "Get details again"). Separate
 * from the job lock on purpose: a two-hour preview run must not hold up one small request. It
 * shares the rate-limited r18.dev client with the other jobs of this app.
 */
import type { DB } from '../db/db.js';
import { titleId } from '../db/library-repo.js';
import { titlesToScrape } from '../db/scrape-repo.js';
import type { AppStorage } from '../fs/app-storage.js';
import { downloadActressImages } from '../pipeline/actress-images.js';
import type { FetchLike } from '../scrape/images.js';
import type { Details } from '../scrape/other-sites.js';
import type { R18Dev } from '../scrape/r18dev.js';
import { scrapeTargets } from '../scrape/runner.js';

export interface ScraperState {
  /** Title ids, the one being worked on first. */
  queue: string[];
  error: string | null;
}

export interface ScraperDeps {
  db: DB;
  storage: AppStorage;
  r18: Pick<R18Dev, 'lookup'> & Partial<Pick<Details, 'pictures'>>;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** Downloads missing actress photos afterwards (tests replace it). */
  photos?: (shouldStop: () => boolean) => Promise<unknown>;
}

export const friendlyScrapeError = (message: string): string =>
  /net::ERR_/.test(message)
    ? 'r18.dev can’t be reached. Is this PC online?'
    : /FlareSolverr/i.test(message)
      ? 'Can’t get details, because FlareSolverr isn’t running. Settings › Details and pictures says why.'
      : /cloudflare|soft block|challenge/i.test(message)
        ? 'r18.dev is refusing requests right now. Try again in a few minutes.'
        : message;

export class TitleScraper {
  private queue: string[] = [];
  private error: string | null = null;
  private running: Promise<void> | null = null;
  private stopping = false;

  constructor(private readonly deps: ScraperDeps) {}

  state(): ScraperState {
    return { queue: this.queue.map(titleId), error: this.error };
  }

  request(keys: string[]): void {
    this.error = null;
    this.stopping = false;
    // A title being worked on right now goes in line again: its ID may have just changed.
    for (const k of keys) if (!this.queue.slice(1).includes(k)) this.queue.push(k);
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
  }

  /** Forgets everything that hasn't started yet. */
  stop(): void {
    this.stopping = true;
    this.queue.length = Math.min(1, this.queue.length);
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async run(): Promise<void> {
    const { db, storage } = this.deps;
    const photos =
      this.deps.photos ?? ((stop: () => boolean) => downloadActressImages(db, storage, stop));
    try {
      // Requests can arrive during the actress photos too: go round again for them.
      while (this.queue.length) {
        if (!(await this.scrapeQueued())) return;
        if (!this.queue.length) await photos(() => this.stopping);
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.queue = [];
    }
  }

  /** Works through the queue; false when the run had to give up. */
  private async scrapeQueued(): Promise<boolean> {
    const { db } = this.deps;
    for (let key = this.queue[0]; key; key = this.queue[0]) {
      // No cooldowns: someone is waiting, so say what is wrong instead.
      const r = await scrapeTargets(
        { ...this.deps, cooldownsMs: [] },
        titlesToScrape(db, { only: [key] }),
        (e) => {
          if (e.type === 'done' && e.status === 'failed') {
            this.error = `Couldn’t get details for ${e.target.dvd_id}: ${friendlyScrapeError(e.info)}`;
          }
        },
      );
      if (r.aborted) {
        this.error = friendlyScrapeError(r.aborted);
        this.queue = [];
        return false;
      }
      this.queue.shift();
    }
    return true;
  }
}
