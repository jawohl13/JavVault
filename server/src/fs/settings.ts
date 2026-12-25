/**
 * Settings changed in the app: data/settings.json, on top of jav-vr.config.json. The library
 * folders are not among them: they decide which drives are protected (see config-file.ts).
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  type CloudAccounts,
  isProvider,
  PROVIDERS,
  type ProviderId,
} from '../subtitles/providers.js';
import type { AppStorage } from './app-storage.js';
import type { AppConfig, FolderType, PlayerConfig } from './config.js';

export interface HeadsetSettings {
  /** Serve the headset (HereSphere / DeoVR) on the home network. */
  enabled: boolean;
  /** Let phones and tablets browse and watch in their browser. */
  phones?: boolean;
  /** What every device signs in with (the headset: as its password). */
  pin: string;
  /** Signs the links handed to the headset; replaced with the PIN, which voids old links. */
  secret: string;
  /** Folders the headset shows, in order (see headset-folders.ts). Absent: a list made by itself. */
  folders?: string[];
}

export interface SubtitleSettings {
  /** Offer to make English subtitles. */
  enabled: boolean;
  /** The user stopped the queue: it doesn't carry on by itself after a restart. */
  stopped: boolean;
  /** The WhisperJAV command (subtitles/command.ts). Absent: the one JavVault comes with. */
  command?: string;
  /** The translator in Ollama. Absent: PLaMo. */
  model?: string;
  /** The cloud service that translates. Absent: Ollama does. */
  provider?: ProviderId;
  /** The API keys. They stay when another translator is chosen, and never go to the browser. */
  cloud?: CloudAccounts;
}

export interface Settings {
  player?: PlayerConfig;
  flaresolverrUrl?: string;
  framesPerPart?: number;
  headset?: HeadsetSettings;
  subtitles?: SubtitleSettings;
  /** Library folder → what it is called on the user's computer, for playlists (server/stream.ts). */
  pcFolders?: Record<string, string>;
}

export const FRAME_COUNTS = [6, 12, 24];
const FILE = 'settings.json';

export const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

export class InvalidSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSettingError';
  }
}

export function checkUrl(v: unknown): string {
  let u: URL | null = null;
  try {
    u = new URL(String(v));
  } catch {
    // reported below
  }
  if (u?.protocol !== 'http:' && u?.protocol !== 'https:') {
    throw new InvalidSettingError('Enter a web address, like http://127.0.0.1:8191/v1');
  }
  return u.href;
}

function checkPlayer(v: unknown): PlayerConfig {
  const p = (v ?? {}) as { path?: unknown; startArgs?: unknown };
  const args = ['{file}'];
  if (p.path === null) return { path: null, args, startArgs: args };
  if (typeof p.path !== 'string' || !/^[a-z]:[\\/].+\.exe$/i.test(p.path)) {
    throw new InvalidSettingError('Enter the full path of the player, ending in .exe');
  }
  if (!isFile(p.path)) throw new InvalidSettingError(`There is no file at ${p.path}`);
  const start = Array.isArray(p.startArgs) ? p.startArgs.map(String).filter(Boolean) : args;
  if (!start.some((a) => a.includes('{file}'))) {
    throw new InvalidSettingError('The options must contain {file}, where the video goes');
  }
  return { path: path.normalize(p.path), args, startArgs: start };
}

const FOLDER_KEY = /^(recent|all|(genre|shelf|actress):.{1,300})$/;

function checkHeadset(v: unknown): HeadsetSettings {
  const h = (v ?? {}) as Record<string, unknown>;
  if (typeof h.enabled !== 'boolean') throw new InvalidSettingError('Headset: on or off?');
  if (typeof h.pin !== 'string' || !/^\d{6,8}$/.test(h.pin)) {
    throw new InvalidSettingError('The headset PIN must be 6 to 8 digits');
  }
  if (typeof h.secret !== 'string' || !/^[0-9a-f]{32,128}$/.test(h.secret)) {
    throw new InvalidSettingError('Headset: damaged key');
  }
  const base = {
    enabled: h.enabled,
    phones: h.phones === true,
    pin: h.pin,
    secret: h.secret,
  };
  if (h.folders === undefined) return base;
  if (
    !Array.isArray(h.folders) ||
    h.folders.length > 500 ||
    !h.folders.every((k) => typeof k === 'string' && FOLDER_KEY.test(k))
  ) {
    throw new InvalidSettingError('Headset: that list of folders can’t be used');
  }
  return { ...base, folders: [...new Set(h.folders as string[])] };
}

function checkSubtitles(v: unknown): SubtitleSettings {
  const s = (v ?? {}) as Record<string, unknown>;
  const out: SubtitleSettings = { enabled: s.enabled === true, stopped: s.stopped === true };
  if (s.command !== undefined) {
    if (typeof s.command !== 'string' || s.command.length > 20_000) {
      throw new InvalidSettingError('That command can’t be used');
    }
    out.command = s.command;
  }
  if (s.model !== undefined) {
    if (typeof s.model !== 'string' || !/^\w[\w.\-/:]{0,199}$/.test(s.model)) {
      throw new InvalidSettingError('Enter the name of the model as Ollama knows it');
    }
    out.model = s.model;
  }
  if (s.provider !== undefined) {
    if (!isProvider(s.provider))
      throw new InvalidSettingError('JavVault doesn’t know that service');
    out.provider = s.provider;
  }
  if (s.cloud !== undefined) out.cloud = checkCloudAccounts(s.cloud);
  return out;
}

function checkCloudAccounts(v: unknown): CloudAccounts {
  const out: CloudAccounts = {};
  for (const [id, account] of Object.entries(v && typeof v === 'object' ? v : {})) {
    if (!isProvider(id)) continue;
    const { key, model } = (account ?? {}) as Record<string, unknown>;
    if (typeof key !== 'string' || !/^[\x21-\x7e]{8,500}$/.test(key)) {
      throw new InvalidSettingError(`That can’t be an API key of ${PROVIDERS[id].name}`);
    }
    out[id] = { key };
    if (model === undefined) continue;
    if (typeof model !== 'string' || !/^\w[\w.\-/:@~+]{0,199}$/.test(model)) {
      throw new InvalidSettingError(
        `Enter the name of the model as ${PROVIDERS[id].name} knows it`,
      );
    }
    out[id] = { key, model };
  }
  return out;
}

const isWindowsPath = (p: string) => /^([a-z]:[\\/]|\\\\[^\\/]+[\\/]+[^\\/])/i.test(p);

/** Never opened from here: only written in playlists for the user's own player. */
function checkPcFolders(v: unknown): Record<string, string> {
  const entries = Object.entries(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const out: [string, string][] = [];
  for (const [folder, typed] of entries) {
    const text = String(typed ?? '')
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .trim();
    if (!text) continue;
    // A line break would add a line to the playlist.
    if (text.length > 1000 || /\p{Cc}/u.test(text) || !(isWindowsPath(text) || /^\//.test(text))) {
      throw new InvalidSettingError(
        'Type the full path on your computer, like E:\\Videos or /home/me/videos.',
      );
    }
    out.push([folder, text]);
  }
  return Object.fromEntries(out);
}

/** A file in a library folder, as the user's computer calls it. `rel` has forward slashes. */
export function pathOnPc(pcFolder: string, rel: string): string {
  const base = pcFolder.replace(/[\\/]+$/, '');
  return isWindowsPath(pcFolder) ? `${base}/${rel}`.replaceAll('/', '\\') : `${base}/${rel}`;
}

/** Validates what the app sends. Throws InvalidSettingError with a message for the user. */
export function checkSettings(input: unknown): Settings {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: Settings = {};
  if (o.player !== undefined) out.player = checkPlayer(o.player);
  if (o.flaresolverrUrl !== undefined) out.flaresolverrUrl = checkUrl(o.flaresolverrUrl);
  if (o.framesPerPart !== undefined) {
    if (!FRAME_COUNTS.includes(o.framesPerPart as number)) {
      throw new InvalidSettingError(`Pictures per part must be one of ${FRAME_COUNTS.join(', ')}`);
    }
    out.framesPerPart = o.framesPerPart as number;
  }
  if (o.headset !== undefined) out.headset = checkHeadset(o.headset);
  if (o.subtitles !== undefined) out.subtitles = checkSubtitles(o.subtitles);
  if (o.pcFolders !== undefined) out.pcFolders = checkPcFolders(o.pcFolders);
  return out;
}

/** The file as it is; {} when there is none or it is damaged. Throws when it can't be read. */
function readRaw(
  dataDir: string,
  onDamaged: (text: string) => void = () => undefined,
): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(path.join(dataDir, FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  try {
    const raw: unknown = JSON.parse(text);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
  } catch {
    // Not JSON.
  }
  onDamaged(text);
  return {};
}

/** Without a service or key that no longer holds, so the others aren't lost with it. */
function usableSubtitles(v: unknown): unknown {
  if (!v || typeof v !== 'object') return v;
  const { provider, cloud, ...s } = v as Record<string, unknown>;
  const accounts = Object.entries(cloud && typeof cloud === 'object' ? cloud : {}).filter((a) => {
    try {
      return checkCloudAccounts(Object.fromEntries([a]));
    } catch {
      return false;
    }
  });
  return {
    ...s,
    ...(isProvider(provider) ? { provider } : {}),
    ...(cloud === undefined ? {} : { cloud: Object.fromEntries(accounts) }),
  };
}

/** Saved settings. A damaged file, or a setting that no longer holds, falls back to the config. */
export function readSettings(dataDir: string): Settings {
  let raw: Record<string, unknown>;
  try {
    raw = readRaw(dataDir);
  } catch {
    return {};
  }
  let out: Settings = {};
  for (const key of [
    'player',
    'flaresolverrUrl',
    'framesPerPart',
    'headset',
    'subtitles',
    'pcFolders',
  ]) {
    if (raw[key] === undefined) continue;
    try {
      const value = key === 'subtitles' ? usableSubtitles(raw[key]) : raw[key];
      out = { ...out, ...checkSettings({ [key]: value }) };
    } catch (err) {
      console.warn(`Ignored in ${FILE}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return out;
}

let saving: Promise<unknown> = Promise.resolve();

/**
 * Saves the change and applies it to the running app. One save at a time, so none is lost. A
 * function is asked for the change when its turn comes, so it can build on the one before it.
 */
export function saveSettings(storage: AppStorage, cfg: AppConfig, input: unknown): Promise<void> {
  const ready = typeof input === 'function' ? null : checkSettings(input);
  const run = saving
    .catch(() => undefined)
    .then(async () => {
      const patch = ready ?? checkSettings((input as () => unknown)());
      // On top of the file itself, not of what holds right now: a player whose drive is away is
      // still the user's choice.
      let damaged = '';
      const raw = readRaw(storage.dataDir, (text) => {
        damaged = text;
      });
      // This writes over it: what someone could still get out of it is kept.
      if (damaged) await storage.writeFile(`${FILE}.bad`, damaged);
      const text = `${JSON.stringify({ ...raw, ...patch }, null, 2)}\n`;
      await storage.writeFile(FILE, text, { flush: true });
      Object.assign(cfg, patch);
    });
  saving = run;
  return run;
}

export interface KnownPlayer {
  name: string;
  path: string;
  startArgs: string[];
}

const PLAYERS: [name: string, rel: string, start: string[]][] = [
  ['MPC-BE', 'MPC-BE\\mpc-be64.exe', ['{file}', '/start', '{ms}']],
  ['MPC-BE', 'MPC-BE x64\\mpc-be64.exe', ['{file}', '/start', '{ms}']],
  ['MPC-HC', 'MPC-HC\\mpc-hc64.exe', ['{file}', '/start', '{ms}']],
  ['VLC', 'VideoLAN\\VLC\\vlc.exe', ['--start-time={s}', '{file}']],
  ['mpv', 'mpv\\mpv.exe', ['--start={s}', '{file}']],
];

export interface SettingsInfo {
  player: { path: string | null; startArgs: string[] };
  /** What Windows opens videos with, and whether it can start at a time. */
  defaultPlayer: { name: string; canStart: boolean } | null;
  /** Players found on this PC. */
  players: KnownPlayer[];
  /** Play gives the browser a playlist: programs can't be started here (Docker, Linux). */
  streams: boolean;
  /** Library folder → where it is on the user's computer. Not in it: streamed. */
  pcFolders: Record<string, string>;
  flaresolverrUrl: string;
  framesPerPart: number;
  folders: FolderInfo[];
  /** Videos the library leaves out on purpose. */
  unlisted: number;
  dataDir: string;
}

export interface FolderInfo {
  path: string;
  type: FolderType;
  skip: string[];
  onlyIds: boolean;
  /** JavVault may save English subtitles next to the videos in it. */
  addSubtitles: boolean;
  /** Listed videos without English subtitles. */
  noEnglish: number;
  available: boolean;
  videos: number;
  titles: number;
}

/** Players found in the usual places. */
export function installedPlayers(
  programFolders = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']],
): KnownPlayer[] {
  const out: KnownPlayer[] = [];
  for (const [name, rel, startArgs] of PLAYERS) {
    const found = programFolders
      .filter((f) => f !== undefined)
      .map((f) => path.join(f, rel))
      .find(isFile);
    if (found && !out.some((p) => p.name === name)) out.push({ name, path: found, startArgs });
  }
  return out;
}
