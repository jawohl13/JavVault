/**
 * Opens files in the user's own desktop programs. Paths always come from the database and are
 * re-checked against the library roots by the caller; nothing is ever run through a shell.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PlayerConfig } from '../fs/config.js';
import { SAFE_CWD, safeSpawnEnv } from './spawn-env.js';

export interface LaunchCommand {
  bin: string;
  args: string[];
  /** explorer.exe needs its /select argument quoted exactly as written. */
  verbatim?: boolean;
  /** False when a start time was asked for but the player can't take one. */
  startApplied: boolean;
}

/** Explorer splits what it is given at commas, unless it is quoted. */
const forExplorer = (file: string): Pick<LaunchCommand, 'bin' | 'args' | 'verbatim'> => ({
  bin: 'explorer.exe',
  // "E:\\" as it is: a quote after a backslash wouldn't end anything.
  args: [file.endsWith('\\') ? file : `"${file.replaceAll('"', '')}"`],
  verbatim: true,
});

export function playCommand(player: PlayerConfig, file: string, startS?: number): LaunchCommand {
  if (!player.path) {
    return { ...forExplorer(file), startApplied: false };
  }
  const withStart = startS !== undefined && startS > 0;
  const template = withStart ? player.startArgs : player.args;
  const s = Math.max(0, startS ?? 0);
  const args = template.map((a) =>
    a
      .replaceAll('{ms}', String(Math.round(s * 1000)))
      .replaceAll('{s}', String(Math.floor(s)))
      .replaceAll('{file}', () => file),
  );
  return {
    bin: player.path,
    args,
    startApplied: withStart && template.some((a) => /\{(ms|s)\}/.test(a)),
  };
}

export function revealCommand(file: string): LaunchCommand {
  return {
    bin: 'explorer.exe',
    args: [`/select,"${file.replaceAll('"', '')}"`],
    verbatim: true,
    startApplied: false,
  };
}

export const openFolderCommand = (dir: string): LaunchCommand => ({
  ...forExplorer(dir),
  startApplied: false,
});

/** Starts the program detached. Resolves once it has started; rejects if it can't be found. */
export function launch(cmd: LaunchCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd.bin, cmd.args, {
      detached: true,
      stdio: 'ignore',
      // Players may save things like screenshots where they start, so those get a writable folder.
      cwd: path.isAbsolute(cmd.bin) ? tmpdir() : SAFE_CWD,
      env: safeSpawnEnv(),
      ...(cmd.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    proc.once('error', reject);
    proc.once('spawn', () => {
      proc.unref();
      resolve();
    });
  });
}
