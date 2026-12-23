/** FlareSolverr that is downloaded, started and kept running for the user. */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnsafeWriteError } from '../src/fs/app-storage.js';
import { InstallError, type Program, ProgramStore } from '../src/fs/program-store.js';
import { runHidden } from '../src/media/run-hidden.js';
import { FlareSolverr } from '../src/scrape/flaresolverr.js';
import { FlareHelper, type HelperOptions, programFor } from '../src/scrape/helper.js';

const OURS = 'http://127.0.0.1:8191/v1';

function setup(over: Partial<HelperOptions> = {}) {
  const w = {
    up: false,
    installed: false,
    locked: false,
    stopped: 0,
    seen: [] as string[],
    exit: (_: string) => {},
  };
  const run = vi.fn(
    (_program: string, _env: Record<string, string>, onExit: (w: string) => void) => {
      w.up = true;
      w.exit = (why) => {
        w.up = false;
        onExit(why);
      };
      return () => {
        w.stopped++;
      };
    },
  );
  const install = vi.fn(async (_p: Program, on: (s: 'download' | 'unpack', n: number) => void) => {
    on('download', 189_067_937);
    on('unpack', 0);
    w.installed = true;
    return 'C:\\x\\flaresolverr.exe';
  });
  const helper = new FlareHelper({
    url: () => OURS,
    ping: async () => w.up,
    store: () => ({
      find: () => (w.installed ? 'C:\\x\\flaresolverr.exe' : null),
      install,
      emptyTemp: async (run: string) => `C:\\x\\temp\\${run}`,
      lock: () => (w.locked ? null : () => undefined),
    }),
    run,
    sleep: async () => undefined,
    program: programFor('win32', 'x64'),
    onChange: (s) => w.seen.push(s.state),
    ...over,
  });
  return { w, run, install, helper };
}

describe('FlareHelper', () => {
  it('downloads it once, starts it, and starts it again when it ended', async () => {
    const { w, run, install, helper } = setup();
    expect(await Promise.all([helper.ensure(), helper.ensure()])).toEqual([true, true]);
    expect(w.seen).toEqual(['download', 'unpack', 'starting', 'on']);
    expect(run).toHaveBeenCalledTimes(1);
    // Never reachable from the network.
    expect(run.mock.calls[0]?.[1]).toMatchObject({ HOST: '127.0.0.1', PORT: '8191' });
    w.exit('');
    expect(helper.status().state).toBe('idle');
    expect(await helper.ensure()).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('waits until the old one is gone before it starts another', async () => {
    const { w, run, helper } = setup({ sleep: () => new Promise(() => undefined) });
    await helper.ensure();
    w.up = false; // it died, and what it started is still being ended
    const again = helper.ensure();
    await new Promise((r) => setTimeout(r, 20));
    expect(run).toHaveBeenCalledTimes(1);
    w.exit('');
    expect(await again).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('uses one that already runs', async () => {
    const { w, run, install, helper } = setup();
    w.up = true;
    expect(await helper.ensure()).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it('leaves another address alone', async () => {
    const { run, helper } = setup({ url: () => 'http://192.168.1.5:8191/v1' });
    expect(await helper.ensure()).toBe(false);
    expect(helper.status().state).toBe('external');
    expect(run).not.toHaveBeenCalled();
  });

  it('has a version for Windows and for Linux on x64', () => {
    expect(programFor('win32', 'x64')?.url).toMatch(/windows_x64\.zip$/);
    expect(programFor('win32', 'arm64')?.url).toMatch(/windows_x64\.zip$/);
    expect(programFor('linux', 'x64')?.url).toMatch(/linux_x64\.tar\.gz$/);
    expect(programFor('linux', 'arm64')).toBeNull();
    expect(programFor('darwin', 'x64')).toBeNull();
  });

  it('never uses the screen of the user', async () => {
    const windows = setup();
    await windows.helper.ensure();
    expect(windows.run.mock.calls[0]?.[1]).toMatchObject({ HEADLESS: 'false' });
    // There "headless" is what makes FlareSolverr start a virtual screen.
    const linux = setup({ program: programFor('linux', 'x64') });
    await linux.helper.ensure();
    expect(linux.run.mock.calls[0]?.[1]).toMatchObject({ HEADLESS: 'true', DISPLAY: '' });
  });

  it('gives the command for what is missing before it downloads anything', async () => {
    const missing = vi.fn(async () => ({ packages: ['xvfb', 'libnss3'], apt: true }));
    const { helper, install } = setup({ missing });
    expect(await helper.ensure()).toBe(false);
    expect(helper.status().message).toMatch(/sudo apt install xvfb libnss3$/);
    expect(install).not.toHaveBeenCalled();
    missing.mockResolvedValue({ packages: ['xvfb', 'libnss3'], apt: false });
    expect(await helper.ensure()).toBe(false);
    expect(helper.status().message).not.toContain('apt');
    expect(helper.status().message).toMatch(/Missing: Xvfb, NSS/);
    missing.mockResolvedValue({ packages: [], apt: true });
    expect(await helper.ensure()).toBe(true);

    const arm = setup({ program: null });
    expect(await arm.helper.ensure()).toBe(false);
    expect(arm.helper.status().message).toMatch(/docker run .*127\.0\.0\.1:8191:8191/);
  });

  it('says what went wrong, and can be tried again', async () => {
    const { w, helper, install } = setup();
    install.mockRejectedValueOnce(new InstallError('Is this PC online?'));
    expect(await helper.ensure()).toBe(false);
    expect(helper.status()).toMatchObject({ state: 'failed', message: 'Is this PC online?' });
    expect(await helper.ensure()).toBe(true);
    expect(w.up).toBe(true);
    const blocked = setup({
      run: (_p, _e, onExit) => {
        onExit('Access denied');
        return () => undefined;
      },
    });
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    expect(await blocked.helper.ensure()).toBe(false);
    expect(blocked.helper.status().message).toMatch(/virus scanner.*says more/);
  });

  it.each([
    ['', /started\.$/],
    ['OSError: something', /started\. The window .* says more\.$/],
    ['Exception: Xvfb display did not open: [...]', /sudo umount \/tmp\/\.X11-unix$/],
  ])('only says on Linux what is so there (%s)', async (said, message) => {
    if (said) vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    const { helper } = setup({
      program: programFor('linux', 'x64'),
      run: (_p, _e, onExit) => {
        onExit(said);
        return () => undefined;
      },
    });
    expect(await helper.ensure()).toBe(false);
    expect(helper.status().message).toMatch(message);
    expect(helper.status().message).not.toMatch(/virus/);
  });

  it('keeps the temporary folder short enough for a socket on Linux', async () => {
    const at = (dir: string) => {
      const s = setup({ program: programFor('linux', 'x64') });
      const store = {
        find: () => '/x/flaresolverr',
        install: s.install,
        lock: () => () => undefined,
        emptyTemp: async (run: string) => `${dir}/.local/share/JavVault/temp/${run}`,
      };
      return setup({ program: programFor('linux', 'x64'), store: () => store });
    };
    expect(await at('/home/firstname.lastname').helper.ensure()).toBe(true);
    const long = at(`/home/${'x'.repeat(40)}`);
    expect(await long.helper.ensure()).toBe(false);
    expect(long.helper.status().message).toMatch(/XDG_DATA_HOME/);
    expect(long.run).not.toHaveBeenCalled();
  });

  it('waits while another JavVault installs or starts it', async () => {
    let turns = 0;
    const { w, run, install, helper } = setup({
      sleep: async () => {
        if (++turns === 3) w.up = true; // the other one is done
      },
    });
    w.locked = true;
    expect(await helper.ensure()).toBe(true);
    expect(w.seen).toEqual(['waiting', 'on']);
    expect(install).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('ends one that never answers, also before it starts another', async () => {
    const { w, helper } = setup({ ping: async () => false });
    expect(await helper.ensure()).toBe(false);
    expect(helper.status().message).toMatch(/doesn’t answer/);
    expect(w.stopped).toBe(1);
    await helper.ensure();
    expect(w.stopped).toBeGreaterThan(1);
  });

  it('doesn’t download it again and again when it keeps being removed', async () => {
    const { w, install, helper } = setup();
    await helper.ensure();
    w.installed = false;
    w.exit('');
    expect(await helper.ensure()).toBe(false);
    expect(helper.status().message).toMatch(/removed again/);
    expect(install).toHaveBeenCalledTimes(1);
  });
});

describe('FlareSolverr client with a helper', () => {
  it('starts it again when it is gone, once', async () => {
    let up = false;
    const ensure = vi.fn(async () => {
      up = true;
      return true;
    });
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      if (!up) throw new TypeError('fetch failed');
      const { cmd } = JSON.parse(init.body) as { cmd: string };
      return Response.json(
        cmd === 'request.get'
          ? { status: 'ok', solution: { status: 200, response: '{}' } }
          : { status: 'ok', session: 's' },
      );
    }) as unknown as typeof fetch;
    const fs = new FlareSolverr(OURS, 1000, fetchImpl, { ensure, isStarting: false });
    expect(await fs.get('https://r18.dev/')).toEqual({ status: 200, html: '{}' });
    expect(ensure).toHaveBeenCalledTimes(1);
    await fs.close();
  });
});

describe.skipIf(process.platform !== 'linux')('runHidden on Linux', () => {
  const alive = (name: string) => spawnSync('pgrep', ['-f', name]).status === 0;
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'javvr-run-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const script = (body: string) => {
    const file = path.join(dir, 'program');
    writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };

  it('ends the program, and what it started elsewhere, when JavVault is killed', async () => {
    // Like its virtual screen, and like its browser: in a session of its own, and with the mark
    // only in its command line.
    const n = `9${process.pid}`;
    const program = script(
      `setsid sleep ${n}1 &\nsetsid env -i sh -c "sleep ${n}3; : $JAVVAULT_RUN" &\nsleep ${n}2`,
    );
    const names = [`sleep ${n}1`, `sleep ${n}2`, `sh -c sleep ${n}3; :`];
    const url = new URL('../src/media/run-hidden.ts', import.meta.url).href;
    const code = `import(${JSON.stringify(url)}).then((m) => m.runHidden(${JSON.stringify(program)}, {}, () => {})); setInterval(() => {}, 1000)`;
    const app = spawn(process.execPath, ['--import', 'tsx', '-e', code], { stdio: 'inherit' });
    await vi.waitFor(() => expect(names.map(alive)).toEqual([true, true, true]), 15_000);
    app.kill('SIGKILL');
    await vi.waitFor(() => expect(names.map(alive)).toEqual([false, false, false]), 15_000);
  }, 40_000);

  it('ends it when asked, and leaves another one of the same program alone', async () => {
    const n = `8${process.pid}`;
    // The browser: no mark in its environment, only the temporary folder in its command line.
    const program = script(
      `[ -e own ] || cp "$(command -v sh)" own\nsetsid env -i "$PWD/own" -c "sleep $LONG; : $TMPDIR" &\nsleep $LONG`,
    );
    const start = (k: number) => {
      const JAVVAULT_RUN = randomUUID();
      const env = { JAVVAULT_RUN, TMPDIR: path.join(dir, JAVVAULT_RUN), LONG: `${n}${k}` };
      let stop = () => {};
      const gone = new Promise<string>((done) => {
        stop = runHidden(program, env, done);
      });
      return { stop, gone, run: JAVVAULT_RUN, name: `sleep ${n}${k}` };
    };
    const one = start(1);
    await vi.waitFor(() => expect(alive(`: ${dir}/${one.run}`)).toBe(true), 5000);
    const two = start(2);
    await vi.waitFor(() => expect(alive(`: ${dir}/${two.run}`)).toBe(true), 5000);
    one.stop();
    await one.gone;
    expect(alive(`: ${dir}/${one.run}`)).toBe(false);
    expect([alive(two.name), alive(`: ${dir}/${two.run}`)]).toEqual([true, true]);
    two.stop();
    await two.gone;
    expect(alive(`: ${dir}/${two.run}`)).toBe(false);
    spawnSync('pkill', ['-f', `sleep ${n}`]);
  }, 40_000);

  it('passes the environment on, and tells why it ended', async () => {
    const program = script('echo "$PORT in $PWD"; exit 3');
    const why = await new Promise<string>((r) => runHidden(program, { PORT: '8191' }, r));
    expect(why).toBe(`8191 in ${dir}`);
  });
});

describe('ProgramStore', () => {
  let tmp: string;
  const zip = Buffer.from('pretend this is a zip');
  const program: Program = {
    name: 'tool-1.0',
    url: 'https://example.com/tool.zip',
    sha256: createHash('sha256').update(zip).digest('hex'),
    bytes: zip.length,
    diskBytes: 1,
    exe: 'tool/tool.exe',
  };
  const unpack = async (from: string, into: string) => {
    expect(existsSync(from)).toBe(true);
    mkdirSync(path.join(into, 'tool'));
    writeFileSync(path.join(into, 'tool', 'tool.exe'), 'x');
  };
  const store = (body: Buffer | null = zip, library = path.join(tmp, 'library')) =>
    new ProgramStore(path.join(tmp, 'programs'), [library], unpack, (async () =>
      body
        ? new Response(new Uint8Array(body))
        : Promise.reject(new Error('offline'))) as typeof fetch);
  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'javvr-programs-'));
    mkdirSync(path.join(tmp, 'library'));
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('installs a program and leaves nothing else behind', async () => {
    const s = store();
    expect(s.find(program)).toBeNull();
    const seen: string[] = [];
    const exe = await s.install(program, (step) => seen.push(step));
    expect(s.find(program)).toBe(exe);
    expect(new Set(seen)).toEqual(new Set(['download', 'unpack']));
    expect(readdirSync(path.join(tmp, 'programs'))).toEqual(['tool-1.0']);
  });

  it('repairs one whose program was removed', async () => {
    const s = store();
    const exe = await s.install(program, () => undefined);
    writeFileSync(path.join(path.dirname(exe), 'left-over.dll'), 'x');
    rmSync(exe);
    expect(s.find(program)).toBeNull();
    expect(await s.install(program, () => undefined)).toBe(exe);
    expect(readdirSync(path.dirname(exe))).toEqual(['tool.exe']);
  });

  it('lets one JavVault at a time install or start something', async () => {
    const s = store();
    const lock = path.join(tmp, 'programs', 'programs.lock');
    writeFileSync(lock, String(process.ppid)); // another one that runs
    expect(s.lock()).toBeNull();
    rmSync(lock);
    const unlock = s.lock();
    expect(existsSync(lock)).toBe(true);
    unlock?.();
    expect(existsSync(lock)).toBe(false);
  });

  it('gives every run a temporary folder of its own, and removes the old ones', async () => {
    const s = store();
    const one = await s.emptyTemp('one');
    writeFileSync(path.join(one, 'x'), 'x');
    const two = await s.emptyTemp('two');
    expect([existsSync(one), readdirSync(two)]).toEqual([false, []]);
  });

  it('refuses a download that is something else, or none', async () => {
    const other = Buffer.from(zip.toString().replace('zip', 'zap'));
    for (const body of [other, Buffer.concat([zip, zip]), zip.subarray(1), null]) {
      await expect(store(body).install(program, () => undefined)).rejects.toBeInstanceOf(
        InstallError,
      );
      expect(store().find(program)).toBeNull();
      expect(readdirSync(path.join(tmp, 'programs'))).toEqual([]);
    }
  });

  // All of these tests: the library is on the same drive, which is fine for programs.
  it('never writes in a library folder', () => {
    expect(() => store(zip, tmp)).toThrow(UnsafeWriteError);
    expect(existsSync(path.join(tmp, 'programs'))).toBe(false);
  });
});
