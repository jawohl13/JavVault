/** Starting and ending WhisperJAV for real, with small Node scripts in its place. */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWhisperjav } from '../src/media/whisperjav.js';
import { WaitError } from '../src/subtitles/wait-error.js';

let tmp: string;
beforeEach(() => {
  // A space and an accent: names of folders have them.
  tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr whispér-'));
  mkdirSync(path.join(tmp, 'out'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

/** The "video" is a script, which Node (the "WhisperJAV") runs. */
const script = (code: string) => {
  const file = path.join(tmp, 'a video.cjs');
  writeFileSync(file, code);
  return file;
};
const run = (code: string, args: string[] = [], signal?: AbortSignal) =>
  runWhisperjav({
    command: { exe: process.execPath, args },
    video: script(code),
    outputDir: path.join(tmp, 'out'),
    tempDir: path.join(tmp, 'temp'),
    ...(signal ? { signal } : {}),
  });
const pidFile = () => path.join(tmp, 'pid');
const SAVE_PID = 'require("node:fs").writeFileSync(require("node:path").join(__dirname, "pid"),';
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pidOf = () =>
  vi.waitFor(
    () => {
      const pid = existsSync(pidFile()) ? Number(readFileSync(pidFile(), 'utf8')) : 0;
      if (!pid) throw new Error('it didn’t start');
      return pid;
    },
    { timeout: 15_000, interval: 50 },
  );
const gone = (pid: number) =>
  vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 15_000, interval: 50 });

describe('WhisperJAV as a program', () => {
  it('gets its options as they are, and hands over its exit code and everything it says', async () => {
    const odd = [
      '--a',
      'two words',
      'a"quote',
      'back\\slash\\',
      'b\\"c',
      'end \\',
      '%PATH%',
      '日本',
    ];
    const { code, log } = await run(
      `console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
       console.error('something else');
       process.exitCode = 3;`,
      odd,
    );
    expect(code).toBe(3);
    expect(log).toContain('something else');
    const said = JSON.parse(log.split('\n').find((l) => l.startsWith('{')) ?? '{}');
    expect(said.args.slice(0, odd.length)).toEqual(odd);
    expect(said.args.slice(-4)).toEqual([
      '--output-dir',
      path.join(tmp, 'out'),
      '--temp-dir',
      path.join(tmp, 'temp'),
    ]);
    expect(said.cwd).toBe(path.join(tmp, 'out'));
  });

  it('is stopped with everything it started', async () => {
    const ctrl = new AbortController();
    const going = run(
      `const { spawn } = require('node:child_process');
       const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
       ${SAVE_PID} String(child.pid));
       setInterval(() => {}, 1000);`,
      [],
      ctrl.signal,
    );
    const refused = expect(going).rejects.toThrow('Stopped');
    const pid = await pidOf();
    ctrl.abort();
    await refused;
    if (process.platform === 'win32') await gone(pid);
    else process.kill(pid);
  });

  it.runIf(process.platform === 'win32')('leaves nothing running when it is done', async () => {
    const started = Date.now();
    const { code } = await run(
      `const { spawn } = require('node:child_process');
       const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true });
       child.unref();
       ${SAVE_PID} String(child.pid));
       process.exit(0);`,
    );
    expect(code).toBe(0);
    // Not because it stopped waiting for the output after a while.
    expect(Date.now() - started).toBeLessThan(9000);
    await gone(await pidOf());
  });

  it.runIf(process.platform === 'win32')('ends when JavVault is killed', async () => {
    const video = script(`${SAVE_PID} String(process.pid)); setInterval(() => {}, 1000);`);
    const app = path.join(tmp, 'app.mts');
    const module = pathToFileURL(path.resolve(__dirname, '../src/media/whisperjav.ts')).href;
    const o = {
      command: { exe: process.execPath, args: [] },
      video,
      outputDir: path.join(tmp, 'out'),
      tempDir: path.join(tmp, 'temp'),
    };
    writeFileSync(
      app,
      `import { runWhisperjav } from ${JSON.stringify(module)};
       await runWhisperjav(${JSON.stringify(o)});`,
    );
    const javvault = spawn(process.execPath, ['--import', 'tsx', app], {
      cwd: path.resolve(__dirname, '..'),
      stdio: 'ignore',
    });
    const pid = await pidOf();
    javvault.kill('SIGKILL');
    await gone(pid);
  });

  it('says so when it isn’t there', async () => {
    const missing = runWhisperjav({
      command: { exe: path.join(tmp, 'nothing.exe'), args: [] },
      video: script(''),
      outputDir: tmp,
      tempDir: tmp,
    });
    await expect(missing).rejects.toBeInstanceOf(WaitError);
  });
});
