/**
 * Playing where JavVault can't start a program (Docker, Linux): the browser gets a small playlist,
 * which opens in the user's own player, and that streams the videos from here.
 * For a library folder the user's computer has too, the playlist names the files themselves, so the
 * player also finds the subtitles next to them.
 *
 * The links need no key: they go through `localOnly` like everything else in the app. Other web
 * pages can't show the videos either (Cross-Origin-Resource-Policy).
 */
import path from 'node:path';
import type { Context, Hono } from 'hono';
import type { DB } from '../db/db.js';
import { getTitle, keyForId, partPaths } from '../db/library-repo.js';
import { type AppConfig, folderOf } from '../fs/config.js';
import type { ReadonlySource } from '../fs/readonly-source.js';
import { pathOnPc } from '../fs/settings.js';
import { sendVideo } from './media.js';

const enc = encodeURIComponent;

/** Where the page gets the playlist. `start` in seconds. */
export const playlistUrl = (id: string, index: number | 'all', start?: number): string =>
  `/api/titles/${enc(id)}/playlist.m3u8?part=${index}${start ? `&start=${Math.floor(start)}` : ''}`;

export function streamRoutes(
  app: Hono,
  { cfg, db, src }: { cfg: Pick<AppConfig, 'folders' | 'pcFolders'>; db: DB; src: ReadonlySource },
): void {
  /** The file on the user's computer, or null when that isn't known. */
  const onPc = (file: string | undefined): string | null => {
    const folder = file && folderOf(cfg.folders, file)?.path;
    const there = folder && cfg.pcFolders?.[folder];
    if (!there || /[\r\n]/.test(file)) return null;
    return pathOnPc(there, path.relative(folder, file).split(path.sep).join('/'));
  };

  app.get('/api/titles/:id/playlist.m3u8', (c) => {
    const id = c.req.param('id');
    const key = keyForId(db, id);
    const files = (key && getTitle(db, key, cfg.folders)?.files) || [];
    const paths = key ? partPaths(db, key) : [];
    const part = c.req.query('part') ?? '0';
    const start = Number(c.req.query('start'));
    // The address the browser used, so it is right for a player on the same computer.
    const base = `http://${c.req.header('host') ?? new URL(c.req.url).host}`;
    const lines = files.flatMap((f, n) =>
      part === 'all' || part === String(n)
        ? [
            `#EXTINF:${Math.round(f.duration ?? -1)},${f.name.replace(/[\r\n]/g, ' ')}`,
            // Only VLC knows this one; to the others it is a comment.
            ...(start > 0 && part !== 'all' ? [`#EXTVLCOPT:start-time=${Math.floor(start)}`] : []),
            // The name comes last: players show it, and VR players read the picture shape from it.
            onPc(paths[n]) ?? `${base}/stream/${enc(id)}/${n}/${enc(f.name)}`,
          ]
        : [],
    );
    if (!lines.length) return c.json({ error: 'No such part' }, 404);
    const name = `${id.replace(/[^\w.-]+/g, '_')}.m3u8`;
    return c.body(`#EXTM3U\r\n${lines.join('\r\n')}\r\n`, 200, {
      'Content-Type': 'audio/x-mpegurl; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    });
  });

  app.get('/stream/:id/:n/:name', (c: Context) => {
    const n = c.req.param('n') ?? '';
    const key = keyForId(db, c.req.param('id') ?? '');
    const file = key && /^\d{1,5}$/.test(n) ? partPaths(db, key)[Number(n)] : undefined;
    return file ? sendVideo(c, src, file) : c.text('Not found', 404);
  });
}
