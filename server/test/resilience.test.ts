/** What happens when the drive, ffmpeg or the source goes away halfway. Found in code review. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveScan } from '../src/db/db.js';
import { libraryRevision } from '../src/db/library-repo.js';
import { AppStorage, LockedError } from '../src/fs/app-storage.js';
import { generateMissingFrames } from '../src/pipeline/frames.js';
import { runSync, type SyncEvent } from '../src/pipeline/sync.js';
import { scanLibrary } from '../src/scan/scanner.js';
import { CloudflareBlockedError } from '../src/scrape/flaresolverr.js';
import { scrapeTargets } from '../src/scrape/runner.js';
import { JobManager } from '../src/server/jobs.js';
import { fixtureLibrary } from './fixture-library.js';

// Several full library runs per test, on a PC that may be busy making previews.
vi.setConfig({ testTimeout: 60_000 });

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
const statuses = () =>
  Object.fromEntries(
    (
      f.deps.db.prepare('SELECT frames_status s, count(*) n FROM files GROUP BY s').all() as {
        s: string;
        n: number;
      }[]
    ).map((r) => [r.s, r.n]),
  );

beforeEach(async () => {
  f = await fixtureLibrary({ extra: 24 });
}, 60_000);
afterEach(() => f.dispose());

describe('a drive that is only half there', () => {
  it('keeps video info and previews of missing titles until they are really removed', async () => {
    let grabs = 0;
    let probes = 0;
    const deps = {
      ...f.deps,
      grab: async () => {
        grabs++;
        return f.still;
      },
      probe: async (p: string) => {
        probes++;
        return (f.deps.probe as NonNullable<typeof f.deps.probe>)(p);
      },
    };
    await runSync(deps, { scrape: false });
    const from = path.join(f.lib, 'sett/JAV');
    const away = path.join(f.tmp, 'away');
    renameSync(from, away);
    const events: SyncEvent[] = [];
    const r = await runSync(deps, { scrape: false }, (e) => events.push(e));
    expect(r.removed?.refused).toMatch(/12 of 26 titles are missing/);
    expect(events.some((e) => e.type === 'refused')).toBe(true);

    renameSync(away, from);
    grabs = 0;
    probes = 0;
    await runSync(deps, { scrape: false });
    expect({ grabs, probes }).toEqual({ grabs: 0, probes: 0 });
  });

  it('tries a broken video a few times, then only after it changed', async () => {
    const id = 'sett/JAV/BAD-001/BAD-001.mp4';
    f.put(id, 7000);
    let tries = 0;
    let err: Error = Object.assign(new Error('no ffprobe'), { code: 'ENOENT' });
    const deps = {
      ...f.deps,
      probe: async () => {
        tries++;
        throw err;
      },
    };
    const go = async (times: number, full = false) => {
      tries = 0;
      for (let i = 0; i < times; i++) await runSync(deps, { scrape: false, frames: false, full });
      return tries;
    };
    // That says nothing about the video.
    expect(await go(4)).toBe(4);
    err = Object.assign(new Error('Invalid data'), { code: 1 });
    expect(await go(5)).toBe(3);
    expect(await go(1, true)).toBe(1);
    f.put(id, 7100);
    expect(await go(1)).toBe(1);
  });

  it('does not mistake a copy for a move when the original could not be read', async () => {
    const result = await scanLibrary(f.deps.src, {
      videoExtensions: ['.mp4'],
      subtitleExtensions: ['.srt'],
      otherShelves: ['non'],
      minVideoBytes: 1,
    });
    const clip = result.titles.find((t) => t.kind === 'other');
    const part = clip?.parts[0];
    if (!clip || !part) throw new Error('no clip');
    const copy = {
      ...clip,
      key: 'other:non/copy.mp4',
      parts: [{ ...part, path: `${part.path}.copy.mp4`, rel: 'non/copy.mp4' }],
    };
    const others = result.titles.filter((t) => t !== clip);
    const errors = [{ dir: 'non', message: 'EIO' }];
    const saved = saveScan(f.deps.db, { ...result, titles: [...others, copy], errors }, {});
    expect(saved.movedFiles).toBe(0);
    const row = f.deps.db.prepare('SELECT missing FROM titles WHERE key = ?').get(clip.key);
    expect(row).toEqual({ missing: 0 });
  });
});

describe('previews', () => {
  it('stop, and stay pending, when the drive goes away', async () => {
    const before = statuses();
    renameSync(f.lib, `${f.lib}-away`);
    const r = await generateMissingFrames(f.deps.db, f.deps.storage, {
      src: f.deps.src,
      grab: async () => {
        throw new Error('ffmpeg exit 1: No such file');
      },
    });
    renameSync(`${f.lib}-away`, f.lib);
    expect(r).toMatchObject({ done: 0, failed: 0, aborted: expect.stringContaining('available') });
    expect(statuses()).toEqual(before);
  });

  it('stop, and stay pending, when ffmpeg can’t start', async () => {
    const before = statuses();
    const grab = async () => {
      throw Object.assign(new Error('spawn ffmpeg ENOENT'), { syscall: 'spawn ffmpeg' });
    };
    const r = await generateMissingFrames(f.deps.db, f.deps.storage, { src: f.deps.src, grab });
    expect(r.aborted).toMatch(/ffmpeg could not be started/);
    expect(statuses()).toEqual(before);
    const jobs = new JobManager({ ...f.deps, grab });
    jobs.requestFrames('DSVR-101');
    await jobs.idle();
    expect(jobs.get().error).toMatch(/ffmpeg could not be started/);
  });

  it.each([
    ['ENOSPC', 1, /own data is full/],
    ['EPERM', 3, /couldn’t be saved \(EPERM\)/],
  ])('stay pending when they can’t be saved: %s', async (code, tries, why) => {
    const before = statuses();
    const save = vi.spyOn(f.deps.storage, 'writeFile').mockImplementation(async () => {
      throw Object.assign(new Error(code), { code });
    });
    const grab = vi.fn(async () => f.still);
    const r = await generateMissingFrames(f.deps.db, f.deps.storage, {
      src: f.deps.src,
      grab,
      onEvent: () => undefined,
    });
    save.mockRestore();
    expect(r).toMatchObject({ done: 0, aborted: expect.stringMatching(why) });
    expect(r.failed).toBe(tries - 1);
    expect(statuses()).toEqual(before);
    // Once more, now that it works again.
    const only = ['DSVR-101'];
    const again = await generateMissingFrames(f.deps.db, f.deps.storage, { only, grab });
    expect(again).toMatchObject({ done: 1, failed: 0 });
  });

  it('are marked failed when the video itself is broken, and the screen hears about both', async () => {
    const revision = () => libraryRevision(f.deps.db, f.deps.cfg.folders);
    const start = revision();
    const only = ['DSVR-101'];
    await generateMissingFrames(f.deps.db, f.deps.storage, {
      only,
      src: f.deps.src,
      grab: async () => {
        throw new Error('decode error');
      },
    });
    expect(statuses().failed).toBe(1);
    const failed = revision();
    expect(failed).not.toBe(start);
    await generateMissingFrames(f.deps.db, f.deps.storage, { only, grab: async () => f.still });
    expect(revision()).not.toBe(failed);
  });

  it('never share a folder after a new file takes the place of a moved one', async () => {
    const at = (name: string) => path.join(f.lib, 'sett/JAV/DSVR-101', name);
    renameSync(at('DSVR-101.mp4'), at('DSVR-101-old.mp4'));
    await runSync(f.deps, { scrape: false });
    f.put('sett/JAV/DSVR-101/DSVR-101.mp4', 9000);
    await runSync(f.deps, { scrape: false });
    const dirs = f.deps.db
      .prepare("SELECT frames_dir d FROM files WHERE title_key = 'DSVR-101'")
      .all() as { d: string }[];
    expect(new Set(dirs.map((r) => r.d)).size).toBe(2);
  });

  it('of an opened title are made during a scraping cooldown', async () => {
    let blocked = true;
    const queue = ['DSVR-105'];
    f.put('sett/JAV/DSVR-900/DSVR-900.mp4', 7777);
    let madeDuringScrape = false;
    const deps = {
      ...f.deps,
      takePriority: () => queue.shift(),
      r18: {
        lookup: async () => {
          const row = f.deps.db
            .prepare("SELECT frames_status s FROM files WHERE title_key = 'DSVR-105'")
            .get() as { s: string };
          madeDuringScrape ||= row.s === 'done';
          blocked = false;
          return { metadata: null, tried: [] };
        },
      },
    };
    await runSync(deps, { frames: false });
    expect({ blocked, madeDuringScrape }).toEqual({ blocked: false, madeDuringScrape: true });
  });
});

describe('scraping', () => {
  const target = {
    key: 'SAVR-271',
    dvd_id: 'SAVR-271',
    label: 'SAVR',
    number: 271,
    scrape_attempts: 0,
    scrape_status: 'scraped' as const,
    file_names: '',
  };
  const saved = () =>
    f.deps.db
      .prepare(
        "SELECT t.scrape_status s, m.title_en t FROM titles t JOIN metadata m ON m.title_key = t.key WHERE t.key = 'SAVR-271'",
      )
      .get();

  it('keeps good details when a re-scrape finds nothing or fails', async () => {
    const before = saved();
    const run = (lookup: () => Promise<never | { metadata: null; tried: string[] }>) =>
      scrapeTargets({ ...f.deps, r18: { lookup }, sleep: async () => undefined } as never, [
        target,
      ]);
    await run(async () => ({ metadata: null, tried: [] }));
    expect(saved()).toEqual(before);
    await run(async () => {
      throw new Error('HTTP 500');
    });
    expect(saved()).toEqual(before);
  });

  it('runs waiting work during a cooldown', async () => {
    let between = 0;
    await scrapeTargets(
      {
        ...f.deps,
        r18: {
          lookup: async () => {
            throw new CloudflareBlockedError('blocked');
          },
        },
        sleep: async () => undefined,
        cooldownsMs: [20_000],
        between: async () => {
          between++;
        },
      } as never,
      [target],
    );
    expect(between).toBeGreaterThanOrEqual(5);
  });
});

describe('jobs and locks', () => {
  it('remembers a refused removal while previews are made', async () => {
    const jobs = new JobManager(f.deps);
    renameSync(path.join(f.lib, 'sett/JAV'), path.join(f.tmp, 'away'));
    jobs.startSync();
    await jobs.idle();
    expect(jobs.get().refused).toMatch(/titles are missing/);
    jobs.requestFrames('SAVR-271');
    await jobs.idle();
    expect(jobs.get().refused).toMatch(/titles are missing/);
  });

  it('asks again when more is missing than the question was about', async () => {
    const jobs = new JobManager(f.deps);
    const [jav, sss] = ['sett/JAV', 'sett/SSS'].map((d) => path.join(f.lib, d));
    renameSync(jav ?? '', path.join(f.tmp, 'away'));
    jobs.startSync();
    await jobs.idle();
    expect(jobs.get().refused).toMatch(/12 of 26 titles are missing/);
    renameSync(sss ?? '', path.join(f.tmp, 'away-too'));
    jobs.startSync({ forcePrune: true });
    await jobs.idle();
    expect(jobs.get().refused).toMatch(/24 of 26 titles are missing/);
    jobs.startSync({ forcePrune: true });
    await jobs.idle();
    expect(jobs.get().refused).toBeNull();
    expect(f.deps.db.prepare('SELECT count(*) FROM titles').pluck().get()).toBe(2);
  });

  it('shows what went wrong with a preview that was waiting, instead of ending the app', async () => {
    const jobs = new JobManager(f.deps);
    const lock = vi.spyOn(f.deps.storage, 'acquireLock');
    // Opened at the very end of a job; then the data folder can't be written to any more.
    lock.mockImplementationOnce(() => () => jobs.requestFrames('DSVR-103'));
    lock.mockImplementationOnce(() => {
      throw Object.assign(new Error('EACCES: jobs.lock'), { code: 'EACCES' });
    });
    jobs.requestFrames('DSVR-102');
    await jobs.idle();
    lock.mockRestore();
    expect(jobs.get()).toMatchObject({ running: null, error: 'EACCES: jobs.lock' });
  });

  it('never takes a lock that someone else made just now', () => {
    const lock = path.join(f.deps.storage.dataDir, 'jobs.lock');
    writeFileSync(lock, '999999'); // stale
    const before = readdirSync(f.deps.storage.dataDir);
    // The other one is quicker: its lock is there by the time the stale one would be moved.
    const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      writeFileSync(lock, String(process.ppid));
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    });
    expect(() => f.deps.storage.acquireLock()).toThrow(LockedError);
    kill.mockRestore();
    expect(readFileSync(lock, 'utf8')).toBe(String(process.ppid));
    expect(readdirSync(f.deps.storage.dataDir)).toEqual(before);
  });

  it('leaves no half file behind when saving fails', async () => {
    const { storage } = f.deps;
    mkdirSync(path.join(storage.dataDir, 'covers', 'busy'), { recursive: true });
    writeFileSync(path.join(storage.dataDir, 'covers', 'busy', 'x'), 'x');
    // A folder with something in it has this name.
    await expect(storage.writeFile('covers/busy', 'x')).rejects.toThrow();
    expect(storage.list('covers').filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('ignores a lock from before the PC was restarted', () => {
    const lock = path.join(f.deps.storage.dataDir, 'jobs.lock');
    writeFileSync(lock, String(process.ppid)); // alive, but only by coincidence
    expect(f.deps.storage.lockedByOther()).toBe(process.ppid);
    const beforeBoot = Date.now() / 1000 - os.uptime() - 60;
    utimesSync(lock, beforeBoot, beforeBoot);
    expect(f.deps.storage.lockedByOther()).toBeNull();
    f.deps.storage.acquireLock()();
  });

  it('doesn’t take a lock that is just being made', () => {
    const lock = path.join(f.deps.storage.dataDir, 'jobs.lock');
    writeFileSync(lock, ''); // the pid follows in a moment
    expect(() => f.deps.storage.acquireLock()).toThrow(LockedError);
    const old = Date.now() / 1000 - 60;
    utimesSync(lock, old, old); // it never did: that one crashed
    f.deps.storage.acquireLock()();
  });

  it('leaves no exit listeners behind', () => {
    const before = process.listenerCount('exit');
    for (let i = 0; i < 20; i++) f.deps.storage.acquireLock()();
    expect(process.listenerCount('exit')).toBe(before);
  });
});

describe.runIf(process.platform === 'win32')('separate volume', () => {
  it('starts while a NAS is turned off, but not without knowing where a share of this PC is', () => {
    const start = (root: string) => () => new AppStorage(f.deps.cfg.dataDir, [root]);
    expect(start('\\\\no-such-nas.invalid\\data')).not.toThrow();
    expect(start('\\\\localhost\\no-such-share')).toThrow(/unreachable/);
  });

  const drive = os.tmpdir().slice(0, 1);
  it('refuses before creating anything when the library is this drive by its network name', () => {
    const dir = path.join(f.tmp, 'must-not-exist');
    const unc = `\\\\localhost\\${drive}$${f.lib.slice(2)}`;
    expect(() => new AppStorage(dir, [unc])).toThrow(/same physical volume|unreachable/);
    expect(() => new AppStorage(dir, [`${unc}-gone`])).toThrow(/same physical volume|unreachable/);
    expect(existsSync(dir)).toBe(false);
  });
});

// There an unmounted drive leaves nothing, or an empty folder, on the disk of the system.
describe.skipIf(process.platform === 'win32')('a library drive that isn’t mounted', () => {
  it('lets JavVault start and save, but not when the library is there on the same disk', async () => {
    const root = path.join(f.tmp, 'usb');
    const videos = path.join(root, 'videos');
    const data = path.join(f.tmp, 'own-data');
    const start = (lib: string) => new AppStorage(data, [lib]);
    const storage = start(videos); // no folder at all
    await storage.writeFile('settings.json', '{}');
    mkdirSync(root);
    await start(root).writeFile('settings.json', '{}'); // an empty mount point

    // Never inside it, mounted or not.
    expect(() => new AppStorage(path.join(videos, 'data'), [videos])).toThrow(/overlaps|same/);
    expect(existsSync(videos)).toBe(false);

    mkdirSync(videos);
    writeFileSync(path.join(videos, 'a.mp4'), 'x');
    await expect(storage.writeFile('settings.json', '{}')).rejects.toThrow(/library volume/);
    expect(() => start(videos)).toThrow(/same volume/);
  });
});
