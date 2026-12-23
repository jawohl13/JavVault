import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppStorage, sameDevice, UnsafeWriteError } from '../src/fs/app-storage.js';
import { loadConfig } from '../src/fs/config.js';
import { DanglingLinkError, isInside, realpathDeep } from '../src/fs/paths.js';
import { OutsideLibraryError, ReadonlySource } from '../src/fs/readonly-source.js';

let tmp: string;
let library: string;
let dataDir: string;

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-safety-'));
  library = path.join(tmp, 'library');
  dataDir = path.join(tmp, 'data');
  mkdirSync(path.join(library, 'sett', 'A', 'SAVR-271'), { recursive: true });
  writeFileSync(path.join(library, 'sett', 'A', 'SAVR-271', 'savr00271-1.mp4'), 'x');
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// Tests share one drive, so the separate-volume rule is relaxed here; it is tested on its own below.
const storage = () => new AppStorage(dataDir, [library], { requireSeparateVolume: false });

describe('AppStorage write guard', () => {
  it('writes inside the data dir', async () => {
    const p = await storage().writeFile('covers/x.txt', 'ok');
    expect(readFileSync(p, 'utf8')).toBe('ok');
  });

  it.each([
    () => path.join(library, 'evil.txt'),
    () => path.join(library, 'sett', 'A', 'SAVR-271', 'poster.jpg'),
    () => path.join(dataDir, '..', 'library', 'evil.txt'),
    () => '../library/evil.txt',
    () => path.join(tmp, 'outside.txt'),
    // Elsewhere these are odd names for a file inside the data dir.
    ...(process.platform === 'win32'
      ? [() => 'C:\\Windows\\evil.txt', () => '\\\\server\\share\\evil.txt']
      : []),
  ])('refuses write target #%#', async (target) => {
    await expect(storage().writeFile(target(), 'x')).rejects.toBeInstanceOf(UnsafeWriteError);
    expect(() => storage().writable(target())).toThrow(UnsafeWriteError);
  });

  it('refuses writes through a junction/symlink that points into the library', async () => {
    const s = storage();
    const link = path.join(s.dataDir, 'sneaky');
    symlinkSync(library, link, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(s.writeFile(path.join(link, 'evil.txt'), 'x')).rejects.toBeInstanceOf(
      UnsafeWriteError,
    );
    expect(existsSync(path.join(library, 'evil.txt'))).toBe(false);
  });

  it('refuses a data dir inside a library root', () => {
    expect(
      () => new AppStorage(path.join(library, 'data'), [library], { requireSeparateVolume: false }),
    ).toThrow(UnsafeWriteError);
  });

  it('refuses a data dir on the same volume as a library root (default)', () => {
    expect(() => new AppStorage(dataDir, [library])).toThrow(/same volume/);
  });

  // Opt-in only: even existsSync/realpath on the real library drive is avoided by default.
  it.runIf(process.env.JAVVR_TEST_E === '1')(
    'refuses a data dir on E: before creating anything',
    () => {
      const probe = 'E:\\__javvr_should_never_exist__';
      expect(() => new AppStorage(probe, ['E:\\Videos\\VR'])).toThrow(UnsafeWriteError);
      expect(existsSync(probe)).toBe(false);
    },
  );

  it('detects the same physical volume, including through a UNC admin-share alias', () => {
    expect(sameDevice(dataDir, library)).toBe(true); // both in the OS temp dir
    expect(sameDevice(dataDir, path.join(dataDir, 'nope', 'nope'))).toBeNull();
    if (process.platform === 'win32') {
      const drive = os.tmpdir().slice(0, 1);
      const unc = `\\\\localhost\\${drive}$${os.tmpdir().slice(2)}`;
      if (existsSync(unc)) expect(sameDevice(unc, os.tmpdir())).toBe(true);
    }
  });

  it('can delete only cache entries, and has no other methods than these', () => {
    // A new one belongs here only after a look at what it can write or delete.
    expect(Object.getOwnPropertyNames(AppStorage.prototype).sort()).toEqual([
      'acquireLock',
      'close',
      'constructor',
      'free',
      'list',
      'lockedByOther',
      'mkdir',
      'path',
      'readCacheImage',
      'readText',
      'removeCacheEntry',
      'sqliteFile',
      'writable',
      'write',
      'writeFile',
    ]);
  });

  it.runIf(process.platform === 'win32')(
    'refuses a UNC data dir (e.g. \\\\localhost\\E$ aliasing the library drive)',
    () => {
      // Uses the temp drive's admin share, never the real library drive.
      const unc = `\\\\localhost\\${os.tmpdir().slice(0, 1)}$\\javvr-unc-test`;
      expect(() => new AppStorage(unc, [library], { requireSeparateVolume: false })).toThrow(
        /not UNC/,
      );
    },
  );

  const junction = (target: string, link: string) =>
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

  it('refuses writes through a dangling link (destination unknowable)', async () => {
    const s = storage();
    const link = path.join(s.dataDir, 'dangling');
    junction(path.join(tmp, 'does-not-exist-yet'), link);
    expect(() => s.writable(path.join(link, 'x.txt'))).toThrow(DanglingLinkError);
    await expect(s.writeFile(path.join(link, 'x.txt'), 'x')).rejects.toThrow();
    expect(existsSync(path.join(tmp, 'does-not-exist-yet'))).toBe(false);
  });

  it('refuses a SQLite DB whose -wal side file is a link', () => {
    const s = storage();
    mkdirSync(path.join(tmp, 'wal-target'), { recursive: true });
    junction(path.join(tmp, 'wal-target'), path.join(s.dataDir, 'linked.db-wal'));
    expect(() => s.sqliteFile('linked.db')).toThrow(UnsafeWriteError);
    expect(s.sqliteFile('plain.db')).toBe(path.join(s.dataDir, 'plain.db'));
  });
});

describe('paths & config', () => {
  it('isInside does not treat "..foo" siblings as outside, nor "../x" as inside', () => {
    expect(isInside(path.join(tmp, 'a', '..b'), path.join(tmp, 'a'))).toBe(true);
    expect(isInside(path.join(tmp, 'b'), path.join(tmp, 'a'))).toBe(false);
  });

  it('JAVVR_LIBRARY_ROOTS adds roots but never removes configured ones', () => {
    const cfgFile = path.join(tmp, 'cfg.json');
    writeFileSync(cfgFile, JSON.stringify({ libraryRoots: [library], dataDir: './d' }));
    const prev = process.env.JAVVR_LIBRARY_ROOTS;
    process.env.JAVVR_LIBRARY_ROOTS = path.join(tmp, 'second');
    try {
      const cfg = loadConfig(cfgFile);
      expect(cfg.folders.map((x) => x.path)).toEqual([
        realpathDeep(library),
        realpathDeep(path.join(tmp, 'second')),
      ]);
      expect(cfg.dataDir).toBe(path.join(tmp, 'd'));
    } finally {
      if (prev === undefined) delete process.env.JAVVR_LIBRARY_ROOTS;
      else process.env.JAVVR_LIBRARY_ROOTS = prev;
    }
  });

  it('rejects a config without library roots', () => {
    const cfgFile = path.join(tmp, 'empty.json');
    writeFileSync(cfgFile, '{}');
    const prev = process.env.JAVVR_LIBRARY_ROOTS;
    delete process.env.JAVVR_LIBRARY_ROOTS;
    try {
      expect(() => loadConfig(cfgFile)).toThrow(/libraryRoots/);
    } finally {
      if (prev !== undefined) process.env.JAVVR_LIBRARY_ROOTS = prev;
    }
  });
});

describe('ReadonlySource', () => {
  it('walks and reads inside the library', async () => {
    const src = new ReadonlySource([library]);
    const rels: string[] = [];
    for await (const e of src.walk()) rels.push(e.rel);
    expect(rels).toContain('sett/A/SAVR-271/savr00271-1.mp4');
    expect((await src.stat(path.join(library, 'sett'))).isDirectory()).toBe(true);
  });

  it('refuses paths outside the library', async () => {
    const src = new ReadonlySource([library]);
    expect(() => src.resolve(path.join(tmp, 'outside'))).toThrow(OutsideLibraryError);
    expect(() => src.resolve(path.join(library, '..', 'data'))).toThrow(OutsideLibraryError);
  });

  it('exposes no mutating methods', () => {
    const names = Object.getOwnPropertyNames(ReadonlySource.prototype);
    for (const n of names)
      expect(n).not.toMatch(
        /write|rename|unlink|rm|mkdir|chmod|chown|utime|copy|move|delete|truncate/i,
      );
  });
});

describe('static safety scan of server/src', () => {
  const srcDir = path.resolve(__dirname, '../src');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory()
        ? files(path.join(dir, d.name))
        : d.name.endsWith('.ts')
          ? [path.join(dir, d.name)]
          : [],
    );
  const rel = (f: string) => path.relative(srcDir, f).split(path.sep).join('/');

  it('only src/fs/* imports node:fs', () => {
    for (const f of files(srcDir)) {
      if (rel(f).startsWith('fs/')) continue;
      expect(readFileSync(f, 'utf8'), rel(f)).not.toMatch(
        /from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs/,
      );
    }
  });

  it('only five modules can change files', () => {
    // What only reads. Everything else counts as writing, also what Node adds later.
    const reads = new Set([
      'createReadStream',
      'existsSync',
      'lstat',
      'lstatSync',
      'opendir',
      'opendirSync',
      'readdir',
      'readdirSync',
      'readFile',
      'readFileSync',
      'realpathSync',
      'stat',
      'statfs',
      'statfsSync',
      'statSync',
    ]);
    const writers = files(path.join(srcDir, 'fs'))
      .filter((f) => {
        const text = readFileSync(f, 'utf8');
        const lists = [
          ...text.matchAll(/import \{([^}]*)\} from ['"](?:node:)?fs(?:\/promises)?['"]/g),
        ];
        // Only as a list of names: `import fs from` or import() would bring everything.
        const all = text.match(/['"](?:node:)?fs(?:\/promises)?['"]/g) ?? [];
        expect(lists, rel(f)).toHaveLength(all.length);
        return lists
          .flatMap(([, names]) => (names ?? '').split(','))
          .map((n) => n.trim())
          .some((n) => n && !n.startsWith('type ') && !reads.has(n.split(/\s+as\s+/)[0] ?? n));
      })
      .map(rel);
    expect(writers).toEqual([
      'fs/app-storage.ts',
      'fs/config-file.ts',
      'fs/data-move.ts',
      'fs/program-store.ts',
      'fs/subtitle-writer.ts',
    ]);
  });

  it('subtitle-writer.ts can only make new files, or write over one it was shown', () => {
    const text = readFileSync(path.join(srcDir, 'fs/subtitle-writer.ts'), 'utf8');
    expect(text.match(/from 'node:fs[^']*'/g)).toEqual(["from 'node:fs/promises'"]);
    expect(text).toMatch(
      /import \{ type FileHandle, lstat, open, statfs \} from 'node:fs\/promises'/,
    );
    expect(text.match(/\bopen\([^)]*\)/g)).toEqual(["open(target, 'wx')", "open(target, 'r+')"]);
  });

  it('program-store.ts writes only where AppStorage allows it', () => {
    const text = readFileSync(path.join(srcDir, 'fs/program-store.ts'), 'utf8');
    const calls = [...text.matchAll(/(?<![.\w])(rm|rename|createWriteStream)\(([^\n]*)/g)];
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const [, , args] of calls) expect(args).toMatch(/^(this\.)?storage\.writable\(/);
    // Nothing else that writes is even imported.
    expect(text).not.toMatch(
      /\b(writeFile|unlink|copyFile|cp|mkdir|open|appendFile)(Sync)?\b[^(\n]*from/,
    );
    expect(text).toMatch(/import \{ readdir, rename, rm, statfs \} from 'node:fs\/promises'/);
    expect(text).toMatch(/import \{ createWriteStream, existsSync \} from 'node:fs'/);
  });

  it('only src/media/* imports child_process', () => {
    for (const f of files(srcDir)) {
      if (rel(f).startsWith('media/')) continue;
      expect(readFileSync(f, 'utf8'), rel(f)).not.toMatch(/(node:)?child_process/);
    }
  });

  it('has no fs/sqlite back doors (createRequire, getBuiltinModule, node:sqlite, sharp.toFile, ATTACH/VACUUM INTO/backup)', () => {
    for (const f of files(srcDir)) {
      const text = readFileSync(f, 'utf8');
      expect(text, rel(f)).not.toMatch(
        /createRequire|getBuiltinModule|['"](node:)?(module|sqlite)['"]|\.toFile\(|\bATTACH\s+(DATABASE\b|['"?])|VACUUM\s+INTO|\.backup\(/,
      );
    }
  });

  it('only db/db.ts opens databases, and only via AppStorage.sqliteFile', () => {
    for (const f of files(srcDir)) {
      const text = readFileSync(f, 'utf8');
      if (rel(f) === 'db/db.ts') {
        expect(text.match(/new Database\(/g)).toHaveLength(1);
        expect(text).toMatch(/new Database\(storage\.sqliteFile\(/);
      } else {
        expect(text, rel(f)).not.toMatch(/new Database\(|from ['"]better-sqlite3['"]/);
      }
    }
  });

  it('media tools are spawned with the hardened env/cwd and file: inputs', () => {
    for (const name of ['media/ffmpeg-frame.ts', 'media/ffprobe.ts']) {
      const text = readFileSync(path.join(srcDir, name), 'utf8');
      expect(text, name).toMatch(/env: safeSpawnEnv\(\)/);
      expect(text, name).toMatch(/cwd: SAFE_CWD/);
      expect(text, name).toMatch(/\.\.\.fileInput\(/);
    }
  });

  it('readonly-source.ts contains no write APIs', () => {
    const text = readFileSync(path.join(srcDir, 'fs/readonly-source.ts'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    expect(text).not.toMatch(
      /\b(writeFile|appendFile|rename|unlink|rmdir|rm|mkdir|copyFile|cp|chmod|chown|utimes|truncate|createWriteStream|symlink|link)\s*\(/,
    );
    expect(text).not.toMatch(/flags:\s*['"](?!r['"])/);
  });
});

describe('external-input hardening', () => {
  it('strips FFREPORT from the media-tool environment and pins cwd off the library', async () => {
    const { safeSpawnEnv, SAFE_CWD, fileInput } = await import('../src/media/spawn-env.js');
    process.env.FFREPORT = 'file=E\\:/report.log';
    try {
      expect(safeSpawnEnv().FFREPORT).toBeUndefined();
    } finally {
      delete process.env.FFREPORT;
    }
    // Windows looks for programs there first: not in a folder where anything can put one.
    if (process.platform === 'win32') expect(SAFE_CWD).toMatch(/^[a-z]:\\Windows\\System32$/i);
    expect(existsSync(SAFE_CWD)).toBe(true);
    expect(fileInput('concat:a|b')).toEqual([
      '-protocol_whitelist',
      'file',
      '-i',
      'file:concat:a|b',
    ]);
  });

  it('only downloads images over https from DMM image hosts', async () => {
    const { isAllowedImageUrl, downloadImage } = await import('../src/scrape/images.js');
    expect(isAllowedImageUrl('https://pics.dmm.co.jp/digital/video/a/apl.jpg')).toBe(true);
    expect(isAllowedImageUrl('https://awsimgsrc.dmm.co.jp/x.jpg')).toBe(true);
    for (const bad of [
      'http://pics.dmm.co.jp/a.jpg',
      'https://pics.dmm.co.jp.evil.com/a.jpg',
      'file:///E:/x.jpg',
      'https://127.0.0.1/a.jpg',
      'not a url',
    ])
      expect(isAllowedImageUrl(bad), bad).toBe(false);
    let fetched = false;
    await expect(
      downloadImage('https://evil.example/a.jpg', (async () => {
        fetched = true;
        return new Response(null);
      }) as typeof fetch),
    ).rejects.toThrow(/not allowed/);
    expect(fetched).toBe(false);
  });
});
