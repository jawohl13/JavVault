/**
 * Preview sheets: N evenly spaced keyframes per video part (default 12 → 3×4 grid).
 * Each frame is stored as two WebP files (480px tile, 1080px lightbox) under
 * data/frames/<hash>/ via AppStorage. See docs/design/ui-spec.md §3.10.
 */
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { AppStorage } from '../fs/app-storage.js';
import {
  detectLayout,
  type GrabOptions,
  type Layout,
  planTimestamps,
} from '../media/ffmpeg-frame.js';

export interface FrameFile {
  path: string;
  rel: string;
  size: number;
  mtime_ms: number;
  duration_s: number | null;
  width: number | null;
  height: number | null;
}

export interface FrameInfo {
  i: number;
  /** Actual timestamp used (may be shifted by the black-frame guard). */
  t: number;
  w: number;
  h: number;
}

export interface FramesResult {
  dir: string;
  layout: Layout;
  frames: FrameInfo[];
  usedCuda: boolean;
}

export type Grabber = (input: string, t: number, o: GrabOptions) => Promise<Buffer>;

export interface GenerateOptions {
  count?: number;
  /** Try CUDA first; falls back to CPU (and stays on CPU) after a CUDA failure. */
  cuda?: boolean;
  /** Average luma below this counts as a black frame. */
  blackLuma?: number;
  /** Seconds to step forward when a frame is black. */
  blackStepS?: number;
  blackRetries?: number;
}

/**
 * Includes size and date: previews follow a file that moves, so a different file that later takes
 * the old path must not end up in the same folder.
 */
export const framesDirFor = (f: Pick<FrameFile, 'path' | 'size' | 'mtime_ms'>) =>
  `frames/${createHash('sha1')
    .update(`${f.path.toLowerCase()}|${f.size}|${f.mtime_ms}`)
    .digest('hex')
    .slice(0, 16)}`;

export async function meanLuma(img: Buffer): Promise<number> {
  const { channels } = await sharp(img).stats();
  const [r, g, b] = [channels[0]?.mean ?? 0, channels[1]?.mean ?? 0, channels[2]?.mean ?? 0];
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

export async function generateFrames(
  storage: AppStorage,
  file: FrameFile,
  grab: Grabber,
  opts: GenerateOptions = {},
): Promise<FramesResult> {
  const count = opts.count ?? 12;
  if (!Number.isInteger(count) || count < 1) throw new Error(`Invalid frame count: ${count}`);
  const blackLuma = opts.blackLuma ?? 16;
  const retries = opts.blackRetries ?? 3;
  const duration = file.duration_s ?? 0;
  if (!(duration > 0)) throw new Error('Unknown duration (run `pnpm scan --probe` first)');
  // Never step past the next planned frame in short clips: at most half the frame spacing.
  const step = Math.min(opts.blackStepS ?? 20, duration / count / 2);
  const layout = detectLayout(file.width ?? 0, file.height ?? 0, file.rel.split('/').pop());
  const dir = framesDirFor(file);
  let cuda = opts.cuda ?? true;

  const grabSafe = async (t: number): Promise<Buffer> => {
    if (!cuda) return grab(file.path, t, { cuda: false, layout });
    try {
      return await grab(file.path, t, { cuda: true, layout });
    } catch {
      const img = await grab(file.path, t, { cuda: false, layout });
      // CPU worked where CUDA didn't: codec unsupported by NVDEC (e.g. wmv) → CPU for the rest.
      // (If CPU fails too, it's a damaged spot in the file and CUDA stays on.)
      cuda = false;
      return img;
    }
  };

  // A damaged spot in the file (e.g. "Invalid NAL unit size") shouldn't sink the whole part:
  // try a third of the frame spacing later, then earlier, before giving up.
  const nudge = duration / count / 3;
  const grabNear = async (planned: number): Promise<{ t: number; img: Buffer }> => {
    let lastErr: unknown;
    for (const t of [planned, planned + nudge, planned - nudge]) {
      if (t < 0 || t >= duration) continue;
      try {
        return { t, img: await grabSafe(t) };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  };

  const frames: FrameInfo[] = [];
  for (const [i, planned] of planTimestamps(duration, count).entries()) {
    let { t, img } = await grabNear(planned);
    for (let r = 0; r < retries && (await meanLuma(img)) < blackLuma; r++) {
      const next = t + step;
      if (next >= duration - 1) break;
      try {
        img = await grabSafe(next);
        t = next;
      } catch {
        break; // keep the dark frame rather than failing the whole part
      }
    }
    const nn = String(i).padStart(2, '0');
    const large = await sharp(img)
      .resize({ width: 1080, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    const tile = await sharp(img)
      .resize({ width: 480, withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();
    await storage.writeFile(`${dir}/${nn}-1080.webp`, large.data);
    await storage.writeFile(`${dir}/${nn}-480.webp`, tile);
    frames.push({ i, t: Math.round(t * 100) / 100, w: large.info.width, h: large.info.height });
  }
  return { dir, layout, frames, usedCuda: cuda };
}
