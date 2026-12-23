import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, openDb, saveScan } from '../src/db/db.js';
import { titlesToScrape } from '../src/db/scrape-repo.js';
import { AppStorage } from '../src/fs/app-storage.js';
import type { ScanResult, Title } from '../src/scan/scanner.js';
import { contentIdCandidates } from '../src/scrape/content-ids.js';
import {
  CloudflareBlockedError,
  extractJsonFromHtml,
  FlareSolverr,
  FlareSolverrError,
  PageLoadError,
} from '../src/scrape/flaresolverr.js';
import { FRONT_COVER_FRACTION, makePoster } from '../src/scrape/images.js';
import { mapR18Dev, R18Dev } from '../src/scrape/r18dev.js';
import { RateLimiter, withRetry } from '../src/scrape/rate-limit.js';
import { contentIdsFromFileNames, scrapeTargets } from '../src/scrape/runner.js';

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures/r18dev-savr00271.json'), 'utf8'),
) as Record<string, unknown>;

describe('contentIdCandidates (javinizer-go prefix table)', () => {
  it.each([
    ['SAVR', 271, 'savr00271'],
    ['3DSVR', 1955, '13dsvr01955'],
    ['DSVR', 1413, '13dsvr01413'],
    ['TMAVR', 241, '55tmavr00241'],
    ['NHVR', 184, '1nhvr00184'],
  ])('%s-%i → first candidate %s', (label, n, cid) => {
    expect(contentIdCandidates(label, n)[0]).toBe(cid);
  });

  it('includes maker-prefixed variants', () => {
    expect(contentIdCandidates('CCVR', 28)).toContain('h_1270ccvr00028');
    expect(contentIdCandidates('DSVR', 660)).toEqual(['dsvr00660', '13dsvr00660']);
  });

  it('falls back to common prefixes for unknown labels', () => {
    expect(contentIdCandidates('ZZZQVR', 1)).toEqual([
      'zzzqvr00001',
      '1zzzqvr00001',
      '84zzzqvr00001',
      '55zzzqvr00001',
      '13zzzqvr00001',
    ]);
  });
});

describe('contentIdsFromFileNames', () => {
  it.each([
    [['4k2.com@55tmavr00241_1_8k.mp4'], 'TMAVR', 241, ['55tmavr00241']],
    [['h_1270ccvr00028vrv1uhqe1.mp4'], 'CCVR', 28, ['h_1270ccvr00028']],
    [['sett/A/x/13dsvr01955_1_8k.mp4'], '3DSVR', 1955, ['13dsvr01955']],
    [['savr00271vrv18khia1.mp4', 'savr00271vrv18khia2.mp4'], 'SAVR', 271, ['savr00271']],
    [['SAVR-271-A.mp4'], 'SAVR', 271, []],
  ])('%j', (names, label, n, expected) => {
    expect(contentIdsFromFileNames(names, label, n)).toEqual(expected);
  });
});

describe('r18.dev mapping', () => {
  it('maps the real SAVR-271 response', () => {
    const md = mapR18Dev(fixture);
    expect(md?.contentId).toBe('savr00271');
    expect(md?.releaseDate).toBe('2023-10-27');
    expect(md?.runtimeMins).toBe(297);
    expect(md?.maker?.nameEn).toBe('KMPVR-Color-');
    expect(md?.actresses.map((a) => a.nameRomaji)).toContain('Ena Satsuki');
    expect(md?.actresses[0]?.imageUrl).toMatch(
      /^https:\/\/pics\.dmm\.co\.jp\/mono\/actjpgs\/.+\.jpg$/,
    );
    expect(md?.genres.length).toBeGreaterThan(0);
    expect(md?.gallery[0]?.full).toMatch(/savr00271jp-1\.jpg$/);
    expect(md?.jacketFullUrl).toMatch(/savr00271pl\.jpg$/);
    expect(md?.titleEnMachine).toBe(true);
  });

  it('returns null without a content id', () => {
    expect(mapR18Dev({ title_en: 'x' })).toBeNull();
  });

  it('extracts JSON from Chrome <pre> pages and rejects 404 HTML', () => {
    expect(extractJsonFromHtml('<html><body><pre>{"a":"b &amp; c"}</pre></body></html>')).toEqual({
      a: 'b & c',
    });
    expect(extractJsonFromHtml('<html><title>404 Not Found</title></html>')).toBeNull();
  });
});

describe('R18Dev.lookup', () => {
  it('tries candidates in order until one resolves', async () => {
    const urls: string[] = [];
    const fake = {
      get: async (url: string) => {
        urls.push(url);
        return url.includes('13dsvr01955')
          ? {
              status: 200,
              html: `<pre>${JSON.stringify({ ...fixture, content_id: '13dsvr01955' })}</pre>`,
            }
          : { status: 200, html: '<title>404 Not Found</title>' };
      },
    };
    const r = new R18Dev(fake, 0);
    const res = await r.lookup('3DSVR', 1955, ['bogus00001']);
    expect(res.tried).toEqual(['bogus00001', '13dsvr01955']);
    expect(res.metadata?.contentId).toBe('13dsvr01955');
  });

  it('refuses an answer about another title', async () => {
    const get = async () => ({ status: 200, html: `<pre>${JSON.stringify(fixture)}</pre>` });
    const r = new R18Dev({ get }, 0);
    await expect(r.fetchContentId('dsvr01955')).rejects.toThrow();
    // The same one, written with the maker's number in front.
    await expect(r.fetchContentId('1savr00271')).resolves.toMatchObject({ contentId: 'savr00271' });
  });

  it('throws on 5xx so the runner can retry', async () => {
    const r = new R18Dev({ get: async () => ({ status: 503, html: '' }) }, 0);
    await expect(r.lookup('SAVR', 1)).rejects.toThrow(/503/);
  });

  it('treats only real 404s as not-found; soft blocks and odd pages are never "not found"', async () => {
    const r = (status: number, html: string) =>
      new R18Dev({ get: async () => ({ status, html }) }, 0);
    await expect(r(404, '').fetchContentId('x')).resolves.toBeNull();
    await expect(r(200, '<title>404 Not Found</title>').fetchContentId('x')).resolves.toBeNull();
    await expect(r(403, '<html>denied</html>').fetchContentId('x')).rejects.toBeInstanceOf(
      CloudflareBlockedError,
    );
    await expect(
      r(200, '<title>Just a moment...</title><div id="cf-chl-widget">').fetchContentId('x'),
    ).rejects.toBeInstanceOf(CloudflareBlockedError);
    await expect(
      r(200, '<html><body>maintenance</body></html>').fetchContentId('x'),
    ).rejects.toThrow(/unexpected response/);
    await expect(r(200, '').fetchContentId('x')).rejects.toThrow(/unexpected response/);
  });
});

describe('FlareSolverr client', () => {
  it('creates a session once and returns the solution', async () => {
    const calls: Record<string, unknown>[] = [];
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push(body);
      const payload =
        body.cmd === 'sessions.create'
          ? { status: 'ok', session: 's1' }
          : { status: 'ok', solution: { status: 200, response: '<pre>{}</pre>' } };
      return new Response(JSON.stringify(payload));
    }) as typeof fetch;
    const fs = new FlareSolverr('http://x/v1', 1000, fakeFetch);
    await fs.get('https://a');
    await fs.get('https://b');
    expect(calls.map((c) => c.cmd)).toEqual(['sessions.create', 'request.get', 'request.get']);
    expect(calls[2]?.session).toBe('s1');
  });

  it('maps a Cloudflare refusal to CloudflareBlockedError and drops the session', async () => {
    const cmds: string[] = [];
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { cmd: string };
      cmds.push(body.cmd);
      if (body.cmd === 'sessions.create')
        return new Response(JSON.stringify({ status: 'ok', session: 's' }));
      return new Response(
        JSON.stringify({
          status: 'error',
          message: 'Error: Error solving the challenge. Cloudflare has blocked this request.',
        }),
      );
    }) as typeof fetch;
    const fs = new FlareSolverr('http://x/v1', 1000, fakeFetch);
    await expect(fs.get('https://a')).rejects.toBeInstanceOf(CloudflareBlockedError);
    await expect(fs.get('https://a')).rejects.toBeInstanceOf(CloudflareBlockedError);
    expect(cmds.filter((c) => c === 'sessions.create')).toHaveLength(2);
  });

  it('uses a fresh session id after a block, destroys the tainted one, and recreates vanished sessions', async () => {
    const calls: { cmd: string; session?: string }[] = [];
    let mode: 'block' | 'gone' | 'ok' = 'block';
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { cmd: string; session?: string };
      calls.push(body);
      if (body.cmd === 'sessions.create' || body.cmd === 'sessions.destroy')
        return new Response(JSON.stringify({ status: 'ok', session: body.session }));
      if (mode === 'block')
        return new Response(
          JSON.stringify({ status: 'error', message: 'Cloudflare has blocked this request' }),
        );
      if (mode === 'gone') {
        mode = 'ok';
        return new Response(
          JSON.stringify({ status: 'error', message: "This session doesn't exist." }),
        );
      }
      return new Response(
        JSON.stringify({ status: 'ok', solution: { status: 200, response: 'ok' } }),
      );
    }) as typeof fetch;
    const fs = new FlareSolverr('http://x/v1', 1000, fakeFetch);
    await expect(fs.get('https://a')).rejects.toBeInstanceOf(CloudflareBlockedError);
    mode = 'gone';
    await expect(fs.get('https://a')).resolves.toEqual({ status: 200, html: 'ok' });
    const created = calls.filter((c) => c.cmd === 'sessions.create').map((c) => c.session);
    expect(new Set(created).size).toBe(created.length); // never reuses an id
    expect(created).toHaveLength(3); // initial, after block, after "doesn't exist"
    expect(calls.find((c) => c.cmd === 'sessions.destroy')?.session).toBe(created[0]);
  });

  /** Answers page requests with `page(url)`, and keeps what was asked. */
  const browser = (page: (url: string) => Promise<object> | object) => {
    const calls: { cmd: string; url?: string }[] = [];
    const fetchImpl = (async (_: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { cmd: string; url?: string };
      calls.push(body);
      const answer = body.cmd === 'request.get' ? await page(body.url ?? '') : { status: 'ok' };
      return new Response(JSON.stringify(answer));
    }) as typeof fetch;
    const cmds = (cmd: string) => calls.filter((c) => c.cmd === cmd).length;
    return { fs: new FlareSolverr('http://x/v1', 1000, fetchImpl), cmds };
  };
  const shows = (response: string) => ({ status: 'ok', solution: { status: 200, response } });

  it('loads one page at a time: there is one tab, which shows the last one asked for', async () => {
    let tab = '';
    const { fs, cmds } = browser(async (url) => {
      tab = url;
      await new Promise((r) => setTimeout(r, 20));
      return shows(tab);
    });
    const pages = await Promise.all(['https://a', 'https://b', 'https://c'].map((u) => fs.get(u)));
    expect(pages.map((p) => p.html)).toEqual(['https://a', 'https://b', 'https://c']);
    expect(cmds('sessions.create')).toBe(1);
  });

  it('goes on with the next page after one that failed', async () => {
    const { fs } = browser((url) =>
      url === 'https://a' ? { status: 'error', message: 'Something odd' } : shows('fine'),
    );
    const [a, b] = await Promise.allSettled([fs.get('https://a'), fs.get('https://b')]);
    expect(a).toMatchObject({ status: 'rejected' });
    expect(b).toMatchObject({ status: 'fulfilled', value: { html: 'fine' } });
  });

  it('stays open for whoever still uses it, unless the app is closing', async () => {
    const { fs, cmds } = browser(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return shows('fine');
    });
    const one = fs.get('https://a');
    await fs.close();
    await one;
    expect(cmds('sessions.destroy')).toBe(0);
    await fs.close();
    expect(cmds('sessions.destroy')).toBe(1);
    const two = fs.get('https://b');
    await new Promise((r) => setTimeout(r, 5));
    await fs.close(true);
    expect(cmds('sessions.destroy')).toBe(2);
    await two;
  });

  it('knows a page that didn’t load from a refusal, though both start with the same words', async () => {
    const { fs, cmds } = browser(() => ({
      status: 'error',
      message:
        'Error: Error solving the challenge. Message: unknown error: net::ERR_CONNECTION_RESET',
    }));
    await expect(fs.get('https://a')).rejects.toBeInstanceOf(PageLoadError);
    expect(cmds('request.get')).toBe(1);
  });

  it('opens a new browser when the window crashed, once', async () => {
    const { fs, cmds } = browser(() => ({
      status: 'error',
      message:
        'Error: Error solving the challenge. Message: no such window: target window already closed',
    }));
    await expect(fs.get('https://a')).rejects.toBeInstanceOf(FlareSolverrError);
    expect(cmds('request.get')).toBe(2);
    expect(cmds('sessions.create')).toBe(2);
  });

  it('decodes entities without crashing on invalid code points', () => {
    expect(extractJsonFromHtml('<pre>{"a":"&#x41;&#9999999999;&amp;"}</pre>')).toEqual({
      a: 'A&#9999999999;&',
    });
  });

  it('raises FlareSolverrError, which blames no title, for an answer that is not its own', async () => {
    for (const body of ['<html>502 Bad Gateway</html>', 'null', '']) {
      const fetchImpl = (async () => new Response(body, { status: 502 })) as typeof fetch;
      const fs = new FlareSolverr('http://x/v1', 1000, fetchImpl);
      await expect(fs.get('https://r18.dev/')).rejects.toThrow(FlareSolverrError);
    }
  });

  it('raises FlareSolverrError when unreachable', async () => {
    const fs = new FlareSolverr('http://x/v1', 1000, (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch);
    await expect(fs.get('https://a')).rejects.toBeInstanceOf(FlareSolverrError);
  });
});

describe('RateLimiter / withRetry', () => {
  it('spaces calls by the minimum interval', async () => {
    let t = 0;
    const slept: number[] = [];
    const rl = new RateLimiter(
      800,
      () => t,
      async (ms) => {
        slept.push(ms);
        t += ms;
      },
    );
    await rl.wait();
    await rl.wait();
    await rl.wait();
    expect(slept).toEqual([800, 800]);
  });

  it('retries with backoff and finally throws', async () => {
    let n = 0;
    const sleeps: number[] = [];
    await expect(
      withRetry(
        async () => {
          n++;
          throw new Error('boom');
        },
        { attempts: 3, baseMs: 10, sleep: async (ms) => void sleeps.push(ms) },
      ),
    ).rejects.toThrow('boom');
    expect(n).toBe(3);
    expect(sleeps).toEqual([10, 20]);
  });
});

async function jacket(w = 800, h = 538): Promise<Buffer> {
  // Left half blue (back cover), right half red (front cover), with light noise so the JPEG
  // is realistically sized (DMM placeholders are tiny and get rejected).
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    const jitter = (i * 2654435761) % 40;
    raw[i * 3] = x < w / 2 ? jitter : 215 + jitter;
    raw[i * 3 + 1] = jitter;
    raw[i * 3 + 2] = x < w / 2 ? 215 + jitter : jitter;
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe('makePoster', () => {
  it('crops the right 47.2% of a landscape jacket', async () => {
    const p = await makePoster(await jacket());
    expect(p.width).toBe(Math.round(800 * FRONT_COVER_FRACTION));
    expect(p.height).toBe(538);
    expect(Number.parseInt(p.color.slice(1, 3), 16)).toBeGreaterThan(150); // red front cover dominates
  });

  it('keeps portrait images as they are', async () => {
    const img = await sharp({
      create: { width: 300, height: 450, channels: 3, background: '#808080' },
    })
      .jpeg()
      .toBuffer();
    const p = await makePoster(img);
    expect([p.width, p.height]).toEqual([300, 450]);
  });
});

describe('scrapeTargets (runner)', () => {
  let tmp: string;
  let storage: AppStorage;
  let db: DB;
  beforeAll(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-scrape-'));
    const lib = path.join(tmp, 'lib');
    mkdirSync(lib);
    storage = new AppStorage(path.join(tmp, 'data'), [lib], { requireSeparateVolume: false });
    db = openDb(storage);
    const mk = (dvdId: string, label: string, number: number, file: string): Title => ({
      key: dvdId,
      kind: 'jav',
      dvdId,
      label,
      number,
      idSource: 'file',
      conflict: null,
      displayName: dvdId,
      shelf: 'sett/A',
      folders: ['sett/A'],
      parts: [
        {
          path: path.join(lib, file),
          rel: `sett/A/${file}`,
          dir: 'sett/A',
          name: file,
          ext: '.mp4',
          size: 1,
          mtimeMs: 1,
          part: 1,
        },
      ],
      subtitles: [],
      totalSize: 1,
    });
    const result: ScanResult = {
      titles: [
        mk('SAVR-271', 'SAVR', 271, 'savr00271vrv18khia1.mp4'),
        mk('NOPE-001', 'NOPE', 1, 'nope-001.mp4'),
        mk('CDN-002', 'CDN', 2, 'cdn00002.mp4'),
      ],
      errors: [],
      filesSeen: 3,
      skippedSmall: [],
      durationMs: 1,
    };
    saveScan(db, result, {});
  });
  afterAll(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('scrapes, falls back to the CDN, records not-found, and is resumable', async () => {
    const jpg = await jacket();
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (url.includes('cdn00002pl.jpg') || url.includes('savr00271pl.jpg')) {
        return init?.method === 'HEAD'
          ? new Response(null, { status: 200, headers: { 'content-length': '50000' } })
          : new Response(jpg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const r18 = {
      lookup: async (label: string) => ({
        metadata: label === 'SAVR' ? mapR18Dev(fixture) : null,
        tried: [`${label.toLowerCase()}x`],
      }),
    };
    const targets = titlesToScrape(db);
    expect(targets.map((t) => t.key)).toEqual(['CDN-002', 'NOPE-001', 'SAVR-271']);
    const res = await scrapeTargets(
      { db, storage, r18, fetchImpl: fakeFetch, sleep: async () => undefined },
      targets,
    );
    expect(res.counts).toMatchObject({ scraped: 1, 'cover-only': 1, 'not-found': 1 });

    const row = db.prepare('SELECT * FROM titles WHERE key = ?').get('SAVR-271') as Record<
      string,
      unknown
    >;
    expect(row.scrape_status).toBe('scraped');
    expect(row.cover_dir).toBe('covers/SAVR-271');
    expect(
      readFileSync(path.join(storage.dataDir, 'covers/SAVR-271/poster.webp')).length,
    ).toBeGreaterThan(100);
    const actresses = db
      .prepare('SELECT count(*) n FROM title_actresses WHERE title_key = ?')
      .get('SAVR-271') as { n: number };
    expect(actresses.n).toBe(7);
    // Resumable: nothing pending left.
    expect(titlesToScrape(db)).toHaveLength(0);
  });

  it('cools down after a Cloudflare block, retries the same title, and gives up eventually', async () => {
    const targets = titlesToScrape(db, { only: ['NOPE-001'] });
    const slept: number[] = [];
    let calls = 0;
    const flaky = {
      lookup: async () => {
        calls++;
        if (calls <= 2) throw new CloudflareBlockedError('blocked');
        return { metadata: null, tried: ['x'] };
      },
    };
    const events: string[] = [];
    const ok = await scrapeTargets(
      {
        db,
        storage,
        r18: flaky,
        fetchImpl: (async () => new Response(null, { status: 404 })) as typeof fetch,
        sleep: async (ms) => void slept.push(ms),
        cooldownsMs: [100, 200, 300],
      },
      targets,
      (e) => events.push(e.type),
    );
    expect(ok.aborted).toBeNull();
    expect(slept).toEqual([100, 200]);
    expect(events).toEqual(['start', 'cooldown', 'start', 'cooldown', 'start', 'done']);

    const dead = {
      lookup: async () => {
        throw new CloudflareBlockedError('blocked');
      },
    };
    const res = await scrapeTargets(
      { db, storage, r18: dead, sleep: async () => undefined, cooldownsMs: [1, 1] },
      targets,
    );
    expect(res.aborted).toMatch(/keeps blocking/);
  });

  it('adds jitter to the rate limiter', async () => {
    let t = 0;
    const slept: number[] = [];
    const rl = new RateLimiter(
      1000,
      () => t,
      async (ms) => {
        slept.push(ms);
        t += ms;
      },
      500,
      () => 0.5,
    );
    await rl.wait();
    await rl.wait();
    expect(slept).toEqual([1250]);
  });

  it('keeps metadata (and the previous cover) when a re-scrape cannot download the cover', async () => {
    const targets = titlesToScrape(db, { only: ['SAVR-271'] });
    const events: string[] = [];
    const res = await scrapeTargets(
      {
        db,
        storage,
        r18: { lookup: async () => ({ metadata: mapR18Dev(fixture), tried: ['savr00271'] }) },
        fetchImpl: (async () => new Response(null, { status: 500 })) as typeof fetch,
        sleep: async () => undefined,
      },
      targets,
      (e) => e.type === 'done' && events.push(e.info),
    );
    expect(res.counts.scraped).toBe(1);
    expect(events[0]).toMatch(/cover download failed/);
    const row = db
      .prepare('SELECT scrape_status, cover_dir FROM titles WHERE key = ?')
      .get('SAVR-271');
    expect(row).toEqual({ scrape_status: 'scraped', cover_dir: 'covers/SAVR-271' });
  });

  it('stops promptly when Ctrl+C arrives during a long cooldown', async () => {
    let stop = false;
    let slices = 0;
    const res = await scrapeTargets(
      {
        db,
        storage,
        r18: {
          lookup: async () => {
            throw new CloudflareBlockedError('blocked');
          },
        },
        sleep: async () => {
          if (++slices === 3) stop = true;
        },
        shouldStop: () => stop,
        cooldownsMs: [30 * 60_000],
      },
      titlesToScrape(db, { only: ['NOPE-001'] }),
    );
    expect(res.aborted).toMatch(/stopped/);
    expect(slices).toBe(3); // not 360 five-second slices
  });

  const none = (async () => new Response(null, { status: 404 })) as typeof fetch;
  const statusOf = (key: string) =>
    (db.prepare('SELECT scrape_status s FROM titles WHERE key = ?').get(key) as { s: string }).s;

  it('asks again later for a title that not every site could be asked about', async () => {
    const run = (incomplete: boolean) =>
      scrapeTargets(
        {
          db,
          storage,
          r18: {
            lookup: async () => ({
              metadata: null,
              tried: ['x'],
              ...(incomplete && { incomplete }),
            }),
          },
          fetchImpl: none,
          sleep: async () => undefined,
        },
        titlesToScrape(db, { only: ['NOPE-001'] }),
      );
    expect((await run(true)).counts.failed).toBe(1);
    expect(statusOf('NOPE-001')).toBe('failed');
    const again = () => titlesToScrape(db, { retryFailed: true }).map((t) => t.key);
    expect(again()).toEqual(['NOPE-001']);
    expect((await run(false)).counts['not-found']).toBe(1);
    expect(again()).toEqual([]);
  });

  it('tries a page that didn’t load again, instead of ending the run', async () => {
    let calls = 0;
    const lookup = async () => {
      if (++calls === 1) throw new PageLoadError('net::ERR_CONNECTION_RESET');
      return { metadata: null, tried: ['x'] };
    };
    const res = await scrapeTargets(
      { db, storage, r18: { lookup }, fetchImpl: none, sleep: async () => undefined },
      titlesToScrape(db, { only: ['NOPE-001'] }),
    );
    expect(res).toMatchObject({ aborted: null, counts: { 'not-found': 1 } });
    expect(calls).toBe(2);
  });

  it('takes the cover from the next site when the first one is no picture', async () => {
    const jpg = await jacket();
    const md = mapR18Dev({ ...fixture, content_id: 'nope00001' });
    const other = 'https://pics.dmm.co.jp/other/otherpl.jpg';
    const res = await scrapeTargets(
      {
        db,
        storage,
        r18: {
          lookup: async () => ({ metadata: md, tried: ['x'] }),
          async *pictures(own) {
            yield { ...own, jacketFullUrl: other };
          },
        },
        fetchImpl: (async (url: string) =>
          url === other
            ? new Response(jpg, { headers: { 'content-type': 'image/jpeg' } })
            : new Response('tiny', { headers: { 'content-type': 'image/jpeg' } })) as typeof fetch,
        sleep: async () => undefined,
      },
      titlesToScrape(db, { only: ['NOPE-001'] }),
    );
    expect(res.counts.scraped).toBe(1);
    expect(db.prepare('SELECT cover_dir FROM titles WHERE key = ?').pluck().get('NOPE-001')).toBe(
      'covers/NOPE-001',
    );
  });

  it('stops cleanly when asked and aborts on FlareSolverr outage', async () => {
    const targets = titlesToScrape(db, { force: true });
    const stopped = await scrapeTargets(
      {
        db,
        storage,
        r18: { lookup: async () => ({ metadata: null, tried: [] }) },
        shouldStop: () => true,
      },
      targets,
    );
    expect(stopped.aborted).toMatch(/stopped/);
    const outage = await scrapeTargets(
      {
        db,
        storage,
        r18: {
          lookup: async () => {
            throw new FlareSolverrError('down');
          },
        },
      },
      targets,
    );
    expect(outage.aborted).toBe('down');
  });
});
