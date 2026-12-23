import type { Cue } from '../server/media.js';

function clock(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  const time = [ms / 3_600_000, (ms / 60_000) % 60, (ms / 1000) % 60].map(two).join(':');
  return `${time},${String(ms % 1000).padStart(3, '0')}`;
}

/** The text of an .srt file; parseCues() reads it back. */
export const formatSrt = (cues: readonly Cue[]): string =>
  cues
    .map(([from, to, text], i) => `${i + 1}\r\n${clock(from)} --> ${clock(to)}\r\n${text}\r\n`)
    .join('\r\n');
