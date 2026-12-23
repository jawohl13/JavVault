import { create } from 'zustand';

/** On a phone or tablet. The server marks the page before anything is drawn; never its width. */
export const isRemote = (): boolean => document.documentElement.hasAttribute('data-remote');

/** `null` until the server was asked. `ended`: was signed in, and suddenly wasn't any more. */
export const useSession = create<{ signedIn: boolean | null; ended: boolean }>()(() => ({
  signedIn: null,
  ended: false,
}));
