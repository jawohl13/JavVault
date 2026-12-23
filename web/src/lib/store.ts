import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Scope, SortKey } from './library';
import { isRemote } from './session';
import type { Theme } from './themes';

export type Density = 's' | 'm' | 'l';

interface Prefs {
  density: Density;
  sidebar: boolean;
  discreet: boolean;
  theme: Theme;
  /** Single-letter shortcuts (WCAG 2.1.4: they can be turned off). */
  shortcuts: boolean;
  /** Resting the pointer on a cover shows its preview pictures. */
  hoverPreview: boolean;
  openFacets: string[];
  sheetFit: boolean;
  /** VR titles, the others ("Standard"), or all: for the whole app. */
  scope: Scope;
  /** The library's sort menu, first to last; it opens with the first. Empty: the usual order. */
  sortOrder: SortKey[];
  set: (p: Partial<Omit<Prefs, 'set'>>) => void;
}

/** The blur is kept outside the page's own storage too, which Safari can empty. */
const kept = () => document.documentElement.hasAttribute('data-discreet-kept');

/** Remembered in this browser. */
export const usePrefs = create<Prefs>()(
  persist(
    (set) => ({
      density: 'm',
      sidebar: !isRemote(),
      discreet: kept(),
      theme: 'dark',
      shortcuts: true,
      hoverPreview: true,
      openFacets: isRemote() ? [] : ['shelf', 'actress', 'res', 'subs'],
      sheetFit: true,
      // Most VR titles are 8K, which few phones can play: there they are shown when asked for.
      scope: isRemote() ? 'nonvr' : 'both',
      sortOrder: [],
      set: (p) => set(p),
    }),
    {
      name: 'jav-vr-prefs',
      version: 1,
      merge: (saved, now) => {
        const prefs = { ...now, ...(saved as Partial<Prefs> | undefined) };
        return { ...prefs, discreet: prefs.discreet || kept() };
      },
    },
  ),
);

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  text: string;
  error: boolean;
  action?: ToastAction;
}

interface Toasts {
  items: Toast[];
  /** Open modal dialogs. They cover the page, so the messages are shown inside them. */
  dialogs: number;
  show: (text: string, error?: boolean, action?: ToastAction) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;
export const useToasts = create<Toasts>()((set) => ({
  items: [],
  dialogs: 0,
  show: (text, error = false, action) =>
    set((s) => ({
      items: [...s.items, { id: nextId++, text, error, ...(action ? { action } : {}) }].slice(-3),
    })),
  dismiss: (id) => set((s) => ({ items: s.items.filter((t) => t.id !== id) })),
}));

interface Selection {
  /** The covers are tick boxes. */
  on: boolean;
  ids: ReadonlySet<string>;
  /** The title clicked last: a range starts there. */
  anchor: string | null;
  /** Only these are shown: the ticked ones, whatever the filters say. */
  only: string[] | null;
}

export const NOT_SELECTING: Selection = {
  on: false,
  ids: new Set(),
  anchor: null,
  only: null,
};

/** Titles being chosen for subtitles. Survives opening a title or another page, not a reload. */
export const useSelection = create<Selection>()(() => NOT_SELECTING);

/** The order of the grid right now, so the detail view can step through it (J / K). */
export const useResults = create<{ ids: string[] }>()(() => ({ ids: [] }));
