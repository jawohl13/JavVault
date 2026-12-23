/** Serialises callers so that consecutive `wait()` resolutions are at least `minIntervalMs` apart. */
export class RateLimiter {
  private next = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly minIntervalMs: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((r) => setTimeout(r, ms)),
    /** Extra random delay in [0, jitterMs) per call, so traffic doesn't look scripted. */
    private readonly jitterMs = 0,
    private readonly random: () => number = Math.random,
  ) {}

  wait(): Promise<void> {
    const run = async () => {
      const delay = this.next - this.now();
      if (delay > 0) await this.sleep(delay);
      this.next =
        Math.max(this.now(), this.next) +
        this.minIntervalMs +
        Math.floor(this.random() * this.jitterMs);
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }
}

/** Retries `fn` with exponential backoff. */
export async function withRetry<T>(
  fn: () => Promise<T>,
  {
    attempts = 3,
    baseMs = 2000,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    retryIf = (_err: unknown) => true,
  }: {
    attempts?: number;
    baseMs?: number;
    sleep?: (ms: number) => Promise<void>;
    retryIf?: (err: unknown) => boolean;
  } = {},
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!retryIf(err)) throw err;
      if (i < attempts - 1) await sleep(baseMs * 2 ** i);
    }
  }
  throw lastErr;
}
