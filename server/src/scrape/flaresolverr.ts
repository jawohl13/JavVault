/**
 * Minimal FlareSolverr v3 client (https://github.com/FlareSolverr/FlareSolverr).
 * Uses one persistent browser session so repeated r18.dev requests are fast (~0.6–1.2 s).
 */

export const DEFAULT_FLARESOLVERR_URL =
  process.env.JAVVR_FLARESOLVERR_URL ?? 'http://127.0.0.1:8191/v1';

export interface FsResponse {
  /** HTTP status of the target page as seen by the browser. */
  status: number;
  /** Page HTML (Chrome wraps JSON bodies in <pre>). */
  html: string;
}

export class FlareSolverrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FlareSolverrError';
  }
}

/** Cloudflare refused the request (rate limit / temporary ban). Recoverable after a cooldown. */
export class CloudflareBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudflareBlockedError';
  }
}

/** The page didn't load: no internet, or the site is down. Says nothing about a title. */
export class PageLoadError extends FlareSolverrError {
  constructor(message: string) {
    super(message);
    this.name = 'PageLoadError';
  }
}

/** Its browser window crashed or was closed: a new one helps. */
class BrowserGoneError extends FlareSolverrError {}

/**
 * FlareSolverr puts "Error solving the challenge." in front of whatever went wrong while loading a
 * page, so those words say nothing.
 */
const REFUSED = /cloudflare has blocked|timeout after/i;
const BROWSER_GONE =
  /session.*(not|n't) exist|invalid session|no such window|disconnected|(chrome|browser) not reachable|crashed/i;

interface FsApiResponse {
  status?: string;
  message?: string;
  session?: string;
  solution?: { status?: number; response?: string };
}

/** The browser is closed when nothing was asked for this long. */
const IDLE_MS = 3 * 60_000;

/** What keeps FlareSolverr running (see helper.ts). */
export interface Helper {
  ensure(): Promise<boolean>;
  readonly isStarting: boolean;
}

export class FlareSolverr {
  private session: string | null = null;
  private sessionSeq = 0;
  private idle: NodeJS.Timeout | undefined;
  /** One at a time: there is one browser tab, and an answer is whatever that shows. */
  private turn: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(
    /** A function when the address can change while running (Settings). */
    private readonly address: string | (() => string) = DEFAULT_FLARESOLVERR_URL,
    private readonly maxTimeoutMs = 60_000,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly helper?: Helper,
  ) {}

  get endpoint(): string {
    return typeof this.address === 'string' ? this.address : this.address();
  }

  private async call(body: Record<string, unknown>, again = true): Promise<FsApiResponse> {
    if (this.helper?.isStarting) await this.helper.ensure();
    let res: Response;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.maxTimeoutMs + 15_000),
      });
    } catch (err) {
      // It stopped on the way: once more, after starting it again.
      const late = (err as Error).name === 'TimeoutError';
      if (again && !late && body.cmd !== 'sessions.destroy' && (await this.helper?.ensure())) {
        return this.call(body, false);
      }
      throw new FlareSolverrError(
        `FlareSolverr not reachable at ${this.endpoint} (${String(err)})`,
      );
    }
    const json = (await res.json().catch(() => null)) as FsApiResponse | null;
    // An error page of something in between: no title is to blame.
    if (!json || typeof json !== 'object') {
      throw new FlareSolverrError(
        `FlareSolverr at ${this.endpoint} gave an answer that makes no sense (HTTP ${res.status})`,
      );
    }
    if (json.status !== 'ok') {
      const why = json.message ?? '';
      if (REFUSED.test(why)) {
        // The browser session is now tainted: destroy it and start a fresh one next time.
        this.dropSession();
        throw new CloudflareBlockedError(why);
      }
      if (BROWSER_GONE.test(why)) throw new BrowserGoneError(`FlareSolverr’s browser: ${why}`);
      const net = /net::ERR_\w+/.exec(why)?.[0];
      if (net) throw new PageLoadError(`The page didn’t load (${net})`);
      throw new FlareSolverrError(
        `FlareSolverr ${String(body.cmd)} failed: ${json.message ?? res.status}`,
      );
    }
    return json;
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(this.endpoint.replace(/\/v1$/, '/'), {
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Starts it when it isn't running, if it can. */
  start(): Promise<boolean> {
    return this.helper ? this.helper.ensure() : this.ping();
  }

  get(url: string): Promise<FsResponse> {
    this.waiting++;
    const mine = this.turn
      .then(() => this.fresh(url))
      .finally(() => {
        this.waiting--;
      });
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  private async fresh(url: string): Promise<FsResponse> {
    try {
      return await this.request(url);
    } catch (err) {
      // Container restarted / session expired / browser crashed: recreate once and retry.
      if (!(err instanceof BrowserGoneError)) throw err;
      this.dropSession();
      return this.request(url);
    }
  }

  private async request(url: string): Promise<FsResponse> {
    clearTimeout(this.idle);
    try {
      return await this.load(url);
    } finally {
      // An open browser takes over 1 GB of memory.
      clearTimeout(this.idle);
      this.idle = setTimeout(() => this.dropSession(), IDLE_MS);
      this.idle.unref();
    }
  }

  private async load(url: string): Promise<FsResponse> {
    if (!this.session) {
      const id = `javvr-${process.pid}-${++this.sessionSeq}`;
      const created = await this.call({ cmd: 'sessions.create', session: id });
      this.session = created.session ?? id;
    }
    const json = await this.call({
      cmd: 'request.get',
      url,
      session: this.session,
      maxTimeout: this.maxTimeoutMs,
    });
    return { status: json.solution?.status ?? 0, html: json.solution?.response ?? '' };
  }

  /** Forget the current session and destroy it in the background (best effort). */
  private dropSession(): void {
    const s = this.session;
    this.session = null;
    if (s) void this.call({ cmd: 'sessions.destroy', session: s }).catch(() => undefined);
  }

  /**
   * Closes the browser. Someone else can still be using it (one title's details, while an update
   * ends): then it stays, and closes by itself later. `force`: the app is closing.
   */
  async close(force = false): Promise<void> {
    if (this.waiting && !force) return;
    clearTimeout(this.idle);
    if (!this.session) return;
    const s = this.session;
    this.session = null;
    await this.call({ cmd: 'sessions.destroy', session: s }).catch(() => undefined);
  }
}

/** Extracts a JSON body that Chrome rendered as <pre>…</pre>. Returns null for HTML pages. */
export function extractJsonFromHtml(html: string): unknown | null {
  const m = /<pre[^>]*>([\s\S]*)<\/pre>/i.exec(html);
  const raw = m ? decodeEntities(m[1] ?? '') : html.trim();
  if (!raw.startsWith('{') && !raw.startsWith('[')) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (m, h: string) => codePoint(Number.parseInt(h, 16), m))
    .replace(/&#(\d+);/g, (m, d: string) => codePoint(Number.parseInt(d, 10), m))
    .replace(/&amp;/g, '&');
}

function codePoint(n: number, fallback: string): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : fallback;
}
