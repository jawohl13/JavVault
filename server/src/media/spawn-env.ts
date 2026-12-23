/**
 * Spawn options for external media tools. They only ever read the library and write to stdout,
 * but we still remove the ways they could write files on their own:
 *  - FFREPORT would make ffmpeg/ffprobe write a log file into the working directory;
 *  - the working directory is pinned to a Windows folder rather than wherever the CLI was started
 *    (which could be on the library drive). Windows looks there first for a program without a full
 *    path, so it must be a folder only an administrator can put programs in, unlike %TEMP%.
 */
import { tmpdir } from 'node:os';
import path from 'node:path';

export function safeSpawnEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(FFREPORT|AV_LOG_FORCE)/i.test(k)) delete env[k];
  return env;
}

export const SAFE_CWD =
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
    : tmpdir();

/**
 * Input arguments that force ffmpeg's plain file protocol, so a crafted name like "concat:…" or
 * "http://…" can't be interpreted as anything but a local file.
 */
export const fileInput = (input: string): string[] => [
  '-protocol_whitelist',
  'file',
  '-i',
  `file:${input}`,
];
