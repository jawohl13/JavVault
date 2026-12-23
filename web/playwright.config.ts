import { defineConfig } from '@playwright/test';

const port = 8747;
/** A second one where no folder was chosen yet. */
export const FIRST_START_PORT = 8748;

const server = (at: number, env: Record<string, string> = {}) => ({
  command: 'corepack pnpm --filter @jav-vr/server exec tsx test/e2e-server.ts',
  url: `http://127.0.0.1:${at}/api/setup`,
  env: { JAVVR_E2E_PORT: String(at), ...env },
  reuseExistingServer: false,
  timeout: 60_000,
});

/** Runs against a made-up library (server/test/e2e-server.ts), never the real one. */
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'msedge', // already on every Windows PC, so nothing to download
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  // One after the other: they switch the same server's access for other devices on and off.
  projects: [
    { name: 'pc', testMatch: 'app.spec.ts' },
    { name: 'phone', testMatch: 'remote.spec.ts', dependencies: ['pc'] },
  ],
  webServer: [server(port), server(FIRST_START_PORT, { JAVVR_E2E_FIRST: '1' })],
});
