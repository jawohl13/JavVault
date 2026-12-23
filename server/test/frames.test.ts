import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { framesDirFor, type Grabber, generateFrames } from '../src/frames/generator.js';
import { AppStorage } from '../src/fs/app-storage.js';
import { detectLayout, eyeFilter, frameArgs, planTimestamps } from '../src/media/ffmpeg-frame.js';

describe('ffmpeg frame helpers', () => {
  it.each([
    [8192, 4096, 'x.mp4', 'sbs'],
    [4096, 4096, 'x.mp4', 'ou'],
    [1920, 1080, 'x.mp4', 'flat'],
    [5760, 2880, 'DeviantsVR_180_180x180_3dh.mp4', 'sbs'],
    [3840, 3840, 'clip_TB.mp4', 'ou'],
  ])('%ix%i %s → %s', (w, h, n, layout) => expect(detectLayout(w, h, n)).toBe(layout));

  it('plans 12 evenly spaced timestamps', () => {
    const ts = planTimestamps(1200, 12);
    expect(ts).toHaveLength(12);
    expect(ts[0]).toBe(50);
    expect(ts[11]).toBe(1150);
    expect(planTimestamps(0, 12)).toEqual([]);
  });

  it('crops the left eye for SBS and the top eye for OU', () => {
    expect(eyeFilter('sbs')).toMatch(/^crop=iw\/2:ih:0:0,/);
    expect(eyeFilter('ou')).toMatch(/^crop=iw:ih\/2:0:0,/);
    expect(eyeFilter('flat')).toMatch(/^scale=/);
  });

  it('SAFETY: ffmpeg only gets the source as -i and writes to stdout', () => {
    const src = 'E:\\Videos\\VR\\sett\\A\\x.mp4';
    const args = frameArgs(src, 12.5, { cuda: true, layout: 'sbs' });
    expect(args.at(-1)).toBe('pipe:1');
    const input = `file:${src}`;
    expect(args.filter((a) => a.includes(src))).toEqual([input]);
    expect(args[args.indexOf(input) - 1]).toBe('-i');
    expect(args[args.indexOf('-protocol_whitelist') + 1]).toBe('file');
    expect(args).not.toContain('-y');
    expect(args.some((a) => /\.(jpe?g|png|webp|mp4)$/i.test(a) && a !== input)).toBe(false);
  });
});

describe('generateFrames', () => {
  let tmp: string;
  let storage: AppStorage;
  beforeAll(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-frames-'));
    mkdirSync(path.join(tmp, 'lib'));
    storage = new AppStorage(path.join(tmp, 'data'), [path.join(tmp, 'lib')], {
      requireSeparateVolume: false,
    });
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const img = (v: number) =>
    sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r: v, g: v, b: v } } })
      .jpeg()
      .toBuffer();
  const file = {
    path: 'unused',
    rel: 'sett/A/a.mp4',
    size: 1,
    mtime_ms: 1,
    duration_s: 1200,
    width: 8192,
    height: 4096,
  };

  it('writes 480/1080 WebP pairs, skips black frames, and falls back from CUDA to CPU', async () => {
    const calls: { t: number; cuda: boolean }[] = [];
    const grab: Grabber = async (_in, t, o) => {
      calls.push({ t, cuda: o.cuda });
      if (o.cuda) throw new Error('NVDEC unsupported');
      return img(t === 150 ? 0 : 128); // frame #1 (t=150) is black → retried at 170
    };
    const r = await generateFrames(
      storage,
      { ...file, path: path.join(tmp, 'lib', 'a.mp4') },
      grab,
      { count: 12 },
    );
    expect(r.layout).toBe('sbs');
    expect(r.usedCuda).toBe(false);
    expect(r.frames).toHaveLength(12);
    expect(r.frames[1]?.t).toBe(170);
    expect(r.frames[0]?.w).toBe(1080);
    expect(calls.filter((c) => c.cuda)).toHaveLength(1); // CUDA tried once only
    const written = readdirSync(path.join(storage.dataDir, r.dir));
    expect(written).toHaveLength(24);
    expect(written).toContain('00-480.webp');
    expect(r.dir).toBe(framesDirFor({ ...file, path: path.join(tmp, 'lib', 'a.mp4') }));
  });

  it('keeps a dark frame when the retry grab fails, and caps the black-frame step in short clips', async () => {
    const times: number[] = [];
    const grab: Grabber = async (_in, t) => {
      times.push(t);
      if (times.length === 2) throw new Error('seek past end');
      return img(0); // everything is black
    };
    const r = await generateFrames(
      storage,
      { ...file, path: path.join(tmp, 'lib', 'b.mp4'), duration_s: 40 },
      grab,
      {
        count: 4,
        cuda: false,
      },
    );
    expect(r.frames).toHaveLength(4);
    expect(r.frames[0]?.t).toBe(5); // retry failed → original timestamp kept
    // spacing is 10 s, so steps are at most 5 s instead of 20 s
    expect(times.slice(2, 4)).toEqual([15, 20]);
  });

  it('steps around a damaged spot instead of failing the part, without dropping CUDA', async () => {
    const calls: { t: number; cuda: boolean }[] = [];
    const grab: Grabber = async (_in, t, o) => {
      calls.push({ t, cuda: o.cuda });
      if (t === 55) throw new Error('Invalid NAL unit size'); // corrupt on both decoders
      return img(128);
    };
    const r = await generateFrames(
      storage,
      { ...file, path: path.join(tmp, 'lib', 'c.mp4'), duration_s: 120 },
      grab,
      {
        count: 12,
      },
    );
    expect(r.frames[5]?.t).toBeCloseTo(58.33, 1);
    expect(r.usedCuda).toBe(true);
    expect(calls.filter((c) => c.t === 55).map((c) => c.cuda)).toEqual([true, false]);
  });

  it('rejects a zero/invalid frame count', async () => {
    await expect(generateFrames(storage, file, async () => img(1), { count: 0 })).rejects.toThrow(
      /frame count/,
    );
  });

  it('refuses files without a probed duration', async () => {
    await expect(
      generateFrames(storage, { ...file, duration_s: null }, async () => img(1)),
    ).rejects.toThrow(/duration/);
  });
});
