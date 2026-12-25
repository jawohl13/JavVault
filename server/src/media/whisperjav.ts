/**
 * Runs WhisperJAV (Japanese speech → Japanese .srt) on a video. Its results and working files go to
 * the data folder, so that a library folder only ever gets the finished English .srt.
 */
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { InvalidSettingError, isFile } from '../fs/settings.js';
import type { WhisperCommand } from '../subtitles/command.js';
import { WaitError } from '../subtitles/wait-error.js';
import { spawnTied } from './run-hidden.js';
import { SAFE_CWD, safeSpawnEnv } from './spawn-env.js';

/** Where its installer puts it. */
const whisperjavDir = (): string =>
  path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'), 'WhisperJAV');

export const whisperjavExe = (command?: Pick<WhisperCommand, 'exe'>): string =>
  command?.exe ?? path.join(whisperjavDir(), 'Scripts', 'whisperjav.exe');

export interface WhisperRun {
  command: WhisperCommand;
  video: string;
  outputDir: string;
  tempDir: string;
  signal?: AbortSignal;
}

export const whisperjavArgs = (r: WhisperRun): string[] => [
  r.video,
  ...r.command.args,
  // Its last "subtitle" would be a line about WhisperJAV itself.
  '--no-signature',
  '--no-progress',
  '--output-dir',
  r.outputDir,
  '--temp-dir',
  r.tempDir,
];

/** Longer than any video takes, so one that hangs doesn't hold up the others for ever. */
const TIMEOUT_MS = 6 * 60 * 60_000;

/** Once it ended, or should have: how long what it started may keep its output open. */
const GRACE_MS = 10_000;

interface Start {
  exe: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  env?: Record<string, string>;
  onLine?: ((line: string) => void) | undefined;
}

/** Resolves with the exit code and what it said. Rejects when it can't start or was stopped. */
function start(o: Start): Promise<{ code: number; log: string }> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) {
      reject(new Error('Stopped'));
      return;
    }
    if (!isFile(o.exe)) {
      reject(new WaitError('WhisperJAV isn’t on this PC.'));
      return;
    }
    const home = path.dirname(path.dirname(o.exe));
    const bins = [home, path.join(home, 'Scripts'), path.join(home, 'Library', 'bin')];
    const env = safeSpawnEnv();
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    const { proc, stop: end } = spawnTied(o.exe, o.args, {
      cwd: o.cwd,
      env: {
        ...env,
        [pathKey]: [...bins, env[pathKey]].join(path.delimiter),
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        ...o.env,
      },
    });
    let log = '';
    let why: Error | null = null;
    let grace: NodeJS.Timeout | undefined;
    // 'close' waits for everything that has its output, also for what it left running.
    const giveUpSoon = () => {
      grace ??= setTimeout(() => {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        finish(proc.exitCode);
      }, GRACE_MS);
    };
    const stop = (err: Error) => {
      why ??= err;
      end();
      giveUpSoon();
    };
    const onAbort = () => stop(new Error('Stopped'));
    const timer = setTimeout(() => stop(new Error('WhisperJAV took too long.')), o.timeoutMs);
    const done = () => {
      clearTimeout(timer);
      clearTimeout(grace);
      o.signal?.removeEventListener('abort', onAbort);
    };
    const finish = (code: number | null) => {
      done();
      if (why) reject(why);
      else resolve({ code: code ?? -1, log });
    };
    const hear = (text: string) => {
      log = (log + text).slice(-500_000);
    };
    proc.stdout?.setEncoding('utf8').on('data', hear);
    proc.stderr?.setEncoding('utf8').on('data', hear);
    if (o.onLine && proc.stderr) createInterface(proc.stderr).on('line', o.onLine);
    proc.on('error', (err) => {
      done();
      reject(err);
    });
    proc.on('exit', giveUpSoon);
    proc.on('close', finish);
    o.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export const runWhisperjav = (run: WhisperRun): Promise<{ code: number; log: string }> =>
  start({
    exe: whisperjavExe(run.command),
    args: whisperjavArgs(run),
    cwd: run.outputDir,
    timeoutMs: TIMEOUT_MS,
    signal: run.signal,
  });

export interface TranslateRun {
  command: Pick<WhisperCommand, 'exe'>;
  args: string[];
  /** The API key. */
  env: Record<string, string>;
  cwd: string;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}

/** Its translator for cloud services, which is beside whisperjav.exe. */
export function runTranslate(run: TranslateRun): Promise<{ code: number; log: string }> {
  const exe = path.join(path.dirname(whisperjavExe(run.command)), 'whisperjav-translate.exe');
  if (!isFile(exe)) {
    return Promise.reject(
      new WaitError('WhisperJAV’s translator isn’t on this PC. Install the newest WhisperJAV.'),
    );
  }
  return start({ ...run, exe, timeoutMs: TIMEOUT_MS });
}

/** Does WhisperJAV know these options? With --help at the end it checks them and does nothing. */
export async function checkCommand(command: WhisperCommand): Promise<void> {
  const { code, log } = await start({
    exe: whisperjavExe(command),
    args: [...command.args, '--help'],
    cwd: SAFE_CWD,
    timeoutMs: 90_000,
  }).catch((err: unknown) => {
    const text = err instanceof WaitError ? 'JavVault can’t find it.' : String(err);
    throw new InvalidSettingError(`${whisperjavExe(command)}: ${text}`);
  });
  if (code !== 0) throw new InvalidSettingError(`WhisperJAV says: ${complaint(log)}`);
  const known = new Set(log.match(/--?[a-z][\w-]*/gi));
  for (const arg of command.args) {
    const name = /^--?[a-z][^=]*/i.exec(arg)?.[0];
    if (name && !known.has(name)) {
      throw new InvalidSettingError(`WhisperJAV doesn’t know the option ${name}.`);
    }
  }
}

/** "main.py: error: argument --mode: invalid choice: 'x'" without the start. */
const complaint = (log: string): string => {
  const last = log.trim().split('\n').at(-1)?.trim() ?? '';
  return last.replace(/^\S+: error: /, '') || 'something is wrong with this command.';
};
