/**
 * Which program Windows opens a kind of video with. Asked for because Windows itself can't pass on
 * a start time, or open a playlist in the video player (.m3u8 can belong to another program).
 * Reads the registry with reg.exe; changes nothing.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { SAFE_CWD, safeSpawnEnv } from './spawn-env.js';

export interface DefaultPlayer {
  name: string;
  path: string;
  /** Options that start at a time; just the file when this program's are not known. */
  startArgs: string[];
}

const KNOWN: [exe: RegExp, name: string, startArgs: string[]][] = [
  [/^mpc-be(64)?\.exe$/i, 'MPC-BE', ['{file}', '/start', '{ms}']],
  [/^mpc-hc(64)?\.exe$/i, 'MPC-HC', ['{file}', '/start', '{ms}']],
  [/^vlc\.exe$/i, 'VLC', ['--start-time={s}', '{file}']],
  [/^mpv\.exe$/i, 'mpv', ['--start={s}', '{file}']],
];

/** `"C:\Program Files\MPC-BE\mpc-be64.exe" "%1"` → the program, or null when it isn't a plain one. */
export function parseOpenCommand(command: string): DefaultPlayer | null {
  const full = command
    .trim()
    .replace(/%([^%\s"\\]+)%/g, (all, name: string) => process.env[name] ?? all);
  const exe =
    /^"([a-z]:\\[^"]+\.exe)"/i.exec(full)?.[1] ?? /^([a-z]:\\.+?\.exe)(\s|$)/i.exec(full)?.[1];
  if (!exe) return null;
  const file = path.win32.basename(exe);
  const known = KNOWN.find(([re]) => re.test(file));
  return known
    ? { name: known[1], path: exe, startArgs: known[2] }
    : { name: file.replace(/\.exe$/i, ''), path: exe, startArgs: ['{file}'] };
}

type Query = (key: string, value: string | null) => Promise<string | null>;

/** One registry value, or null. `value` null = the key's default value. */
const query: Query = (key, value) =>
  new Promise((resolve) => {
    execFile(
      path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'),
      ['query', key, ...(value === null ? ['/ve'] : ['/v', value])],
      { cwd: SAFE_CWD, env: safeSpawnEnv(), windowsHide: true, timeout: 3000 },
      (err, stdout) =>
        resolve(err ? null : (/\sREG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(stdout)?.[1] ?? null)),
    );
  });

export async function defaultPlayer(
  file: string,
  ask: Query = query,
): Promise<DefaultPlayer | null> {
  const ext = path.extname(file).toLowerCase();
  if (!/^\.[a-z0-9]+$/.test(ext)) return null;
  const choice = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}`;
  const id =
    (await ask(`${choice}\\UserChoiceLatest\\ProgId`, 'ProgId')) ??
    (await ask(`${choice}\\UserChoice`, 'ProgId')) ??
    (await ask(`HKCR\\${ext}`, null));
  if (!id || !/^[\w.\- ]+$/.test(id)) return null;
  const command = await ask(`HKCR\\${id}\\shell\\open\\command`, null);
  return command ? parseOpenCommand(command) : null;
}
