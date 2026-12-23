import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAFE_CWD, safeSpawnEnv } from './spawn-env.js';

const system = (...p: string[]) =>
  path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...p);
const SCRIPT = fileURLToPath(new URL('./run-hidden.ps1', import.meta.url));

/**
 * What run-hidden.ps1 does, for Linux: sh -c … sh <program> <mark>. It ends the program, and all it
 * started, as soon as its own input closes. The browser moves to a session of its own, so it can't
 * be found by process group. What everything has in common is the mark: in its environment, or (the
 * browser wipes that) in its command line, as part of its temporary folder. Nobody else has it, so
 * another JavVault's FlareSolverr is left alone. Asked nicely first: the virtual screen then
 * removes its files from /tmp.
 * (Not a file: with Windows line endings sh couldn't read it.) After the start it says nothing more
 * itself: when JavVault is gone, writing to it would end this script before it is done.
 */
const LINUX_SCRIPT = `
exec 3<&0
mark=$2
cd "$(dirname "$1")" || exit 1
JAVVAULT_RUN="$mark" "$1" </dev/null >&2 3<&- &
program=$!
exec 2>/dev/null
{ cat <&3 >/dev/null; kill -TERM "$program"; sleep 3; kill -KILL "$program"; } &
wait "$program"
for signal in TERM KILL KILL; do
  for p in /proc/[0-9]*; do
    if [ "\${p#/proc/}" != "$$" ] && grep -qsF -e "$mark" "$p/environ" "$p/cmdline"; then
      kill -$signal "\${p#/proc/}"
    fi
  done
  if [ $signal = TERM ]; then sleep 1; fi
done
kill -KILL 0
`;

/**
 * Starts a program out of sight. It ends together with this process, also when that is killed: see
 * run-hidden.ps1. `onExit` is called with what it said last, when everything
 * of it is gone. With `JAVVAULT_RUN` in `env` its processes are also known by that word in their
 * command line. Returns a function that ends it.
 */
export function runHidden(
  program: string,
  env: Record<string, string>,
  onExit: (why: string) => void,
): () => void {
  const windows = process.platform === 'win32';
  const child = spawn(
    windows ? system('WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh',
    windows
      ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, program]
      : ['-c', LINUX_SCRIPT, 'sh', program, env.JAVVAULT_RUN ?? randomUUID()],
    {
      // Both: Ctrl+C in JavVault's window isn't meant for it.
      windowsHide: true,
      detached: !windows,
      stdio: ['pipe', 'ignore', 'pipe'],
      cwd: SAFE_CWD,
      env: { ...safeSpawnEnv(), ...env },
    },
  ) as ChildProcess & {
    stdin: import('node:stream').Writable;
    stderr: import('node:stream').Readable;
  };
  let said = '';
  child.stderr.on('data', (d: Buffer) => {
    said = (said + d.toString()).slice(-2000);
  });
  child.stdin.on('error', () => undefined);
  child.once('error', (err) => onExit(err.message));
  child.once('exit', () => onExit(said.trim()));
  // The command-line tools end when they are done; this must not keep them waiting.
  child.unref();
  for (const s of [child.stdin, child.stderr]) (s as unknown as { unref(): void }).unref();
  return () => child.stdin.destroy();
}

/** The way Windows programs take their command line apart. */
const quoted = (word: string): string =>
  /^[^\s"]+$/.test(word)
    ? word
    : `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

/**
 * Starts a program that has something to say and then ends. On Windows it, and all it started, end
 * together with this process, however that ends; and what it started ends with it. `stop` ends it.
 */
export function spawnTied(
  program: string,
  args: string[],
  o: { cwd: string; env: NodeJS.ProcessEnv },
): { proc: ChildProcess; stop: () => void } {
  if (process.platform !== 'win32') {
    const proc = spawn(program, args, { ...o, stdio: ['ignore', 'pipe', 'pipe'] });
    return { proc, stop: () => void proc.kill() };
  }
  const proc = spawn(
    system('WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      ...['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'],
      ...['-File', SCRIPT, program, '-Piped'],
    ],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: o.cwd,
      env: { ...o.env, JAVVAULT_LINE: [program, ...args].map(quoted).join(' ') },
    },
  );
  proc.stdin?.on('error', () => undefined);
  const stop = () => {
    proc.stdin?.destroy();
    // Its job closes with it, so this ends everything as well.
    setTimeout(() => proc.kill(), 5000).unref();
  };
  return { proc, stop };
}

/** Windows' own tar reads zip files too. */
export const unpack = (archive: string, into: string): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(
      process.platform === 'win32' ? system('tar.exe') : 'tar',
      ['-xf', archive, '-C', into],
      { windowsHide: true, cwd: SAFE_CWD, timeout: 10 * 60_000 },
      (err) => (err ? reject(err) : resolve()),
    );
  });

const answers = (program: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(program, args, { cwd: SAFE_CWD, maxBuffer: 1 << 26 }, (err, out) =>
      resolve(err ? null : out),
    );
  });

export interface MissingPackages {
  /** As Debian and Ubuntu call them. */
  packages: string[];
  /** Can they be installed with apt? */
  apt: boolean;
}

/** What the Linux version of FlareSolverr needs but doesn't bring along. */
export async function missingPackages(): Promise<MissingPackages> {
  if (process.platform !== 'linux') return { packages: [], apt: false };
  const missing: string[] = [];
  // Its browser needs a screen to get through: this one is virtual.
  if ((await answers('/bin/sh', ['-c', 'command -v Xvfb'])) === null) missing.push('xvfb');
  // Not on the PATH of a normal user everywhere. Without an answer, starting it will tell.
  const libs = await answers('/bin/sh', ['-c', 'PATH="$PATH:/usr/sbin:/sbin" ldconfig -p']);
  if (libs !== null) {
    if (!libs.includes('libwayland-server.so.0')) missing.push('libwayland-server0');
    if (!libs.includes('libnss3.so')) missing.push('libnss3');
  }
  const apt = (await answers('/bin/sh', ['-c', 'command -v apt'])) !== null;
  return { packages: missing, apt };
}
