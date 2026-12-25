import { isRemote, useSession } from '../lib/session';
import type {
  CloudInfo,
  Cue,
  Duplicates,
  FolderCheck,
  FolderList,
  FolderType,
  HeadsetFolders,
  HeadsetState,
  HelperStatus,
  IdentityInfo,
  IdentityResult,
  LookupHit,
  MoveCheck,
  MoveState,
  PlayResult,
  QueueState,
  SessionInfo,
  SettingsInfo,
  SetupDataCheck,
  SetupState,
  SignInCode,
  Status,
  SubtitleList,
  SubtitlePrograms,
  TitleCard,
  TitleDetail,
  TranslatorTest,
  UnlistedVideo,
  WatchPart,
} from './types';

/** What the server answered instead of what was asked. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(
      url,
      body === undefined
        ? undefined
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-jav-vr': '1' },
            body: JSON.stringify(body),
          },
    );
  } catch {
    throw new Error(
      isRemote()
        ? 'Can’t reach the PC. Is it on, and is this device on your home Wi-Fi?'
        : 'The library app isn’t running. Start it with “Open library”.',
    );
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  // The PIN was changed: ask for the new one.
  if (res.status === 401 && isRemote() && useSession.getState().signedIn) {
    useSession.setState({ signedIn: false, ended: true });
  }
  if (!res.ok) throw new ApiError(json.error ?? `Request failed (${res.status})`, res.status, json);
  return json as T;
}

const title = (id: string) => `/api/titles/${encodeURIComponent(id)}`;

export type IdentityChange = { dvdId: string } | { action: 'other' | 'reset' };

export const api = {
  setup: () => request<SetupState>('/api/setup'),
  checkSetupFolder: (path: string) => request<FolderCheck>('/api/setup/folder', { path }),
  checkSetupData: (d: { path: string; folder: string | null }) =>
    request<SetupDataCheck>('/api/setup/data', d),
  finishSetup: (s: {
    folder: string;
    type: FolderType;
    onlyIds: boolean;
    skip: string[];
    dataDir: string;
    sameDrive: boolean;
  }) => request<{ ok: true }>('/api/setup', s),

  status: () => request<Status>('/api/status'),
  titles: async () => (await request<{ titles: TitleCard[] }>('/api/titles')).titles,
  title: (id: string) => request<TitleDetail>(title(id)),
  play: (id: string, index: number | 'all', start?: number) =>
    request<PlayResult>(`${title(id)}/play`, { index, ...(start ? { start } : {}) }),
  /** Shows a part (PartDetail.id, default the first) in Explorer. */
  reveal: (id: string, part?: string) =>
    request<{ ok: true }>(`${title(id)}/reveal`, part ? { part } : {}),
  makeFrames: (id: string) => request<{ ok: true }>(`${title(id)}/frames`, {}),
  startUpdate: (forcePrune = false) => request<{ ok: true }>('/api/jobs/sync', { forcePrune }),
  stopJob: () => request<{ ok: true }>('/api/jobs/stop', {}),

  review: async () => (await request<{ items: IdentityInfo[] }>('/api/review')).items,
  identity: (id: string) => request<IdentityInfo>(`${title(id)}/identity`),
  lookup: (id: string, dvdId: string) => request<LookupHit>(`${title(id)}/lookup`, { dvdId }),
  changeIdentity: (id: string, change: IdentityChange) =>
    request<IdentityResult>(`${title(id)}/identity`, change),
  undo: (undo: string) => request<{ id: string; getDetails: boolean }>('/api/undo', { undo }),
  scrape: (id: string) => request<{ ok: true }>(`${title(id)}/scrape`, {}),
  setCover: (id: string, pick: { part: string; frame: number } | null) =>
    request<{ ok: true }>(`${title(id)}/cover`, pick ?? { reset: true }),

  /** null: decide automatically. */
  setVr: (id: string, choice: 'vr' | 'nonvr' | null) =>
    request<{ vr: boolean }>(`${title(id)}/vr`, { choice }),

  queue: () => request<QueueState>('/api/queue'),
  scrapeAll: (status: string) => request<{ queued: number }>('/api/queue/details', { status }),
  stopScraper: () => request<{ ok: true }>('/api/queue/stop', {}),
  makeAllFrames: (retryFailed: boolean) =>
    request<{ ok: true }>('/api/jobs/frames', { retryFailed }),

  settings: () => request<SettingsInfo>('/api/settings'),
  saveSettings: (patch: Record<string, unknown>) => request<SettingsInfo>('/api/settings', patch),
  testFlaresolverr: (flaresolverrUrl: string) =>
    request<{ ok: boolean }>('/api/settings/test', { flaresolverrUrl }),
  helper: () => request<HelperStatus | null>('/api/helper'),
  startHelper: () => request<HelperStatus | null>('/api/helper/start', {}),
  openFolder: (root?: number) => request<{ ok: true }>('/api/open-folder', { root }),

  /** `nearest`: for a folder that doesn't exist, the closest one that does. */
  listFolders: (path: string | null, nearest = false) =>
    request<FolderList>('/api/folders/list', { path, nearest }),
  checkFolder: (path: string) => request<FolderCheck>('/api/folders/check', { path }),
  /** How a folder to leave out is written, before its library folder is added. */
  checkSkip: (folder: string, path: string) =>
    request<{ skip: string }>('/api/folders/skip', { folder, path }),
  addFolder: (f: {
    path: string;
    type: FolderType;
    onlyIds: boolean;
    skip: string[];
    sameDrive: boolean;
  }) => request<{ ok: true }>('/api/folders/add', f),
  changeFolder: (
    path: string,
    change: { type?: FolderType; skip?: string[]; onlyIds?: boolean; addSubtitles?: boolean },
  ) => request<{ ok: true }>('/api/folders/change', { path, ...change }),
  removeFolder: (path: string) => request<{ ok: true }>('/api/folders/remove', { path }),
  unlisted: async () => (await request<{ videos: UnlistedVideo[] }>('/api/unlisted')).videos,

  move: () => request<MoveState | null>('/api/data/move'),
  checkMove: (path: string) => request<MoveCheck>('/api/data/check', { path }),
  startMove: (path: string) => request<MoveState>('/api/data/move', { path }),

  subtitles: () => request<SubtitleList>('/api/subtitles'),
  /** For the videos without English ones, or all when none is without. `first`: before the others. */
  makeSubtitles: (titles: string[], first = false) =>
    request<{ videos: number }>('/api/subtitles/add', { titles, first }),
  /** Without `ids`: everything in the list. */
  removeSubtitles: (ids?: number[]) =>
    request<SubtitleList>('/api/subtitles/remove', ids ? { ids } : {}),
  retrySubtitles: (ids?: number[]) =>
    request<SubtitleList>('/api/subtitles/retry', ids ? { ids } : {}),
  stopSubtitles: () => request<SubtitleList>('/api/subtitles/stop', {}),
  carryOnSubtitles: () => request<SubtitleList>('/api/subtitles/carry-on', {}),
  enableSubtitles: (enabled: boolean) =>
    request<SubtitleList>('/api/subtitles/enabled', { enabled }),
  subtitlePrograms: () => request<SubtitlePrograms>('/api/subtitles/programs'),
  /** null: what JavVault comes with. `leftOut`: options of the command it decides itself. */
  changeSubtitles: (change: {
    command?: string | null;
    model?: string | null;
    /** The cloud service that translates; null: Ollama. */
    provider?: string | null;
    /** null: forget the key, or take the usual model. */
    account?: { provider: string; key?: string | null; model?: string | null };
  }) => request<SubtitlePrograms & { leftOut: string[] }>('/api/subtitles/change', change),
  cloudModels: () => request<CloudInfo>('/api/subtitles/cloud-models'),
  testTranslator: () => request<TranslatorTest>('/api/subtitles/test', {}),
  downloadTranslator: () => request<SubtitlePrograms>('/api/subtitles/download', {}),

  duplicates: () => request<Duplicates>('/api/duplicates'),
  keepDuplicate: (group: string, keep: boolean) =>
    request<{ ok: true }>('/api/duplicates/keep', { group, keep }),
  headset: () => request<HeadsetState | null>('/api/headset'),
  headsetFolders: () => request<HeadsetFolders>('/api/headset/folders'),
  /** null: the automatic list. */
  setHeadsetFolders: (folders: string[] | null) =>
    request<{ ok: true }>('/api/headset/folders', { folders }),
  setHeadset: (change: { enabled?: boolean; phones?: boolean; newPin?: true }) =>
    request<HeadsetState>('/api/headset', change),
  signInCode: () => request<SignInCode | null>('/api/headset/code'),

  // On a phone or tablet
  session: () => request<SessionInfo>('/api/session'),
  signIn: (how: { pin: string } | { code: string }) => request<SessionInfo>('/api/session', how),
  signOut: () => request<SessionInfo>('/api/session/end', {}),
  keepDiscreet: (on: boolean) => request<{ ok: true }>('/api/discreet', { on }),
  watch: (id: string) => request<{ parts: WatchPart[] }>(`${title(id)}/watch`),
  cues: async (url: string) => (await request<{ cues: Cue[] }>(url)).cues,
};
