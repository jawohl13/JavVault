/**
 * Changes jav-vr.config.json: the list of library folders and where the app's data is. This is the
 * ONE file outside the data folder the app may write, because both facts must be known before the
 * data folder can be opened. Nothing else can be written through here.
 */
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { UnsafeWriteError } from './app-storage.js';
import {
  type AppConfig,
  type LibraryFolder,
  type RawConfig,
  readFolders,
  SUBTITLE_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from './config.js';
import { comparable, isLink, realpathDeep, within } from './paths.js';
import { InvalidSettingError } from './settings.js';

const NAME = 'jav-vr.config.json';

/** Puts back the version from before the last change. */
export function restoreConfigFile(file: string, cfg: Pick<AppConfig, 'folders'>): void {
  guard(file, cfg.folders);
  replace(file, readFileSync(`${file}.bak`, 'utf8'));
}

/** On the disk itself before it takes the old one's place, so a power cut can't leave half of it. */
function replace(file: string, text: string): void {
  const fd = openSync(`${file}.tmp`, 'w');
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(`${file}.tmp`, file);
}

function guard(file: string, folders: readonly LibraryFolder[]): void {
  if (path.basename(file) !== NAME) {
    throw new UnsafeWriteError(`Refusing to write ${file}: only ${NAME}`);
  }
  for (const p of [file, `${file}.bak`, `${file}.tmp`]) {
    if (isLink(p)) throw new UnsafeWriteError(`Refusing to write through a link: ${p}`);
  }
  const home = realpathDeep(path.dirname(file));
  for (const f of folders) {
    if (within(home, f.path)) {
      throw new UnsafeWriteError(`Refusing to write ${file}: it is inside a library folder`);
    }
  }
}

/**
 * Saves the folders chosen at the first start, in a new file or in one that lists no folders yet.
 * Returns a function that puts everything back.
 */
export function writeFirstConfig(
  file: string,
  folder: LibraryFolder,
  /** Null: leave it as it is (the environment decides). */
  dataDir: string | null,
  /** Other folders that must not be written in. */
  others: readonly LibraryFolder[] = [],
): () => void {
  guard(file, [...others, folder]);
  const base = path.dirname(file);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const raw: RawConfig =
    before === null
      ? {
          $comment:
            'Library folders are opened READ-ONLY. Change them, and the data folder, in the app: Settings.',
          libraryRoots: [],
          dataDir: './data',
          videoExtensions: VIDEO_EXTENSIONS,
          subtitleExtensions: SUBTITLE_EXTENSIONS,
        }
      : (JSON.parse(before) as RawConfig);
  if (readFolders(raw, base).length) {
    throw new InvalidSettingError(
      'The folders were already chosen. Close JavVault and open it again.',
    );
  }
  raw.libraryRoots = [folder];
  delete raw.otherShelves; // each folder has its own `skip`
  if (dataDir) {
    const usual = comparable(dataDir) === comparable(path.join(base, 'data'));
    raw.dataDir = usual ? './data' : dataDir;
  }
  if (before !== null) copyFileSync(file, `${file}.bak`);
  replace(file, `${JSON.stringify(raw, null, 2)}\n`);
  return () => (before === null ? rmSync(file, { force: true }) : replace(file, before));
}

export interface ConfigChange {
  folders?: LibraryFolder[];
  dataDir?: string;
}

/** Atomic (written beside it, then renamed), with the previous version kept as .bak. */
export function updateConfigFile(
  file: string,
  cfg: Pick<AppConfig, 'folders' | 'dataDir'>,
  change: ConfigChange,
): void {
  guard(file, [...cfg.folders, ...(change.folders ?? [])]);
  const raw = JSON.parse(readFileSync(file, 'utf8')) as RawConfig;
  // Someone may have edited the file since the app read it. Their folders must not get lost: they
  // are protected because they are in this list.
  const base = path.dirname(file);
  const inFile = {
    folders: readFolders(raw, base, process.env.JAVVR_LIBRARY_ROOTS?.split(';')),
    dataDir: path.resolve(base, process.env.JAVVR_DATA_DIR ?? raw.dataDir ?? './data'),
  };
  if (
    JSON.stringify(inFile.folders) !== JSON.stringify(cfg.folders) ||
    comparable(inFile.dataDir) !== comparable(cfg.dataDir)
  ) {
    throw new InvalidSettingError(
      'jav-vr.config.json was changed outside the app. Close JavVault and open it again first.',
    );
  }
  if (change.folders) {
    // Folders from the environment stay there: only the file's own and new ones are saved.
    const own = new Set(readFolders(raw, base).map((f) => comparable(f.path)));
    const before = new Set(cfg.folders.map((f) => comparable(f.path)));
    raw.libraryRoots = change.folders.filter(
      (f) => own.has(comparable(f.path)) || !before.has(comparable(f.path)),
    );
    delete raw.otherShelves; // each folder now has its own `skip`
  }
  if (change.dataDir) raw.dataDir = change.dataDir;
  copyFileSync(file, `${file}.bak`);
  replace(file, `${JSON.stringify(raw, null, 2)}\n`);
}
