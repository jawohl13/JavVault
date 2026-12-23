import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { usePrefs, useResults, useToasts } from '../src/lib/store';
import { mediaMatches, screenSize } from './screen';
import { resetServer, server } from './server';

// Browser features jsdom doesn't have.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.matchMedia = (media: string) =>
  ({
    media,
    get matches() {
      return mediaMatches(media);
    },
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaQueryList;
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
  this.querySelector<HTMLElement>('button:enabled')?.focus();
};
HTMLDialogElement.prototype.close = function () {
  if (!this.open) return;
  this.open = false;
  this.dispatchEvent(new Event('close'));
};

const prefs = usePrefs.getState();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(() => {
  screenSize.wide = true;
  screenSize.size = null;
  localStorage.clear();
  usePrefs.setState(prefs, true);
  useToasts.setState({ items: [], dialogs: 0 });
  useResults.setState({ ids: [] });
  resetServer();
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());
