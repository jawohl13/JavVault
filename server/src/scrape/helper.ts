/**
 * Runs FlareSolverr for the user, who needs nothing for it: the official version for
 * Windows or Linux is downloaded once and then started, out of sight, together with JavVault. It also
 * ends with it.
 */
import { randomBytes } from 'node:crypto';
import { InstallError, type Program, type ProgramStore } from '../fs/program-store.js';

export type HelperState =
  /** Not asked for yet. */
  | 'idle'
  | 'download'
  | 'unpack'
  | 'starting'
  /** Another JavVault on this PC is installing or starting it. */
  | 'waiting'
  | 'on'
  | 'failed'
  /** Another address was set: that one is the user's own to run. */
  | 'external';

export interface HelperStatus {
  state: HelperState;
  message: string;
  /** Of the download, 0 to 100. */
  percent: number | null;
}

const RELEASE = 'https://github.com/FlareSolverr/FlareSolverr/releases/download';
/** For a newer version: change all of these together. The checksums are on its release page. */
const PROGRAMS: Partial<Record<string, Program>> = {
  win32: {
    name: 'flaresolverr-3.5.2',
    url: `${RELEASE}/v3.5.2/flaresolverr_windows_x64.zip`,
    sha256: '309abd7c821546325ae6c509b40d969c5e39034be2314d21b3f5e0517feda7a7',
    bytes: 378_135_875,
    diskBytes: 900_000_000,
    exe: 'flaresolverr/flaresolverr.exe',
  },
  linux: {
    name: 'flaresolverr-3.5.2',
    url: `${RELEASE}/v3.5.2/flaresolverr_linux_x64.tar.gz`,
    sha256: '84f6df48849b2e1742692841805c4f284118fe4e2798b49d3a78159e89a46a91',
    bytes: 262_840_948,
    diskBytes: 800_000_000,
    exe: 'flaresolverr/flaresolverr',
  },
};
/** Null where there is no official version, like Linux on ARM. */
export const programFor = (platform: string, arch: string): Program | null =>
  // Windows on ARM runs programs for x64 too.
  (platform === 'win32' || arch === 'x64' ? PROGRAMS[platform] : null) ?? null;

const MESSAGES: Record<Exclude<HelperState, 'failed' | 'download'>, string> = {
  idle: 'Not started yet.',
  unpack: 'Unpacking the download…',
  starting: 'Starting…',
  waiting: 'Another JavVault is starting what is needed to get details…',
  on: 'Ready.',
  external: 'JavVault uses the address you set. You start and stop that one yourself.',
};

interface Missing {
  packages: string[];
  apt: boolean;
}

const OTHER_NAMES: Partial<Record<string, string>> = {
  xvfb: 'Xvfb',
  'libwayland-server0': 'libwayland-server.so.0',
  libnss3: 'NSS (libnss3.so)',
};
const installFirst = ({ packages, apt }: Missing): string =>
  apt
    ? `Something has to be installed first. Run this in a terminal, then try again: sudo apt install ${packages.join(' ')}`
    : `Something has to be installed first, with the package manager of your Linux. Then try again. Missing: ${packages.map((p) => OTHER_NAMES[p] ?? p).join(', ')}`;

/** Why it stopped right after it was started. `said` is also in the window JavVault runs in. */
function whyEnded(said: string, windows: boolean): string {
  if (/Xvfb display did not open/.test(said)) {
    return 'FlareSolverr can’t open its virtual screen. In WSL, run this in a terminal, then try again: sudo umount /tmp/.X11-unix';
  }
  return [
    'FlareSolverr stopped right after it was started.',
    windows ? 'A virus scanner may be blocking it.' : '',
    said ? 'The window JavVault runs in says more.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export interface HelperOptions {
  url: () => string;
  ping: () => Promise<boolean>;
  /** Asked for on every start: which folders are protected can change. */
  store: () => Pick<ProgramStore, 'find' | 'install' | 'emptyTemp' | 'lock'>;
  /** Returns a function that ends it; `onExit` is called when all of it is gone. */
  run: (program: string, env: Record<string, string>, onExit: (why: string) => void) => () => void;
  /** System packages that have to be installed first (Linux). */
  missing?: () => Promise<Missing>;
  onChange?: (s: HelperStatus) => void;
  /** Replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  program?: Program | null;
}

const PORT = '8191';
const BROWSER_SOCKET = 'org.chromium.Chromium.XXXXXX/SingletonSocket';

/** Only the usual address on this PC is looked after. */
const isOurs = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.port === PORT && /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
  } catch {
    return false;
  }
};

export class FlareHelper {
  private now: HelperStatus = { state: 'idle', message: MESSAGES.idle, percent: null };
  private busy: Promise<boolean> | null = null;
  /** The last one that was started, with everything that belongs to it. */
  private gone: Promise<void> = Promise.resolve();
  private stop = () => {};
  private installed = false;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: HelperOptions) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  status(): HelperStatus {
    return isOurs(this.opts.url())
      ? this.now
      : { state: 'external', message: MESSAGES.external, percent: null };
  }

  get isStarting(): boolean {
    return this.busy !== null;
  }

  /** Makes sure FlareSolverr answers. False when it doesn't, and `status` then says why. */
  ensure(): Promise<boolean> {
    if (!isOurs(this.opts.url())) return this.opts.ping();
    this.busy ??= this.start()
      .catch((err: unknown) => {
        if (!(err instanceof InstallError)) console.error(err);
        return this.failed(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        this.busy = null;
      });
    return this.busy;
  }

  private set(state: keyof typeof MESSAGES): void {
    this.change({ state, message: MESSAGES[state], percent: null });
  }

  private change(s: HelperStatus): void {
    const changed = s.state !== this.now.state;
    this.now = s;
    if (changed) this.opts.onChange?.(s);
  }

  private failed(message: string): false {
    this.change({ state: 'failed', message, percent: null });
    return false;
  }

  private async start(): Promise<boolean> {
    // Also when the user, or another window of JavVault, runs it already.
    if (await this.opts.ping()) {
      this.set('on');
      return true;
    }
    const { program: given, missing } = this.opts;
    const wanted = given === undefined ? programFor(process.platform, process.arch) : given;
    if (!wanted) {
      return this.failed(
        'There is no FlareSolverr for this kind of computer that JavVault can install. Run it with Docker, then try again: ' +
          'docker run -d --name flaresolverr --restart unless-stopped -p 127.0.0.1:8191:8191 ghcr.io/flaresolverr/flaresolverr:latest',
      );
    }
    const lacking = await missing?.();
    if (lacking?.packages.length) return this.failed(installFirst(lacking));
    const store = this.opts.store();
    let unlock = store.lock();
    while (!unlock) {
      this.set('waiting');
      await this.sleep(1000);
      if (await this.opts.ping()) break;
      unlock = store.lock();
    }
    try {
      // Also when the other one was done just before this one had the lock.
      if (await this.opts.ping()) {
        this.set('on');
        return true;
      }
      return await this.run(store, wanted);
    } finally {
      unlock?.();
    }
  }

  private async install(store: ReturnType<HelperOptions['store']>, p: Program): Promise<string> {
    const found = store.find(p);
    if (found) return found;
    if (this.installed) {
      // Not again and again: it is a big download.
      throw new InstallError(
        'FlareSolverr was removed again after it was installed. A virus scanner may do that: allow it there, then restart JavVault.',
      );
    }
    const program = await store.install(p, (step, done) => {
      if (step === 'unpack') return this.set('unpack');
      const mb = Math.round(p.bytes / 1e7) * 10;
      this.change({
        state: 'download',
        message: `Downloading what is needed to get details (${mb} MB). This happens only once.`,
        percent: Math.floor((done / p.bytes) * 100),
      });
    });
    this.installed = true;
    return program;
  }

  private async run(store: ReturnType<HelperOptions['store']>, wanted: Program): Promise<boolean> {
    const program = await this.install(store, wanted);
    this.set('starting');
    // An earlier one that doesn't answer any more has to make room, with its browser.
    this.stop();
    await Promise.race([this.gone, this.sleep(10_000)]);
    const windows = wanted.exe.endsWith('.exe');
    const run = randomBytes(5).toString('hex'); // short, because of the next check
    const temp = await store.emptyTemp(run);
    // Its browser makes a socket in there, and Linux allows no more than 107 characters for that.
    if (!windows && Buffer.byteLength(`${temp}/${BROWSER_SOCKET}`) > 107) {
      return this.failed(
        `The path ${temp} is too long for FlareSolverr’s browser. Start JavVault with XDG_DATA_HOME set to a folder with a shorter path.`,
      );
    }
    let isGone = () => {};
    const gone = new Promise<void>((resolve) => {
      isGone = resolve;
    });
    this.gone = gone;
    let ended: string | null = null;
    this.stop = this.opts.run(
      program,
      {
        HOST: '127.0.0.1', // this PC only
        PORT,
        // Its browser needs a screen to get through, one nobody sees. On Windows run-hidden gives it
        // one and it must just use that; on Linux "headless" makes it start a virtual one (Xvfb).
        ...(windows
          ? { HEADLESS: 'false' }
          : { HEADLESS: 'true', DISPLAY: '', WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11' }),
        LOG_LEVEL: 'warning',
        JAVVAULT_RUN: run,
        TEMP: temp,
        TMP: temp,
        TMPDIR: temp,
      },
      (why) => {
        ended = why;
        isGone();
        // The next request starts it again.
        if (this.gone === gone && this.now.state === 'on') this.set('idle');
      },
    );
    for (let i = 0; i < 90 && ended === null; i++) {
      if (await this.opts.ping()) {
        this.set('on');
        return true;
      }
      await this.sleep(1000);
    }
    if (ended) console.error(`FlareSolverr: ${ended}`);
    if (ended !== null) return this.failed(whyEnded(ended, windows));
    this.stop();
    return this.failed('FlareSolverr was started, but it doesn’t answer.');
  }
}
