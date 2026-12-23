/**
 * The ONLY code of JavVault that may change anything in a library folder, and all it can do is save
 * the .srt of a video that is already there, named after it ("GAG-001.mp4" → "GAG-001.srt").
 *
 * The user allowed exactly this, per folder (2026-12-22), on any drive or NAS and also over an .srt
 * that is there already (2026-12-23). It never renames or deletes. A new file is opened with 'wx',
 * which fails when anything has that name; an existing one is only written over by a caller that
 * shows it has read it: `replaces` has to be exactly what is in it.
 */
import { type FileHandle, lstat, open, statfs } from 'node:fs/promises';
import path from 'node:path';
import { WaitError } from '../subtitles/wait-error.js';
import { type AppConfig, folderOf, takesSubtitles } from './config.js';
import { comparable, realpathDeep } from './paths.js';

export class SubtitleWriteError extends Error {
  /** The file that was to be replaced isn't what it was any more. */
  damaged = false;

  constructor(message: string) {
    super(message);
    this.name = 'SubtitleWriteError';
  }
}

const MAX_BYTES = 5_000_000;
const ROOM = 50 * 1024 * 1024;

type Library = Pick<AppConfig, 'folders' | 'videoExtensions'>;

/** Where the subtitles of a video go. */
export const subtitlePath = (video: string): string =>
  path.join(path.dirname(video), `${path.parse(video).name}.srt`);

/** Only "there is no such file" means that; a drive that doesn't answer must not look free. */
function missing(err: NodeJS.ErrnoException): null {
  if (err.code === 'ENOENT') return null;
  throw err;
}

/** Checks everything that can be known before the work starts. Returns where the file goes. */
export async function checkSubtitleTarget(cfg: Library, video: string): Promise<string> {
  const abs = path.resolve(video);
  const folder = folderOf(cfg.folders, abs);
  if (!folder) throw new SubtitleWriteError(`Not in a library folder: ${video}`);
  const root = realpathDeep(folder.path);
  if (!takesSubtitles(folder)) {
    throw new SubtitleWriteError(`Adding subtitles is not allowed in ${folder.path}`);
  }
  if (!cfg.videoExtensions.includes(path.extname(abs).toLowerCase())) {
    throw new SubtitleWriteError(`Not a video: ${video}`);
  }
  if (!(await lstat(abs).catch(missing))?.isFile()) {
    throw new SubtitleWriteError(`The video isn’t there: ${video}`);
  }
  // Not through a link to somewhere else, not even to another place in the library.
  const dir = path.dirname(abs);
  const expected = path.join(root, path.relative(folder.path, dir));
  if (comparable(realpathDeep(dir)) !== comparable(expected)) {
    throw new SubtitleWriteError(`The folder of this video is a link: ${dir}`);
  }
  const target = subtitlePath(abs);
  const there = await lstat(target).catch(missing);
  if (there && !there.isFile()) {
    throw new SubtitleWriteError(`${path.basename(target)} is there, but isn’t a file`);
  }
  // A full drive would leave half a file, and nothing here may delete it.
  const room = await statfs(dir);
  if (room.bavail * room.bsize < ROOM) {
    throw new WaitError(`The drive ${path.parse(target).root} is full.`);
  }
  return target;
}

/** Saves the subtitles of a video. Without `replaces`, there may be no file with that name. */
export async function saveSubtitles(
  cfg: Library,
  video: string,
  text: string,
  replaces?: Buffer,
): Promise<string> {
  const target = await checkSubtitleTarget(cfg, video);
  const data = Buffer.from(text, 'utf8');
  if (!data.length || data.length > MAX_BYTES) {
    throw new SubtitleWriteError(`Refusing to write ${data.length} bytes of subtitles`);
  }
  if (replaces) {
    await replace(target, data, replaces).catch((err) => refused(err, target));
    return target;
  }
  let file: FileHandle;
  try {
    file = await open(target, 'wx');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new SubtitleWriteError(`There is already a file ${path.basename(target)}`);
    }
    return refused(err, target);
  }
  try {
    await fill(file, data);
  } catch (err) {
    // Is it empty again, or did the drive go away and leave a part of it?
    const size = await file.stat().then(
      (s) => s.size,
      () => -1,
    );
    if (size === 0) throw err;
    throw damaged(err, `${path.basename(target)} couldn’t be saved completely`);
  } finally {
    await file.close().catch(() => undefined);
  }
  return target;
}

function damaged(err: unknown, what: string): SubtitleWriteError {
  const { code, message } = err as NodeJS.ErrnoException;
  const text = `${what}, and is damaged now (${message}).`;
  return Object.assign(new SubtitleWriteError(text), { damaged: true, ...(code && { code }) });
}

/** A NAS can let you read a folder and not write in it. Keeps the code: it isn't about one video. */
function refused(err: unknown, target: string): never {
  const { code } = err as NodeJS.ErrnoException;
  if (err instanceof SubtitleWriteError) throw err;
  if (code !== 'EACCES' && code !== 'EPERM') throw err;
  const text = `Windows or the NAS doesn’t let JavVault save files in ${path.dirname(target)}`;
  throw Object.assign(new SubtitleWriteError(text), { code });
}

/** All of it or nothing: half a file would pass for English subtitles; an empty one is made again. */
async function fill(file: FileHandle, data: Buffer): Promise<void> {
  try {
    const { bytesWritten } = await file.write(data, 0, data.length, 0);
    if (bytesWritten !== data.length) throw new Error('Couldn’t write all of the subtitles.');
    await file.truncate(data.length);
    await file.sync();
  } catch (err) {
    await file.truncate(0).catch(() => undefined);
    throw err;
  }
}

/** Puts back what was in the file. False when that doesn't work either: the drive is gone, say. */
async function putBack(file: FileHandle, old: Buffer): Promise<boolean> {
  try {
    await fill(file, old);
    return true;
  } catch {
    return false;
  }
}

async function replace(target: string, data: Buffer, old: Buffer): Promise<void> {
  const file = await open(target, 'r+'); // fails when there is no such file
  try {
    const size = (await file.stat()).size;
    if (size !== old.length || !old.equals(await file.readFile())) {
      throw new SubtitleWriteError(`${path.basename(target)} was changed in the meantime`);
    }
    try {
      await fill(file, data);
    } catch (err) {
      if (await putBack(file, old)) throw err;
      throw damaged(err, `${path.basename(target)} couldn’t be replaced`);
    }
  } finally {
    // On a drive that is gone, closing fails too: that must not hide what happened.
    await file.close().catch(() => undefined);
  }
}
