import { existsSync, lstatSync, opendirSync, realpathSync, statSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import path from 'node:path';

const isWin = process.platform === 'win32';

/** Case-folds on Windows so comparisons match NTFS semantics. */
export function comparable(p: string): string {
  const r = path.resolve(p);
  return isWin ? r.toLowerCase() : r;
}

/** True when `child` is `parent` or lies beneath it (after resolving, case-insensitive on Windows). */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(comparable(parent), comparable(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export const isNetwork = (p: string): boolean => /^[\\/]{2}/.test(p);

/** A network path that leads to this PC itself (or can't be told apart from one that does). */
export function isOwnShare(p: string): boolean {
  if (!isNetwork(p)) return false;
  const host = p.slice(2).split(/[\\/]/)[0]?.toLowerCase().replace(/\.$/, '') ?? '';
  const me = hostname().toLowerCase();
  const own = Object.values(networkInterfaces()).flatMap((list) => list?.map((a) => a.address));
  return (
    ['', '?', '.', 'localhost', me].includes(host) ||
    host.startsWith(`${me}.`) ||
    /^127\.|\.ipv6-literal\.net$/.test(host) ||
    own.includes(host)
  );
}

/**
 * Volume root: `E:\` on Windows, `\\server\share\` for UNC. Elsewhere every path starts at `/`,
 * so there it is the device the path (or its closest existing parent) is on.
 */
export function volumeRoot(p: string): string {
  if (!isWin) return `dev:${statSync(nearestExisting(p)).dev}`;
  return comparable(path.parse(path.resolve(p)).root);
}

/**
 * Is the drive of this library folder not mounted? Off Windows there is no drive letter to tell:
 * what is left is no folder at all, or an empty one, on the disk of the system. That isn't the
 * library's drive, so writing elsewhere on that disk does it no harm.
 */
export function isAway(root: string): boolean {
  if (isWin) return false; // compared by drive letter, also when the drive isn't there
  try {
    const dir = opendirSync(root);
    try {
      return dir.readSync() === null;
    } finally {
      dir.closeSync();
    }
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Is `p` on the drive of this library folder? */
export const onVolumeOf = (p: string, root: string): boolean =>
  volumeRoot(p) === volumeRoot(root) && !isAway(root);

/**
 * Real path of `p` even if it does not exist yet: resolves the nearest existing
 * ancestor through symlinks/junctions (realpath.native) and re-appends the rest.
 * This defeats "data/link -> E:\..." junction tricks.
 */
export function realpathDeep(p: string): string {
  let current = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      // A link whose target doesn't exist would be followed by whatever writes there later
      // (better-sqlite3 does), so its destination is unknowable here: refuse it.
      if (isLink(current)) throw new DanglingLinkError(current);
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/** `p` itself, or its closest parent folder that exists. */
export function nearestExisting(p: string): string {
  let current = path.resolve(p);
  while (!existsSync(current) && path.dirname(current) !== current) current = path.dirname(current);
  return current;
}

export class DanglingLinkError extends Error {
  constructor(p: string) {
    super(`Refusing dangling symlink/junction: ${p}`);
    this.name = 'DanglingLinkError';
  }
}

/** True when `p` itself is a symlink or junction (does not follow it). */
export function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The very same folder on disk, whatever it is called (compared by file id, not by name). */
function sameFolder(a: string, b: string): boolean {
  try {
    const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev && x.birthtimeNs === y.birthtimeNs;
  } catch {
    return false;
  }
}

function hasAncestor(p: string, folder: string): boolean {
  for (let current = nearestExisting(p); ; current = path.dirname(current)) {
    if (sameFolder(current, folder)) return true;
    if (path.dirname(current) === current) return false;
  }
}

/**
 * One folder is the other, or lies inside it. Checked by name and by what the folders really are
 * on disk, so another spelling of the same place (a mounted folder, a drive alias) is caught too.
 */
export const overlaps = (a: string, b: string): boolean => within(a, b) || within(b, a);

/** `p` is `folder` or lies inside it, checked in the same two ways and through links. */
export const within = (p: string, folder: string): boolean => {
  const [real, home] = [realpathDeep(p), realpathDeep(folder)];
  return isInside(p, folder) || isInside(real, home) || hasAncestor(real, home);
};
