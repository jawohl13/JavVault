/** Read-only access to the built web app (web/dist). Never serves anything outside its root. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isInside, realpathDeep } from './paths.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
};

export class StaticDir {
  constructor(private readonly root: string) {}

  async read(urlPath: string): Promise<{ body: Buffer; type: string } | null> {
    const abs = path.resolve(this.root, `.${path.posix.normalize(`/${urlPath}`)}`);
    const type = TYPES[path.extname(abs).toLowerCase()];
    if (!type) return null;
    try {
      if (!isInside(realpathDeep(abs), realpathDeep(this.root))) return null;
      return { body: await readFile(abs), type };
    } catch {
      return null;
    }
  }
}
