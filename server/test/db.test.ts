import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, openDb, ScanRefusedError, saveProbe, saveScan } from '../src/db/db.js';
import {
  filesNeedingFrames,
  framesSummary,
  markFramesFailed,
  saveFrames,
} from '../src/db/frames-repo.js';
import { AppStorage } from '../src/fs/app-storage.js';
import { parseProbe } from '../src/media/ffprobe.js';
import type { ScanResult, Title } from '../src/scan/scanner.js';

let tmp: string;
let lib: string;
let db: DB;

const title = (key: string, kind: 'jav' | 'other', file: string, size = 10): Title => ({
  key,
  kind,
  dvdId: kind === 'jav' ? key : null,
  label: kind === 'jav' ? (key.split('-')[0] ?? null) : null,
  number: kind === 'jav' ? Number(key.split('-')[1]) : null,
  idSource: kind === 'jav' ? 'file' : null,
  conflict: null,
  displayName: key,
  shelf: kind === 'jav' ? 'sett/A' : 'non',
  folders: ['sett/A'],
  parts: [
    {
      path: path.join(lib, file),
      rel: `sett/A/${file}`,
      dir: 'sett/A',
      name: file,
      ext: '.mp4',
      size,
      mtimeMs: 1,
      part: 1,
    },
  ],
  subtitles: [],
  totalSize: size,
});

const result = (titles: Title[], errors: ScanResult['errors'] = []): ScanResult => ({
  titles,
  errors,
  filesSeen: titles.length,
  skippedSmall: [],
  durationMs: 1,
});

const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-db-'));
  lib = path.join(tmp, 'lib');
  mkdirSync(lib);
  db = openDb(new AppStorage(path.join(tmp, 'data'), [lib], { requireSeparateVolume: false }));
  saveScan(
    db,
    result([title('SAVR-271', 'jav', 'savr-271.mp4'), title('clip', 'other', 'clip.mp4')]),
    {},
  );
});
afterAll(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('saveScan guard against wiping the library', () => {
  it('refuses an empty scan when the DB has titles (drive unplugged)', () => {
    expect(() => saveScan(db, result([]), {})).toThrow(ScanRefusedError);
    expect(count('SELECT count(*) n FROM files')).toBe(2);
  });

  it('never deletes rows when the scan had read errors', () => {
    saveScan(
      db,
      result([title('SAVR-271', 'jav', 'savr-271.mp4')], [{ dir: 'non', message: 'EACCES' }]),
      {},
    );
    expect(count('SELECT count(*) n FROM files')).toBe(2);
    expect(count('SELECT count(*) n FROM titles WHERE missing = 1')).toBe(0);
  });

  it('does delete/mark missing after a clean scan', () => {
    saveScan(db, result([title('SAVR-271', 'jav', 'savr-271.mp4')]), {});
    // The missing title keeps its files' data until pruning decides it is really gone.
    expect(count('SELECT count(*) n FROM files')).toBe(2);
    expect(count("SELECT count(*) n FROM titles WHERE missing = 1 AND key = 'clip'")).toBe(1);
    // restore for the frames tests
    saveScan(
      db,
      result([title('SAVR-271', 'jav', 'savr-271.mp4'), title('clip', 'other', 'clip.mp4')]),
      {},
    );
  });
});

describe('frames repo', () => {
  const probe = (file: string) =>
    saveProbe(
      db,
      { path: path.join(lib, file), size: 10, mtime_ms: 1 } as never,
      parseProbe({
        format: { duration: '600', bit_rate: '1000' },
        streams: [
          {
            codec_type: 'video',
            width: 8192,
            height: 4096,
            codec_name: 'hevc',
            avg_frame_rate: '60/1',
          },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
      } as never),
    );

  it('parses ffprobe output', () => {
    const p = parseProbe({
      format: { duration: '12.5' },
      streams: [{ codec_type: 'video', width: 1920, height: 1080, r_frame_rate: '30000/1001' }],
    } as never);
    expect(p).toMatchObject({
      durationS: 12.5,
      width: 1920,
      height: 1080,
      acodec: null,
      bitrate: null,
    });
    expect(p.fps).toBeCloseTo(29.97, 2);
  });

  it('leaves videos without an ID out, records done/failed, and retries failures only when asked or changed', () => {
    probe('savr-271.mp4');
    probe('clip.mp4');
    const todo = filesNeedingFrames(db);
    expect(todo.map((t) => t.title_key)).toEqual(['SAVR-271']);
    expect(filesNeedingFrames(db, { only: ['SAVR-271'], limit: 1 })).toHaveLength(1);

    const [savr] = todo as [(typeof todo)[0]];
    saveFrames(db, savr, { dir: 'frames/x', layout: 'flat', frames: [], usedCuda: true });
    expect(framesSummary(db)).toEqual({ done: 1 });
    markFramesFailed(db, savr, 'boom');
    expect(framesSummary(db)).toEqual({ failed: 1 });
    expect(filesNeedingFrames(db)).toHaveLength(0);
    expect(filesNeedingFrames(db, { retryFailed: true }).map((t) => t.title_key)).toEqual([
      'SAVR-271',
    ]);

    // The failed file is replaced (new size) → retried without --retry-failed.
    saveScan(
      db,
      result([title('SAVR-271', 'jav', 'savr-271.mp4', 20), title('clip', 'other', 'clip.mp4')]),
      {},
    );
    expect(filesNeedingFrames(db).map((t) => t.title_key)).toEqual(['SAVR-271']);
  });
});
