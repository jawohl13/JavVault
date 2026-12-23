const GB = 1024 ** 3;

export function bytes(n: number): string {
  if (n >= 1024 * GB) return `${(n / (1024 * GB)).toFixed(1)} TB`;
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}

/** Timestamp: 1:14, 12:05, 1:02:09 */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Running time: 48 min, 3 h 02 m */
export function runtime(seconds: number): string {
  const min = Math.round(seconds / 60);
  if (min < 1) return `${Math.round(seconds)} sec`;
  return min < 60
    ? `${min} min`
    : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} m`;
}

/** How long work will take, no more exact than it can be: 7 min, 1 h 50 m, 14 hours. */
export function estimate(seconds: number): string {
  const min = Math.max(1, Math.ceil(seconds / 60));
  if (min < 15) return `${min} min`;
  return min < 600 ? runtime(Math.round(min / 5) * 300) : `${Math.round(min / 60)} hours`;
}

/** Resolution class from the frame width (VR is side by side, so 8K = 7680+ across). */
export function resolution(width: number): string | null {
  if (width >= 7600) return '8K';
  if (width >= 6500) return '7K';
  if (width >= 5700) return '6K';
  if (width >= 5000) return '5K';
  if (width >= 3800) return '4K';
  return width > 0 ? 'HD' : null;
}

export const count = (n: number): string => n.toLocaleString('en-US');

export const plural = (n: number, word: string): string =>
  `${count(n)} ${word}${n === 1 ? '' : 's'}`;

/** How far a job is. The first scan of a folder can't know how many files there will be. */
export const progressText = (job: { done: number; total: number }): string =>
  job.total ? `${count(job.done)} / ${count(job.total)}` : plural(job.done, 'file');

/** "sett/GAL/Alice" → "GAL › Alice". `sett/` holds almost everything, so it says nothing. */
export const shelfLabel = (shelf: string): string =>
  shelf
    .replace(/^sett\//, '')
    .split('/')
    .join(' › ');

export const hasJapanese = (s: string): boolean => /[\u3040-\u30ff\u3400-\u9fff]/.test(s);

/** What to type in each headset app. HereSphere needs its own page. */
export const headsetApps = (address: string) => [
  { app: 'HereSphere', address: `${address}/heresphere` },
  { app: 'DeoVR', address },
];

/** "just now", "2 minutes ago", "3 hours ago" */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return 'just now';
  const [n, unit] =
    s < 3600
      ? [Math.round(s / 60), 'minute']
      : s < 86400
        ? [Math.round(s / 3600), 'hour']
        : [Math.round(s / 86400), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

/** The folder a path is in, or null when that is the list of drives. */
export function folderAbove(path: string): string | null {
  const bare = path.replace(/[\\/]+$/, '');
  const at = Math.max(bare.lastIndexOf('/'), bare.lastIndexOf('\\'));
  // "C:", or a share: "\\nas\videos".
  if (at < 0 || /^\\\\[^\\]+$/.test(bare.slice(0, at))) return null;
  return bare.slice(0, at) + (/^([a-z]:)?$/i.test(bare.slice(0, at)) ? bare.charAt(at) : '');
}
