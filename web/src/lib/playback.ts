import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { PartDetail } from '../api/types';
import { clock, resolution } from './format';
import { refreshLibrary, useAction } from './hooks';

/** Saves a file through the browser, which opens it itself when the user chose "always open". */
function download(url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  a.click();
}

/** Play / open-folder / copy actions for one title, with a toast for each result. */
export function useTitleActions(id: string) {
  const act = useAction();
  const client = useQueryClient();
  return {
    play: (index: number | 'all', start?: number) =>
      act(async () => {
        const r = await api.play(id, index, start);
        if (r.playlist) {
          download(r.playlist);
          const from = start ? ` Only VLC starts at ${clock(start)}.` : '';
          return `Open the downloaded playlist to watch in your player.${from}`;
        }
        const what = index === 'all' ? 'all parts' : `part ${index + 1}`;
        const at = start && r.startApplied ? ` at ${clock(start)}` : '';
        return `Opening ${what}${at} in ${r.player}`;
      }),
    reveal: () =>
      act(async () => {
        await api.reveal(id);
        return undefined;
      }),
    makeFrames: () =>
      act(async () => {
        await api.makeFrames(id);
        return 'Making the preview pictures';
      }),
    /** A preview picture as the cover (null: back to the default one). */
    setCover: (pick: { part: string; frame: number } | null) =>
      act(async () => {
        await api.setCover(id, pick);
        void refreshLibrary(client);
        return pick ? 'Cover changed' : 'Back to the default picture';
      }),
    /** The user's own answer to "is this VR?" (null: decide automatically). */
    setVr: (choice: 'vr' | 'nonvr' | null) =>
      act(async () => {
        const r = await api.setVr(id, choice);
        void refreshLibrary(client);
        return `Shown as ${r.vr ? 'VR' : 'Standard'}`;
      }),
    /** Gets the title's details and cover again. */
    scrape: () =>
      act(async () => {
        await api.scrape(id);
        void client.invalidateQueries({ queryKey: ['status'] });
        return 'Getting its details…';
      }),
    copy: (text: string) =>
      act(async () => {
        await navigator.clipboard.writeText(text);
        return `Copied ${text}`;
      }),
  };
}

const LAYOUT: Record<string, string> = { sbs: 'Side by side', ou: 'Over-under', flat: 'Flat' };
const CODEC: Record<string, string> = { hevc: 'HEVC', h264: 'H.264', av1: 'AV1', wmv3: 'WMV' };

/** Short facts about one video file, for badges. */
export function partFacts(p: PartDetail): string[] {
  return [
    p.width ? resolution(p.width) : null,
    p.fps ? `${Math.round(p.fps)} fps` : null,
    p.vcodec ? (CODEC[p.vcodec] ?? p.vcodec.toUpperCase()) : null,
    p.layout ? (LAYOUT[p.layout] ?? null) : null,
  ].filter((x): x is string => !!x);
}
