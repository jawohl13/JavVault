import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReadonlySource } from '../src/fs/readonly-source.js';
import { guessSubtitleLang, scanLibrary } from '../src/scan/scanner.js';

let lib: string;
const files: Record<string, number> = {
  'sett/4QQQQ/2023-10-27 SAVR-271 8K/savr00271vrv18khia1.mp4': 10,
  'sett/4QQQQ/2023-10-27 SAVR-271 8K/savr00271vrv18khia2.mp4': 10,
  'sett/4QQQQ/2023-10-27 SAVR-271 8K/savr00271vrv18khia10.mp4': 10,
  'sett/4QQQQ/2023-10-27 SAVR-271 8K/savr00271vrv18khia1.srt': 0,
  'sett/4QQQQ/2023-10-27 SAVR-271 8K/歡迎加入.jpg': 0,
  'sett/GAL/Alice/crvr-291/crvr00291_1_8k.mp4': 10,
  'sett/GAL/Alice/crvr-291/raw_subs/crvr00291_1_8k.ja.pass1.srt': 0,
  'subs/3dsvr-1957/13dsvr01957_1_8k.mp4': 10,
  'subs/3dsvr-1957/13dsvr01957_1_8k.ja.merged.whisperjav.srt': 0,
  'subs/3dsvr-1957/13dsvr01957_1_8k.srt': 0,
  'sett/A/dsvr-1957-copy/dsvr-1957-1.mp4': 10, // duplicate copy, alias label
  'sett/A/WEIRD-100/abc00200_1.mp4': 10, // folder/file conflict
  'sett/OTHER-MISC/VRBANGERS_let_me_teach_you_8K.mp4': 10,
  'sett/joi/SAVR-999 sample.mp4': 0.1, // too small → skipped
  'non/MV/Alchemy.mp4': 10,
  'non/MV/Edge.mp4': 10,
  'sett/OTHER-MISC/SexLikeReal.22.11.09.Some.Release[rarbg]/SLR_Originals_x_28927.mp4': 10,
  'sett/STUDIO/Hana Sample/VKRM-1270/vrkm01270_1_8k.mp4': 10, // typo'd folder name
};

beforeAll(() => {
  lib = mkdtempSync(path.join(os.tmpdir(), 'javvr-scan-'));
  for (const [rel, mb] of Object.entries(files)) {
    const abs = path.join(lib, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, Buffer.alloc(Math.round(mb * 1024 * 1024)));
  }
});
afterAll(() => rmSync(lib, { recursive: true, force: true }));

const scan = () =>
  scanLibrary(new ReadonlySource([lib]), {
    videoExtensions: ['.mp4', '.wmv'],
    subtitleExtensions: ['.srt'],
    otherShelves: ['non', 'sett/OTHER-MISC'],
  });

describe('scanLibrary', () => {
  it('groups parts into titles in natural order with shelves', async () => {
    const { titles } = await scan();
    const savr = titles.find((t) => t.dvdId === 'SAVR-271');
    expect(savr?.parts.map((p) => p.name)).toEqual([
      'savr00271vrv18khia1.mp4',
      'savr00271vrv18khia2.mp4',
      'savr00271vrv18khia10.mp4',
    ]);
    expect(savr?.parts.map((p) => p.part)).toEqual([1, 2, 3]);
    expect(savr?.shelf).toBe('sett/4QQQQ');
    expect(savr?.subtitles).toHaveLength(1);
    expect(titles.find((t) => t.dvdId === 'CRVR-291')?.shelf).toBe('sett/GAL/Alice');
  });

  it('attaches subtitles from video-less subfolders like raw_subs/', async () => {
    const { titles } = await scan();
    const crvr = titles.find((t) => t.dvdId === 'CRVR-291');
    expect(crvr?.subtitles.map((s) => s.lang)).toEqual(['ja']);
  });

  it('merges DSVR/3DSVR copies into one title and records both folders', async () => {
    const { titles } = await scan();
    const t = titles.find((x) => x.key === 'DSVR-1957');
    expect(t?.dvdId).toBe('3DSVR-1957');
    expect(t?.folders).toHaveLength(2);
    expect(t?.subtitles).toHaveLength(2);
  });

  it('flags folder/file ID conflicts for review', async () => {
    const { titles } = await scan();
    expect(titles.find((t) => t.dvdId === 'ABC-200')?.conflict).toMatch(/WEIRD-100/);
  });

  it('uses the parent as shelf for typo-named title folders and single-clip release folders', async () => {
    const { titles } = await scan();
    expect(titles.find((t) => t.dvdId === 'VRKM-1270')?.shelf).toBe('sett/STUDIO/Hana Sample');
    const slr = titles.find((t) => t.parts[0]?.name.startsWith('SLR_'));
    expect(slr?.shelf).toBe('sett/OTHER-MISC');
    expect(titles.find((t) => t.displayName === 'Alchemy')?.shelf).toBe('non/MV');
  });

  it('treats configured shelves and unidentifiable files as Other', async () => {
    const { titles, skippedSmall } = await scan();
    const other = titles.filter((t) => t.kind === 'other').map((t) => t.displayName);
    expect(other).toEqual(expect.arrayContaining(['Alchemy', 'VRBANGERS let me teach you 8K']));
    expect(skippedSmall.map((f) => f.name)).toContain('SAVR-999 sample.mp4');
  });

  it('never modifies the library (mtimes unchanged)', async () => {
    const before = Object.keys(files).map((r) => statSync(path.join(lib, r)).mtimeMs);
    await scan();
    const after = Object.keys(files).map((r) => statSync(path.join(lib, r)).mtimeMs);
    expect(after).toEqual(before);
  });
});

describe('guessSubtitleLang', () => {
  it.each([
    ['x.ja.pass1.srt', 'ja'],
    ['x.ja.pass2.english.srt', 'en'],
    ['x.en.srt', 'en'],
    ['x.ja.merged.whisperjav.translated.srt', 'en'],
    ['x.srt', 'unknown'],
  ])('%s → %s', (name, lang) => expect(guessSubtitleLang(name)).toBe(lang));
});
