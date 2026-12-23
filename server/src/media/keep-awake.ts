/**
 * Keeps the PC from falling asleep while a video is being sent to a phone or headset: Windows
 * only counts the keyboard and mouse of the PC itself. The screen may still turn off.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import { SAFE_CWD, safeSpawnEnv } from './spawn-env.js';

/** Asks Windows to stay awake until its input closes, so it also ends when JavVault is killed. */
const SCRIPT = `
$k = Add-Type -PassThru -Namespace JavVault -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void]$k::SetThreadExecutionState([uint32]2147483649)
[void][Console]::In.ReadLine()
`;

type Helper = Pick<ChildProcess, 'kill'>;

function askWindows(): Helper | null {
  if (process.platform !== 'win32') return null;
  const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const child = spawn(
    path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', SCRIPT],
    {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      cwd: SAFE_CWD,
      env: safeSpawnEnv(),
    },
  );
  child.on('error', () => undefined);
  child.stdin.on('error', () => undefined);
  child.unref();
  (child.stdin as unknown as { unref(): void }).unref();
  return child;
}

export class KeepAwake {
  private users = 0;
  private helper: Helper | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly start: () => Helper | null = askWindows,
    /** Players ask for a video in pieces, with pauses in between. */
    private readonly lingerMs = 3 * 60_000,
  ) {}

  /** Stays awake until the returned function is called, and a little longer. */
  hold(): () => void {
    this.users++;
    clearTimeout(this.timer);
    this.helper ??= this.start();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.users--;
      if (this.users > 0) return;
      this.timer = setTimeout(() => this.stop(), this.lingerMs);
      this.timer.unref();
    };
  }

  stop(): void {
    clearTimeout(this.timer);
    this.helper?.kill();
    this.helper = null;
  }
}
