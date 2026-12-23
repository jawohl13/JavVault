/**
 * Grabs ONE keyframe from a video as a JPEG buffer.
 *
 * Safety: ffmpeg gets the library file ONLY as `-i` input and writes ONLY to stdout
 * (`pipe:1`). It is never given an output path, so it cannot create files anywhere —
 * the caller stores the buffer through AppStorage.
 */
import { spawn } from 'node:child_process';
import { fileInput, SAFE_CWD, safeSpawnEnv } from './spawn-env.js';

export type Layout = 'sbs' | 'ou' | 'flat';

/** Side-by-side / over-under / flat, from file-name hints first, then aspect ratio. */
export function detectLayout(width: number, height: number, fileName = ''): Layout {
  const n = fileName.toLowerCase();
  if (/(^|[_\-. ])(tb|ou|3dv|180_tb|360_tb)([_\-. ]|$)/.test(n)) return 'ou';
  if (/(^|[_\-. ])(lr|sbs|3dh|180_sbs|180x180_3dh)([_\-. ]|$)/.test(n)) return 'sbs';
  if (!width || !height) return 'flat';
  const r = width / height;
  if (r >= 1.9) return 'sbs';
  if (Math.abs(r - 1) < 0.05 && height >= 2880) return 'ou';
  return 'flat';
}

/** Left eye for SBS, top eye for OU, whole frame for flat; scaled to at most `maxSize` px. */
export function eyeFilter(layout: Layout, maxSize = 1080): string {
  const crop = layout === 'sbs' ? 'crop=iw/2:ih:0:0,' : layout === 'ou' ? 'crop=iw:ih/2:0:0,' : '';
  return `${crop}scale='min(${maxSize},iw)':-2`;
}

/** Evenly spaced sample points: (i + 0.5) / n through the file. */
export function planTimestamps(durationS: number, n: number): number[] {
  if (!(durationS > 0) || n < 1) return [];
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) / n) * durationS * 100) / 100);
}

export interface GrabOptions {
  cuda: boolean;
  layout: Layout;
  maxSize?: number;
  bin?: string;
  timeoutMs?: number;
}

export function frameArgs(input: string, t: number, o: GrabOptions): string[] {
  return [
    '-v',
    'error',
    '-nostdin',
    ...(o.cuda ? ['-hwaccel', 'cuda'] : []),
    '-skip_frame',
    'nokey',
    '-ss',
    String(Math.max(0, t)),
    ...fileInput(input),
    '-frames:v',
    '1',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    eyeFilter(o.layout, o.maxSize),
    '-f',
    'image2pipe',
    '-c:v',
    'mjpeg',
    '-q:v',
    '3',
    'pipe:1',
  ];
}

export function grabFrame(input: string, t: number, o: GrabOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(o.bin ?? 'ffmpeg', frameArgs(input, t, o), {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: SAFE_CWD,
      env: safeSpawnEnv(),
    });
    const chunks: Buffer[] = [];
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, o.timeoutMs ?? 60_000);
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length > 0) resolve(buf);
      else
        reject(
          new Error(
            timedOut
              ? `ffmpeg timed out at t=${t}`
              : `ffmpeg exit ${code} at t=${t}: ${stderr.trim().slice(0, 300) || 'no frame'}`,
          ),
        );
    });
  });
}
