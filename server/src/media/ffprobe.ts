/**
 * ffprobe wrapper. ffprobe only READS the source file. Arguments are passed as an array
 * (no shell), so odd file names (spaces, brackets, CJK) are safe.
 */
import { execFile } from 'node:child_process';
import { fileInput, SAFE_CWD, safeSpawnEnv } from './spawn-env.js';

export interface ProbeInfo {
  durationS: number | null;
  width: number | null;
  height: number | null;
  vcodec: string | null;
  fps: number | null;
  bitrate: number | null;
  acodec: string | null;
  raw: unknown;
}

interface FfprobeJson {
  format?: { duration?: string; bit_rate?: string };
  streams?: {
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    avg_frame_rate?: string;
    r_frame_rate?: string;
  }[];
}

function parseRate(r: string | undefined): number | null {
  if (!r) return null;
  const [n, d] = r.split('/').map(Number);
  if (!n || !d) return null;
  return Math.round((n / d) * 100) / 100;
}

export function parseProbe(json: FfprobeJson): ProbeInfo {
  const v = json.streams?.find((s) => s.codec_type === 'video');
  const a = json.streams?.find((s) => s.codec_type === 'audio');
  const num = (x: string | undefined) => (x !== undefined && x !== '' ? Number(x) : null);
  return {
    durationS: num(json.format?.duration),
    width: v?.width ?? null,
    height: v?.height ?? null,
    vcodec: v?.codec_name ?? null,
    fps: parseRate(v?.avg_frame_rate) ?? parseRate(v?.r_frame_rate),
    bitrate: num(json.format?.bit_rate),
    acodec: a?.codec_name ?? null,
    raw: json,
  };
}

export function ffprobe(file: string, bin = 'ffprobe', timeoutMs = 30_000): Promise<ProbeInfo> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', ...fileInput(file)],
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        cwd: SAFE_CWD,
        env: safeSpawnEnv(),
      },
      (err, stdout) => {
        if (err) return reject(err);
        try {
          resolve(parseProbe(JSON.parse(stdout) as FfprobeJson));
        } catch (e) {
          reject(e);
        }
      },
    );
  });
}
