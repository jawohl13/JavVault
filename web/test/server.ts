/** A pretend library server (MSW). Tests change `state` and look at `calls`. */
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import type {
  Duplicates,
  HeadsetFolders,
  HeadsetState,
  HelperStatus,
  IdentityInfo,
  JobState,
  LookupHit,
  MoveState,
  PartDetail,
  QueueState,
  SettingsInfo,
  SetupState,
  Status,
  SubtitleItem,
  SubtitleList,
  SubtitlePrograms,
  SubtitleStatus,
  TitleCard,
  TitleDetail,
} from '../src/api/types';

export const idleJob: JobState = {
  running: null,
  external: false,
  step: null,
  done: 0,
  total: 0,
  current: null,
  stopping: false,
  startedAt: null,
  finishedAt: null,
  summary: null,
  error: null,
  warnings: [],
  refused: null,
};

export function card(over: Partial<TitleCard> = {}): TitleCard {
  const id = over.id ?? 'SAVR-271';
  return {
    id,
    dvdId: id,
    label: id.split('-')[0] ?? null,
    number: Number(id.split('-')[1] ?? 0),
    title: `Story ${id}`,
    titleJa: null,
    shelf: 'sett/GAL/Alice',
    maker: 'Maker One',
    labelName: 'Label',
    series: null,
    genres: ['Drama'],
    actresses: [{ id: 1, name: 'Aoi Test', ja: '試験葵' }],
    release: '2023-03-01',
    added: 1,
    parts: 1,
    size: 5 * 1024 ** 3,
    duration: 3600,
    width: 8192,
    srt: 1,
    noEnglish: 0,
    noEnglishSeconds: 0,
    subs: null,
    subsAllowed: true,
    status: 'scraped',
    vr: true,
    cover: { small: '/img/covers/a/s.webp', large: '/img/covers/a/l.webp' },
    color: '#123456',
    scrub: [0, 1, 2, 3, 4, 5].map((i) => `/img/frames/${id}/${i}.webp`),
    ...over,
  };
}

/** A title that isn't VR, and has no jacket or details. */
export const clip = (over: Partial<TitleCard> = {}): TitleCard =>
  card({
    id: 'ABC-100',
    title: 'Flat story',
    shelf: 'Flat',
    maker: null,
    labelName: null,
    genres: [],
    actresses: [],
    release: null,
    vr: false,
    cover: null,
    srt: 0,
    width: 3840,
    ...over,
  });

export function part(n: number, over: Partial<PartDetail> = {}): PartDetail {
  return {
    id: `part-${n}`,
    part: n,
    name: `SAVR-271-${n}.mp4`,
    size: 1024 ** 3,
    duration: 600,
    width: 8192,
    height: 4096,
    fps: 59.94,
    vcodec: 'hevc',
    acodec: 'aac',
    bitrate: 15_000_000,
    layout: 'sbs',
    framesStatus: 'done',
    framesError: null,
    english: true,
    frames: Array.from({ length: 12 }, (_, i) => ({
      i,
      t: 25 + i * 50,
      tile: `/img/frames/p${n}/${i}-480.webp`,
      view: `/img/frames/p${n}/${i}-1080.webp`,
      w: 1080,
      h: 1080,
    })),
    ...over,
  };
}

const detail = (c: TitleCard, files: PartDetail[]): TitleDetail => ({
  ...c,
  directors: ['Dir Ector'],
  folders: ['sett/GAL/Alice/SAVR-271'],
  subtitles: [{ name: 'SAVR-271.srt', lang: 'en' }],
  files,
  gallery: 2,
  source: 'r18dev',
  scrapedAt: 1,
  jacket: c.cover ? '/img/covers/a/jacket.jpg' : null,
  vrReason: 'genre',
  customCover: false,
  conflict: null,
});

/** A title whose folder and file names disagree. */
export function reviewItem(over: Partial<IdentityInfo> = {}): IdentityInfo {
  return {
    id: 'DSVR-101',
    kind: 'jav',
    dvdId: 'DSVR-101',
    reason: 'conflict',
    file: 'DSVR-101.mp4',
    folder: 'sett/JAV/3DSVR-0101',
    parts: 1,
    size: 4 * 1024 ** 3,
    status: 'scraped',
    manual: false,
    candidates: [
      { dvdId: 'DSVR-101', key: 'DSVR-101', from: 'file', token: 'DSVR-101' },
      { dvdId: '3DSVR-101', key: '3DSVR-101', from: 'folder', token: '3DSVR-0101' },
    ],
    ...over,
  };
}

export const hit = (dvdId: string, over: Partial<LookupHit> = {}): LookupHit => ({
  dvdId,
  status: 'found',
  title: `Found ${dvdId}`,
  titleJa: null,
  maker: 'Maker Three',
  release: '2021-05-05',
  actresses: ['Rin Example'],
  cover: null,
  titleId: null,
  ...over,
});

const initial = () => ({
  titles: [
    card({ parts: 2 }),
    card({
      id: 'DSVR-101',
      release: '2022-01-01',
      maker: 'Maker Two',
      genres: ['Office'],
      actresses: [{ id: 2, name: 'Hana Sample', ja: null }],
      width: 5760,
      srt: 0,
      shelf: 'sett/JAV',
      scrub: [],
    }),
    clip(),
  ],
  files: { 'SAVR-271': [part(1), part(2)] } as Record<string, PartDetail[]>,
  job: { ...idleJob },
  revision: '1',
  review: [reviewItem()] as IdentityInfo[],
  scraper: { queue: [] as string[], error: null as string | null },
  queue: {
    waiting: [],
    problems: [],
    previewsWaiting: 2,
    previewsNext: [],
    previewsFailed: [],
  } as QueueState,
  helper: { state: 'on', message: 'Ready.', percent: null } as HelperStatus | null,
  settings: {
    player: {
      path: 'C:\\Program Files\\MPC-BE\\mpc-be64.exe',
      startArgs: ['{file}', '/start', '{ms}'],
    },
    players: [
      {
        name: 'MPC-BE',
        path: 'C:\\Program Files\\MPC-BE\\mpc-be64.exe',
        startArgs: ['{file}', '/start', '{ms}'],
      },
    ],
    flaresolverrUrl: 'http://localhost:8191/v1',
    framesPerPart: 12,
    defaultPlayer: { name: 'MPC-BE', canStart: true },
    streams: false,
    pcFolders: {},
    folders: [
      {
        path: 'E:\\movies',
        type: 'auto',
        skip: ['non'],
        onlyIds: false,
        addSubtitles: false,
        noEnglish: 2,
        available: true,
        videos: 9,
        titles: 3,
      },
    ],
    unlisted: 1,
    dataDir: 'C:\\data',
  } as SettingsInfo,
});

export const headsetOff = (): HeadsetState => ({
  enabled: false,
  phones: false,
  running: false,
  error: null,
  port: 8738,
  addresses: ['http://192.168.1.20:8738', 'http://10.0.0.5:8738'],
  pin: '481903',
  lastSeen: null,
  wrongPin: null,
  lockedUntil: null,
});

/** A video in the queue. */
export const queuedVideo = (id: number, over: Partial<SubtitleItem> = {}): SubtitleItem => ({
  id,
  title: 'DSVR-101',
  name: 'DSVR-101',
  part: 1,
  parts: 1,
  seconds: 3000,
  state: 'waiting',
  reason: null,
  ...over,
});

/** The counts follow from what is in the list. */
const programs = (): SubtitlePrograms => {
  const own = { model: 'plamo', command: 'whisperjav\n--ensemble' };
  return {
    whisperjav: true,
    translator: 'ready',
    download: null,
    models: ['plamo', 'gemma3:4b'],
    provider: null,
    cloud: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        hasKey: false,
        model: 'deepseek-flash',
        defaultModel: 'deepseek-flash',
        keysAt: 'https://platform.deepseek.com/api_keys',
      },
      {
        id: 'deepl',
        name: 'DeepL',
        hasKey: false,
        model: '',
        defaultModel: '',
        keysAt: 'https://www.deepl.com/your-account/keys',
      },
    ],
    ...own,
    defaults: own,
  };
};

export function subtitleList(
  items: SubtitleItem[] = [],
  over: Partial<SubtitleList> = {},
): SubtitleList {
  const n = (s: SubtitleItem['state']) => items.filter((i) => i.state === s).length;
  return {
    enabled: true,
    stopped: false,
    problem: null,
    now: null,
    counts: { waiting: n('waiting'), done: n('done'), look: n('look'), skipped: n('skipped') },
    secondsLeft: items.reduce((s, i) => s + (i.state === 'waiting' ? i.seconds : 0), 0),
    speed: 0.1,
    items,
    ...over,
  };
}
const subtitleStatus = ({ items: _, ...status }: SubtitleList): SubtitleStatus => status;

const initialExtras = () => ({
  /** Off at first, like the real thing. */
  subtitles: subtitleList([], { enabled: false }) as SubtitleList | null,
  programs: programs(),
  duplicates: { titles: [], sameSize: [] } as Duplicates,
  headsetFolders: {
    chosen: null,
    automatic: 103,
    options: [
      { key: 'recent', kind: 'basic', name: 'Recently added', ja: null, titles: 2 },
      { key: 'all', kind: 'basic', name: 'All titles', ja: null, titles: 2 },
      { key: 'genre:Drama', kind: 'genre', name: 'Drama', ja: null, titles: 2 },
      { key: 'shelf:sett/GAL', kind: 'shelf', name: 'GAL', ja: null, titles: 1 },
      { key: 'shelf:sett/JAV', kind: 'shelf', name: 'JAV', ja: null, titles: 1 },
      { key: 'actress:1', kind: 'actress', name: 'Aoi Test', ja: '試験葵', titles: 1 },
      { key: 'actress:2', kind: 'actress', name: 'Hana Sample', ja: null, titles: 1 },
    ],
  } as HeadsetFolders,
  move: null as MoveState | null,
  /** Answers of the folder checks: an error text, or null when all is well. */
  folderError: null as string | null,
  sameDrive: false,
  appOnDrive: false,
  setup: { needed: false } as SetupState,
  headset: headsetOff(),
});

export const state = Object.assign(initial(), initialExtras());
export const calls: { url: string; body: unknown }[] = [];

export function resetServer() {
  Object.assign(state, initial(), initialExtras());
  calls.length = 0;
}

const status = (): Status => ({
  revision: state.revision,
  counts: {
    titles: state.titles.length,
    scraped: 2,
    pending: 0,
    failed: 0,
    notFound: 0,
    parts: 10,
    framesDone: 7,
    framesFailed: 1,
    size: 7 * 1024 ** 4,
  },
  job: state.job,
  scraper: state.scraper,
  review: state.review.length + state.duplicates.titles.length + state.duplicates.sameSize.length,
  folders: state.settings.folders.map(({ path, type }) => ({ path, type })),
  dataDir: 'C:\\data',
  subtitles: state.subtitles && subtitleStatus(state.subtitles),
});

export const server = setupServer(
  http.get('*/api/status', () => HttpResponse.json(status())),
  http.get('*/api/setup', () => HttpResponse.json(state.setup)),
  http.get('*/api/titles', () => HttpResponse.json({ titles: state.titles })),
  http.get('*/api/titles/:id', ({ params }) => {
    const c = state.titles.find((t) => t.id === params.id);
    if (!c) return HttpResponse.json({ error: 'Title not found' }, { status: 404 });
    return HttpResponse.json(detail(c, state.files[c.id] ?? [part(1)]));
  }),
  http.get('*/api/titles/:id/identity', ({ params }) => {
    const c = state.titles.find((t) => t.id === params.id);
    if (!c) return HttpResponse.json({ error: 'Title not found' }, { status: 404 });
    const listed = state.review.find((r) => r.id === c.id);
    return HttpResponse.json(
      listed ??
        reviewItem({
          id: c.id,
          dvdId: c.dvdId,
          reason: null,
          file: `${c.id}.mp4`,
          candidates: c.dvdId
            ? [{ dvdId: c.dvdId, key: c.dvdId, from: 'current', token: null }]
            : [],
        }),
    );
  }),
  http.get('*/api/review', () => HttpResponse.json({ items: state.review })),
  http.get('*/api/queue', () => HttpResponse.json(state.queue)),
  http.get('*/api/settings', () => HttpResponse.json(state.settings)),
  http.get('*/api/helper', () => HttpResponse.json(state.helper)),
  http.get('*/api/duplicates', () => HttpResponse.json(state.duplicates)),
  http.get('*/api/data/move', () => HttpResponse.json(state.move)),
  http.get('*/api/unlisted', () =>
    HttpResponse.json({
      videos: [
        { id: 'o-abc', name: 'holiday clip.mp4', folder: 'non', size: 4000, why: 'skipped' },
      ],
    }),
  ),
  http.get('*/api/subtitles', () => HttpResponse.json(state.subtitles)),
  http.get('*/api/subtitles/programs', () => HttpResponse.json(state.programs)),
  http.get('*/api/headset/folders', () => HttpResponse.json(state.headsetFolders)),
  http.get('*/api/headset/code', () =>
    HttpResponse.json({ url: 'http://192.168.1.20:8738/#k=abc', path: 'M0 0h1v1h-1z', size: 25 }),
  ),
  http.get('*/api/headset', () => HttpResponse.json(state.headset)),
  http.post('*/api/*', async ({ request }) => {
    const url = new URL(request.url).pathname;
    if (request.headers.get('x-jav-vr') !== '1') return new HttpResponse(null, { status: 403 });
    const body = (await request.json()) as Record<string, unknown>;
    calls.push({ url, body });
    const id = decodeURIComponent(/^\/api\/titles\/([^/]+)\//.exec(url)?.[1] ?? '');
    if (url.endsWith('/play')) return HttpResponse.json({ player: 'MPC-BE', startApplied: true });
    if (url.endsWith('/lookup')) return HttpResponse.json(hit(String(body.dvdId)));
    if (url.endsWith('/identity')) {
      state.review = state.review.filter((r) => r.id !== id);
      const to = typeof body.dvdId === 'string' ? body.dvdId : id;
      return HttpResponse.json({ id: to, undo: `undo-${id}`, getDetails: to !== id });
    }
    if (url === '/api/undo') {
      return HttpResponse.json({ id: String(body.undo).slice(5), getDetails: false });
    }
    if (url === '/api/settings') {
      Object.assign(state.settings, structuredClone(body));
      // Like the server: the Windows default has no start options.
      state.settings.player.startArgs ??= [];
      return HttpResponse.json(state.settings);
    }
    if (url === '/api/settings/test') return HttpResponse.json({ ok: true });
    if (state.folderError && /^\/api\/(folders|data|setup)(\/|$)/.test(url)) {
      return HttpResponse.json({ error: state.folderError }, { status: 400 });
    }
    if (url === '/api/folders/list') {
      return HttpResponse.json(
        body.path
          ? { path: body.path, parent: null, folders: [] }
          : { path: null, parent: null, folders: [{ name: 'D:', path: 'D:\\' }] },
      );
    }
    if (url === '/api/setup/data') {
      return HttpResponse.json({
        path: body.path,
        existing: body.path === 'C:\\old',
        free: 2 ** 40,
        sameDrive: state.sameDrive,
        appOnDrive: state.appOnDrive,
      });
    }
    if (url === '/api/setup') state.setup = { needed: false };
    if (url === '/api/folders/check' || url === '/api/setup/folder') {
      return HttpResponse.json({
        path: body.path,
        videos: 12,
        withId: 7,
        more: false,
        sameDrive: state.sameDrive,
        appOnDrive: state.appOnDrive,
      });
    }
    if (url === '/api/folders/skip') {
      const given = String(body.path);
      if (given === 'nope') {
        return HttpResponse.json({ error: 'There is no folder nope in it.' }, { status: 400 });
      }
      const rel = given.replace(String(body.folder), '');
      return HttpResponse.json({ skip: rel.split('\\').filter(Boolean).join('/') });
    }
    if (url === '/api/folders/remove') {
      state.settings.folders = state.settings.folders.filter((f) => f.path !== body.path);
    }
    if (url === '/api/data/check') {
      return HttpResponse.json({ path: body.path, files: 1200, bytes: 2 ** 30, free: 2 ** 40 });
    }
    if (url === '/api/data/move') {
      state.move = {
        state: 'running',
        from: 'C:\\data',
        to: String(body.path),
        step: 'copy',
        done: 1,
        total: 4,
        error: null,
        left: [],
      };
      return HttpResponse.json(state.move, { status: 202 });
    }
    if (url === '/api/duplicates/keep' && body.keep) {
      state.duplicates.titles = state.duplicates.titles.filter((t) => t.group !== body.group);
    }
    if (url === '/api/subtitles/add') {
      const ids = body.titles as string[];
      const mine = state.titles.filter((t) => ids.includes(t.id));
      for (const t of mine) t.subs = 'waiting';
      state.revision += '+';
      return HttpResponse.json({ videos: mine.reduce((s, t) => s + (t.noEnglish || t.parts), 0) });
    }
    if (url === '/api/subtitles/download') return HttpResponse.json(state.programs);
    if (url === '/api/subtitles/change') {
      const { defaults, models } = state.programs;
      if (body.command !== undefined) {
        state.programs.command = String(body.command ?? defaults.command);
      }
      if (body.model !== undefined) {
        state.programs.model = String(body.model ?? defaults.model);
        const there = [defaults.model, ...models].includes(state.programs.model);
        state.programs.translator = there ? 'ready' : 'missing';
      }
      const account = body.account as { key?: string | null; model?: string | null } | undefined;
      const id =
        (body.account as { provider?: string } | undefined)?.provider ??
        body.provider ??
        state.programs.provider;
      const service = state.programs.cloud.find((c) => c.id === id);
      if (service && account) {
        if (account.key === 'wrong-key') {
          return HttpResponse.json({ error: 'It doesn’t accept this key.' }, { status: 400 });
        }
        if (account.key !== undefined) service.hasKey = account.key !== null;
        if (account.model !== undefined) service.model = account.model ?? service.defaultModel;
      }
      if (body.provider !== undefined) {
        state.programs.provider = body.provider as SubtitlePrograms['provider'];
      }
      if (state.programs.provider) {
        state.programs.translator = service?.hasKey ? 'ready' : 'no-key';
      }
      const leftOut = String(body.command).includes('--output-dir') ? ['--output-dir'] : [];
      return HttpResponse.json({ ...state.programs, leftOut });
    }
    if (url === '/api/subtitles/test') {
      return HttpResponse.json({
        lines: [
          { ja: 'いらっしゃい', en: 'Welcome.' },
          { ja: '帰るの？', en: null },
        ],
      });
    }
    if (url.startsWith('/api/subtitles/') && state.subtitles) {
      const { items, ...now } = state.subtitles;
      const ids = body.ids as number[] | undefined;
      if (url.endsWith('/remove')) {
        state.subtitles = subtitleList(ids ? items.filter((i) => !ids.includes(i.id)) : []);
      } else {
        const patch = url.endsWith('/enabled')
          ? { enabled: body.enabled === true }
          : url.endsWith('/stop')
            ? { stopped: true, now: null }
            : url.endsWith('/carry-on')
              ? { stopped: false }
              : {};
        state.subtitles = { ...now, ...patch, items };
      }
      return HttpResponse.json(state.subtitles);
    }
    if (url === '/api/folders/change') {
      const folder = state.settings.folders.find((f) => f.path === body.path);
      if (folder && typeof body.addSubtitles === 'boolean') folder.addSubtitles = body.addSubtitles;
    }
    if (url.endsWith('/vr')) return HttpResponse.json({ vr: body.choice !== 'nonvr' });
    if (url === '/api/headset') {
      if (body.newPin) state.headset.pin = '135790';
      if (typeof body.enabled === 'boolean') {
        state.headset.enabled = body.enabled;
      }
      if (typeof body.phones === 'boolean') state.headset.phones = body.phones;
      state.headset.running = state.headset.enabled || state.headset.phones;
      return HttpResponse.json(state.headset);
    }
    return HttpResponse.json({ ok: true });
  }),
);
