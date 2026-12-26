import { CircleNotch, ListChecks, Subtitles, WarningCircle } from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type { TitleDetail } from '../api/types';
import { estimate } from '../lib/format';
import { useStatus } from '../lib/hooks';
import { useSubtitleActions, waitingFor } from '../lib/subtitles';

/** "part 2", "parts 2 and 3", "parts 1, 2 and 4" */
function partNames(numbers: number[]): string {
  const last = numbers.at(-1);
  if (numbers.length < 2) return `part ${last}`;
  return `parts ${numbers.slice(0, -1).join(', ')} and ${last}`;
}

/**
 * The buttons of a title (`children`), then the one that makes its English subtitles, and a line
 * below that says what is missing or going on. Only the buttons while the feature is off.
 */
export function TitleSubtitles({
  title: t,
  children,
}: {
  title: TitleDetail | undefined;
  children: ReactNode;
}) {
  const status = useStatus().data?.subtitles;
  const { make } = useSubtitleActions();
  const { data: queue } = useQuery({
    queryKey: ['subtitles'],
    queryFn: api.subtitles,
    enabled: !!status?.enabled && t?.subs === 'look',
  });
  const [waited, setWaited] = useState(false);
  if (t?.subs === 'waiting' && !waited) setWaited(true);

  // The button makes place for a link: the keyboard goes along.
  const link = useRef<HTMLAnchorElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (t?.subs !== 'waiting' || !pressed.current) return;
    pressed.current = false;
    if (document.activeElement === document.body) link.current?.focus();
  }, [t?.subs]);

  let button: ReactNode = null;
  let line: ReactNode = null;
  if (t && status?.enabled) {
    const { now } = status;
    if (t.subs === 'waiting') {
      const mine = now?.title === t.id ? now : null;
      button = (
        <Link ref={link} to="/queue" className="btn h-12 no-underline">
          {mine ? (
            <>
              <CircleNotch size={18} aria-hidden className="animate-spin" /> Making subtitles
              {mine.parts > 1 && `, part ${mine.part}`}
            </>
          ) : (
            <>
              <ListChecks size={18} aria-hidden /> Subtitles: waiting
            </>
          )}
        </Link>
      );
      line = status.stopped ? 'The queue is stopped.' : waitingFor(status);
    } else if (t.noEnglish === 0) {
      if (waited) line = 'English subtitles made.';
    } else if (!t.subsAllowed) {
      line = (
        <>
          JavVault may not save English subtitles in this folder yet.{' '}
          <Link to="/settings#subtitles" className="btn-text">
            Allow it in Settings
          </Link>
        </>
      );
    } else {
      const again = t.subs === 'look';
      button = (
        <button
          type="button"
          className="btn h-12"
          onClick={() => {
            pressed.current = true;
            void make([t.id]);
          }}
        >
          <Subtitles size={18} aria-hidden />
          {again ? 'Try the subtitles again' : 'Make English subtitles'}
        </button>
      );
      const missing = t.files.flatMap((f, i) => (f.english ? [] : [i + 1]));
      const time =
        status.speed === null
          ? ''
          : ` Making them takes about ${estimate(t.noEnglishSeconds * status.speed)}.`;
      if (again) {
        const problems = queue?.items.filter((i) => i.title === t.id && i.state === 'look') ?? [];
        line = problems.map((i) => (
          <span key={i.id} className="flex items-start gap-2">
            <WarningCircle size={18} aria-hidden className="mt-0.5 shrink-0 text-danger" />
            <span>
              {i.parts > 1 && `Part ${i.part}: `}
              {i.reason}
            </span>
          </span>
        ));
      } else if (missing.length === t.files.length) {
        line = `There are no English subtitles yet.${time}`;
      } else line = `English subtitles are missing for ${partNames(missing)}.${time}`;
    }
  }

  return (
    <>
      <div className="mt-6 flex flex-wrap gap-2">
        {children}
        {button}
      </div>
      <div className="text-sm text-text-muted" aria-live="polite" data-testid="title-subtitles">
        {line && <div className="mt-2.5">{line}</div>}
      </div>
    </>
  );
}
