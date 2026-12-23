import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStorage } from '../src/fs/app-storage.js';
import { ReadonlySource } from '../src/fs/readonly-source.js';
import { FolderMemory } from '../src/scan/folder-memory.js';
import { type ScanOptions, scanLibrary } from '../src/scan/scanner.js';

let tmp: string;
let lib: string;
let storage: AppStorage;
const HOUR = 3600_000;

const put = (rel: string, bytes = 100) => {
  mkdirSync(path.dirname(path.join(lib, rel)), { recursive: true });
  writeFileSync(path.join(lib, rel), Buffer.alloc(bytes));
};
/** Gives a folder a date long enough ago to be trusted. */
const age = (rel: string, hours = 1) => {
  const at = new Date(Math.floor(Date.now() / 1000) * 1000 - hours * HOUR);
  utimesSync(path.join(lib, rel), at, at);
};

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-memory-'));
  lib = path.join(tmp, 'lib');
  storage = new AppStorage(path.join(tmp, 'data'), [lib], { requireSeparateVolume: false });
  put('SAVR-271/savr-271.mp4');
  put('SAVR-271/savr-271.srt');
  put('SAVR-271/cover.jpg');
  put('drama/episode.mp4');
  for (const d of ['SAVR-271', 'drama', '']) age(d);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(tmp, { recursive: true, force: true });
});

async function scan(opts: Partial<ScanOptions> = {}, full = false) {
  const src = new ReadonlySource([lib]);
  const list = vi.spyOn(src, 'listFolder');
  const stat = vi.spyOn(src, 'statListed');
  const memory = await FolderMemory.load(storage, ['.mp4', '.srt'], { full, covers: () => true });
  const result = await scanLibrary(src, {
    videoExtensions: ['.mp4'],
    subtitleExtensions: ['.srt'],
    otherShelves: [],
    needsId: () => true,
    minVideoBytes: 1,
    memory,
    ...opts,
  });
  await memory.save(!result.errors.length);
  const short = (p: string) => path.relative(src.roots[0] ?? lib, p);
  return {
    ids: result.titles.map((t) => t.dvdId),
    result,
    read: list.mock.calls.map(([, dir]) => short(dir)).sort(),
    videos: stat.mock.calls.map(([p]) => path.basename(p)).filter((n) => n.endsWith('.mp4')),
  };
}

describe('folder memory', () => {
  it('reads nothing again when nothing changed, with the same result', async () => {
    const first = await scan();
    expect(first.read).toEqual(['', 'SAVR-271', 'drama']);
    const second = await scan();
    expect(second.read).toEqual([]);
    expect(second.videos).toEqual(['savr-271.mp4']); // no ID: not asked for
    expect(second.result.titles).toEqual(first.result.titles);
    expect(second.result.titles[0]?.subtitles).toHaveLength(1);
    expect(second.result.filesSeen).toBe(first.result.filesSeen);
  });

  it('reads only the folder something was added to, renamed in or removed from', async () => {
    await scan();
    put('SAVR-271/savr-271-2.mp4');
    let r = await scan();
    expect(r.read).toEqual(['SAVR-271']);
    expect(r.result.titles[0]?.parts).toHaveLength(2);
    // Changed a moment ago: not trusted yet.
    expect((await scan()).read).toEqual(['SAVR-271']);
    age('SAVR-271', 2);
    await scan();
    expect((await scan()).read).toEqual([]);

    renameSync(path.join(lib, 'SAVR-271'), path.join(lib, 'SAVR-300'));
    r = await scan();
    expect(r.read).toEqual(['', 'SAVR-300']);
    rmSync(path.join(lib, 'SAVR-300'), { recursive: true });
    expect((await scan()).ids).toEqual([]);
  });

  it('notices a video that was replaced without a new folder date', async () => {
    await scan();
    put('SAVR-271/savr-271.mp4', 500);
    put('drama/episode.mp4', 500);
    const r = await scan({ inLibrary: (p) => p.endsWith('episode.mp4') });
    expect(r.read).toEqual([]);
    expect(r.result.titles[0]?.totalSize).toBe(500);
    expect(r.videos.sort()).toEqual(['episode.mp4', 'savr-271.mp4']);
  });

  it('looks again when a remembered video or folder is gone behind an old date', async () => {
    put('series/a/ABP-480.mp4');
    put('series/b/ABP-481.mp4');
    for (const d of ['series/a', 'series/b', 'series', '']) age(d);
    await scan();
    rmSync(path.join(lib, 'SAVR-271/savr-271.mp4'));
    put('SAVR-271/savr-271-new.mp4');
    age('SAVR-271');
    rmSync(path.join(lib, 'series/a'), { recursive: true });
    age('series');
    const r = await scan();
    expect(r.result.errors).toEqual([]);
    expect(r.ids.sort()).toEqual(['ABP-481', 'SAVR-271']);
    const names = r.result.titles.flatMap((t) => t.parts.map((p) => p.name));
    expect(names).toContain('savr-271-new.mp4');
    expect(names).not.toContain('savr-271.mp4');
    expect((await scan()).result.errors).toEqual([]);
  });

  it('reads everything when asked to, after a week, and when the file is damaged', async () => {
    await scan();
    expect((await scan({}, true)).read).toHaveLength(3);
    expect((await scan()).read).toHaveLength(0);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 24 * HOUR });
    expect((await scan()).read).toHaveLength(3);
    vi.useRealTimers();
    await storage.writeFile('folder-memory.json', '{"vers');
    expect((await scan()).read).toHaveLength(3);
  });

  it('reports a drive that is away and still remembers it afterwards', async () => {
    await scan();
    renameSync(lib, `${lib}-away`);
    const src = new ReadonlySource([lib]);
    const memory = await FolderMemory.load(storage, ['.mp4', '.srt'], { covers: () => true });
    const away = await scanLibrary(src, {
      videoExtensions: ['.mp4'],
      subtitleExtensions: ['.srt'],
      otherShelves: [],
      memory,
    });
    expect(away.errors).toHaveLength(1);
    await memory.save(false);
    renameSync(`${lib}-away`, lib);
    expect((await scan()).read).toEqual([]);
  });
});
