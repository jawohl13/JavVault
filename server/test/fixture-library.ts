/**
 * A small made-up library in a temp folder, filled through the real sync pipeline with fake
 * tools (no ffmpeg, no network, no player). Used by the API tests and the browser tests.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { openDb } from '../src/db/db.js';
import { AppStorage } from '../src/fs/app-storage.js';
import type { AppConfig } from '../src/fs/config.js';
import { ReadonlySource } from '../src/fs/readonly-source.js';
import type { LaunchCommand } from '../src/media/launch.js';
import { generateMissingFrames } from '../src/pipeline/frames.js';
import type { SubtitleTools } from '../src/pipeline/subtitles.js';
import { runSync, type SyncDeps } from '../src/pipeline/sync.js';
import type { ScrapedMetadata } from '../src/scrape/types.js';
import { TitleScraper } from '../src/server/scraper.js';

const person = (id: number, nameRomaji: string, nameKanji: string) => ({
  id,
  nameRomaji,
  nameKanji,
  nameKana: null,
  imageUrl: null,
});
const PEOPLE = [person(1, 'Aoi Test', '試験葵'), person(2, 'Hana Sample', '見本花')];
const image = (name: string) => `https://pics.dmm.co.jp/digital/video/${name}.jpg`;

function metadata(label: string, n: number): ScrapedMetadata {
  const id = `${label.toLowerCase()}${String(n).padStart(5, '0')}`;
  return {
    source: 'r18dev',
    contentId: id,
    dvdId: null,
    titleEn: `[VR] Sample story ${n}`,
    titleEnMachine: false,
    titleJa: `【VR】見本の物語 ${n}`,
    description: null,
    releaseDate: `${2018 + (n % 6)}-03-${String((n % 27) + 1).padStart(2, '0')}`,
    runtimeMins: 20,
    maker: { id: n % 2, nameEn: n % 2 ? 'Maker One' : 'Maker Two', nameJa: null },
    label: { id: 1, nameEn: 'Label', nameJa: null },
    series: null,
    directors: [person(9, 'Dir Ector', '監督')],
    actresses: n % 2 ? PEOPLE.slice(0, 1) : PEOPLE.slice(1),
    genres: [
      { id: 1, nameEn: 'Drama', nameJa: null },
      { id: 2 + (n % 2), nameEn: n % 2 ? 'Travel' : 'Office', nameJa: null },
    ],
    jacketFullUrl: image(id),
    jacketThumbUrl: null,
    gallery: [0, 1].map((i) => ({ full: image(`${id}-${i}`), thumb: null })),
    sampleUrl: null,
    raw: {},
  };
}

export interface FixtureOptions {
  /** Titles besides the two hand-made ones. */
  extra?: number;
  grab?: SyncDeps['grab'];
  /** Adds FLAT-100, a title that isn't VR. */
  flat?: boolean;
  /** Fixed folder, emptied first. Default: a new temp folder. */
  dir?: string;
}

export async function fixtureLibrary(opts: FixtureOptions = {}) {
  const tmp = opts.dir ?? mkdtempSync(path.join(os.tmpdir(), 'javvr-fixture-'));
  if (opts.dir) rmSync(opts.dir, { recursive: true, force: true });
  const lib = path.join(tmp, 'lib');
  const put = (rel: string, bytes = 2048) => {
    const abs = path.join(lib, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, Buffer.alloc(bytes, rel.length));
  };
  put('sett/GAL/Alice/SAVR-271/SAVR-271-1.mp4', 3000);
  put('sett/GAL/Alice/SAVR-271/SAVR-271-2.mp4', 3100);
  put('sett/GAL/Alice/SAVR-271/SAVR-271-1.srt', 10);
  put('non/holiday clip.mp4', 4000);
  if (opts.flat) put('sett/JAV/FLAT-100/FLAT-100.mp4', 4500);
  for (let i = 0; i < (opts.extra ?? 1); i++) {
    const id = `DSVR-${String(101 + i)}`;
    put(`sett/${i % 2 ? 'SSS' : 'JAV'}/${id}/${id}.mp4`, 5000 + i);
  }

  // Noise, so it passes the "real image" size check.
  const raw = Buffer.alloc(800 * 538 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) % 255;
  const jacket = await sharp(raw, { raw: { width: 800, height: 538, channels: 3 } })
    .jpeg()
    .toBuffer();
  const still = await sharp({
    create: { width: 320, height: 320, channels: 3, background: '#7a8a99' },
  })
    .jpeg()
    .toBuffer();

  const cfg: AppConfig = {
    folders: [{ path: lib, name: '', type: 'auto', skip: ['non'], sameDrive: false }],
    dataDir: path.join(tmp, 'data'),
    videoExtensions: ['.mp4'],
    subtitleExtensions: ['.srt'],
    player: { path: 'C:\\Player\\mpc-be64.exe', args: ['{file}'], startArgs: ['{file}', '{ms}'] },
  };
  const storage = new AppStorage(cfg.dataDir, [lib], { requireSeparateVolume: false });
  const db = openDb(storage);
  const r18 = {
    lookups: [] as string[],
    lookup: async (label: string, n: number) => {
      r18.lookups.push(`${label}-${n}`);
      return { metadata: n === 404 ? null : metadata(label, n), tried: [`${label}${n}`] };
    },
  };
  const deps: SyncDeps = {
    cfg,
    src: new ReadonlySource([lib]),
    storage,
    db,
    scanOptions: { minVideoBytes: 1 },
    probe: async (p) => ({
      durationS: 600,
      width: p.includes('FLAT') ? 1920 : p.includes('DSVR') ? 5760 : 8192,
      height: p.includes('FLAT') ? 1080 : p.includes('DSVR') ? 2880 : 4096,
      vcodec: 'hevc',
      fps: 59.94,
      bitrate: 15_000_000,
      acodec: 'aac',
      raw: {},
    }),
    grab: opts.grab ?? (async () => still),
    flaresolverr: {
      ping: async () => true,
      get: async () => ({ status: 404, html: '' }),
      close: async () => undefined,
    },
    r18,
    fetchImpl: (async () =>
      new Response(new Uint8Array(jacket), {
        headers: { 'content-type': 'image/jpeg' },
      })) as typeof fetch,
  };
  await runSync(deps, { frames: false });
  // The DSVR titles have no previews yet, so opening one has something to make.
  await generateMissingFrames(db, storage, { only: ['SAVR-271'], grab: async () => still });

  for (const p of PEOPLE) await storage.writeFile(`actresses/${p.id}.jpg`, still);

  /** WhisperJAV and the translator, as they would answer. */
  const subtitleTools: SubtitleTools = {
    checkTranslator: async () => undefined,
    transcribe: async ({ outputDir }) => {
      const output = path.join(outputDir, 'video.ja.merged.whisperjav.srt');
      writeFileSync(output, '1\r\n00:00:01,000 --> 00:00:02,000\r\nはい\r\n');
      writeFileSync(
        path.join(outputDir, 'whisperjav_run.json'),
        JSON.stringify({ files: [{ state: 'done', output }] }),
      );
      return { code: 0, log: '' };
    },
    translate: async (lines) => lines.map(() => 'Yes'),
    checkCloud: async () => undefined,
    translateInCloud: async (cues) => cues.map(() => 'Yes'),
  };

  const launched: LaunchCommand[] = [];
  return {
    r18,
    tmp,
    lib,
    put,
    deps,
    still,
    launched,
    subtitleTools,
    scraper: () => new TitleScraper({ ...deps, r18 }),
    launch: async (cmd: LaunchCommand) => {
      launched.push(cmd);
    },
    dispose: () => {
      db.close();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
