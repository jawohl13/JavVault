/** Making English subtitles: starting it, and what the server says about it. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { api } from '../api/client';
import type { SubtitlePrograms, SubtitleStatus } from '../api/types';
import { plural } from './format';
import { refreshLibrary, useAction, useStatus } from './hooks';
import { type ToastAction, useToasts } from './store';

/** Subtitle commands: failures become a message, and everything that shows the queue loads again. */
export function useSubtitleActions() {
  const act = useAction();
  const client = useQueryClient();
  const navigate = useNavigate();
  const show = useToasts((s) => s.show);
  const { data } = useStatus();
  const status = data?.subtitles;
  const run = (fn: () => Promise<unknown>) =>
    act(async () => {
      await fn();
      void refreshLibrary(client);
      return undefined;
    });
  const carryOn: ToastAction = { label: 'Carry on', run: () => void run(api.carryOnSubtitles) };
  return {
    run,
    /** One title goes first in line, several go behind what is waiting already. True: it worked. */
    make: async (titles: string[]): Promise<boolean> => {
      let ok = false;
      await run(async () => {
        const one = titles.length === 1;
        const { videos } = await api.makeSubtitles(titles, one);
        ok = true;
        if (!videos) show('Nothing to make: JavVault may not save subtitles there.');
        else if (status?.stopped) {
          show(`${plural(videos, 'video')} added, but the queue is stopped.`, false, carryOn);
        } else if (one) {
          const later = status?.now || status?.problem || data?.job.running;
          show(later ? 'Next in line' : 'Making subtitles…');
        } else {
          show(`${plural(videos, 'video')} added to the queue.`, false, {
            label: 'Show queue',
            run: () => navigate('/queue'),
          });
        }
      });
      return ok;
    },
  };
}

/** The programs it needs. Asked again while something is being downloaded. */
export const useSubtitlePrograms = (enabled: boolean) =>
  useQuery({
    queryKey: ['subtitle-programs'],
    queryFn: api.subtitlePrograms,
    enabled,
    staleTime: 0,
    refetchInterval: (q) => {
      const d = q.state.data?.download;
      return d && !d.error ? 1500 : false;
    },
  });

/** What is missing, in the middle of a sentence; null when all is there. */
export function missingProgram(p: SubtitlePrograms | undefined): string | null {
  if (!p) return null;
  if (!p.whisperjav) return 'WhisperJAV isn’t on this PC';
  if (p.translator === 'off') return 'Ollama isn’t running';
  if (p.translator === 'no-key') {
    return `${p.cloud.find((c) => c.id === p.provider)?.name} needs an API key`;
  }
  return p.translator === 'missing' ? 'the translator isn’t on this PC yet' : null;
}

/** Why nothing is being made while videos are waiting, or null. */
export function waitingFor(s: SubtitleStatus): string | null {
  if (!s.problem) return null;
  const why = s.problem.startsWith('Waits') ? s.problem : `Waiting: ${s.problem}`;
  return `${why} It carries on by itself.`;
}

/** Seconds until the video being worked on is done; null: not known yet. */
export function timeLeftNow({ now, speed }: SubtitleStatus): number | null {
  if (speed === null) return null;
  return now ? Math.max(0, now.seconds * speed - (now.elapsed || 0)) : 0;
}

/** Seconds of work that is waiting already; null: not known yet. */
export function queueTime(s: SubtitleStatus): number | null {
  const now = timeLeftNow(s);
  if (now === null || s.speed === null) return null;
  return Math.max(0, s.secondsLeft - (s.now?.seconds ?? 0)) * s.speed + now;
}
