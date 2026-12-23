import { describe, expect, it } from 'vitest';
import { cleanName, extractId, identify, parseId } from '../src/scan/id-matcher.js';

describe('extractId — shapes seen in the real library', () => {
  it.each([
    // folder names
    ['2023-10-27 SAVR-271 8K', 'SAVR-271'],
    ['第一會所新片@SIS001@KIWVR-328-A', 'KIWVR-328'],
    ['CLVR-091[VR] Harem with 3 Runaway Gals', 'CLVR-091'],
    ['2019-03-20 CCVR-028 Nao Jinguji', 'CCVR-028'],
    ['HNVR-136-8K', 'HNVR-136'],
    ['WAVR-216-A', 'WAVR-216'],
    ['dandyhqvr-015', 'DANDYHQVR-015'],
    ['3dsvr-1955', '3DSVR-1955'],
    ['dsvr01482', 'DSVR-1482'],
    ['dsvr01583-1', 'DSVR-1583'],
    ['urvrsp00438_8k', 'URVRSP-438'],
    ['bibivr00038pl', 'BIBIVR-038'],
    ['fcvr00028.part1', 'FCVR-028'],
    ['WAVR00201', 'WAVR-201'],
    ['13dsvr00984pl', '3DSVR-984'],
    // file names
    ['savr00271vrv18khia1.mp4', 'SAVR-271'],
    ['13dsvr01955_1_8k.mp4', '3DSVR-1955'],
    ['CLVR-091-A.mp4', 'CLVR-091'],
    ['dsvr-1205-3.mp4', 'DSVR-1205'],
    ['h_1270ccvr00028vrv1uhqe1.mp4', 'CCVR-028'],
    ['h_1127gopj00584vrv1uhqe2.mp4', 'GOPJ-584'],
    ['4k2.com@55tmavr00241_1_8k.mp4', 'TMAVR-241'],
    ['4k2.com@nkkvr00135_2_8k.mp4', 'NKKVR-135'],
    ['489155.com@JUVR-281.PART1_8K.mp4', 'JUVR-281'],
    ['546265_3xplanet_SAVR-995_001.mp4', 'SAVR-995'],
    ['1nhvr00123_1_8k.mp4', 'NHVR-123'],
    ['[98t.tv]1nhvr-184-1.mp4', 'NHVR-184'],
    ['VKRM-1270', 'VKRM-1270'],
    ['ajvr00319_1_8k.ja.pass1.srt', 'AJVR-319'],
    // the site behind the ID
    ['SONE-123@hhd800.com.mp4', 'SONE-123'],
    ['ABP-123-C@abc123.mp4', 'ABP-123'],
    ['SAVR-271@SIS001.mp4', 'SAVR-271'],
    // a number that is also a picture size
    ['savr01080_1_8k.mp4', 'SAVR-1080'],
    ['SAVR-540.mp4', 'SAVR-540'],
  ])('%s → %s', (input, expected) => {
    expect(extractId(input)?.dvdId).toBe(expected);
  });

  it.each([
    '4Z63790R_480p.mp4',
    'JM_5583.mp4',
    'GlFRiHL6_480p.mp4',
    'DeviantsVR_Special_Meeting_2700p_180_180x180_3dh.mp4',
    'VRBANGERS_let_me_teach_you_baby_8K_180x180_3dh.mp4',
    'EPORNER.COM - [YkoAy6hY4v3] Booked Asians - XXX VR (2160).mp4',
    'AstroDomina_Long_Awaited_Sex_original_29746_MKX200.mp4',
    "[VR PMV] Fountains of Wayne - Stacy's Mom (5K, h.265).mp4",
    'Alchemy.mp4',
    '4QQQQ',
    'Mio Sample',
  ])('no ID in %s', (input) => {
    expect(extractId(input)).toBeNull();
  });

  it('collapses DSVR and 3DSVR into one grouping key', () => {
    expect(extractId('dsvr-1955')?.key).toBe(extractId('13dsvr01955_1_8k')?.key);
  });

  it('cleans prefixes and extensions', () => {
    expect(cleanName('2024-03-16 SAVR-335 8K Ena Satsuki')).toBe('SAVR-335 8K Ena Satsuki');
    expect(cleanName('4k2.com@aqumam00020_1_uhq.mp4')).toBe('aqumam00020_1_uhq');
  });
});

describe('names that only look like an ID', () => {
  it.each([
    'Guilty of Romance 2011 Uncut Remux-1080p.mkv',
    'lostempire-1080p-sample.mkv',
    'Show EP-01.mkv',
    'Quartet-01.mp4',
    '[BNS-DA] Hanayome to Papa-01.avi',
    'Star Trek Deep Space Nine S07E08 - The Siege of AR-558 (1080p).mkv',
    'movie1080p.mp4',
    'Holiday2160p.mkv',
    'GOPR0123.mp4',
    'clip001.mp4',
  ])('%s', (name) => expect(extractId(name)).toBeNull());
  it('takes a short number only when someone typed it', () => {
    expect(parseId('savr-27')?.dvdId).toBe('SAVR-027');
    expect(extractId('DSVR-1658 More Tra-01.mp4')?.dvdId).toBe('DSVR-1658');
  });
  it('believes the folder when the file only has letters and a number', () => {
    const id = (file: string, folder: string) => {
      const r = identify(file, folder);
      return [r.match?.dvdId, r.source, !!r.conflict];
    };
    expect(id('teaser123.mp4', 'ABP-480')).toEqual(['ABP-480', 'folder', true]);
    // Written the way DMM does, or with a hyphen: that is an ID by itself.
    expect(id('savr00271.mp4', 'ABP-480')).toEqual(['SAVR-271', 'file', true]);
    expect(id('SAVR-271.mp4', 'ABP-480')).toEqual(['SAVR-271', 'file', true]);
    expect(id('savr271.mp4', 'SAVR-271')).toEqual(['SAVR-271', 'file', false]);
    expect(id('part 1.mp4', 'ABP-480')).toEqual(['ABP-480', 'folder', false]);
    expect(id('holiday.mp4', 'Holidays')).toEqual([undefined, null, false]);
  });
  it('still reads a real one beside a picture size', () => {
    expect(extractId('SHKD-811 - Miyu Yanagi.1080p.mp4')?.dvdId).toBe('SHKD-811');
    expect(extractId('ABP-480.mp4')?.dvdId).toBe('ABP-480');
    expect(extractId('SAVR-271part1.mp4')?.dvdId).toBe('SAVR-271');
  });
});
