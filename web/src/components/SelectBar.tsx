import { type RefObject, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { SubtitleStatus, TitleCard } from '../api/types';
import { count, estimate, plural, runtime } from '../lib/format';
import { canTick, selectionSums } from '../lib/library';
import { useSelection } from '../lib/store';
import { missingProgram, queueTime, useSubtitlePrograms } from '../lib/subtitles';

interface Props {
  /** Every title in the library, and those on screen. */
  all: TitleCard[];
  results: TitleCard[];
  status: SubtitleStatus;
  /** "Select all" gets the focus when a button here disappears. */
  selectAll: RefObject<HTMLInputElement | null>;
  onMake: (titles: TitleCard[]) => void;
  onCancel: () => void;
}

/** Under the library while titles are being chosen: what is ticked, and the button that starts it. */
export function SelectBar({ all, results, status, selectAll, onMake, onCancel }: Props) {
  const { ids, only } = useSelection();
  const { data: programs } = useSubtitlePrograms(true);
  const { ticked, videos, seconds, kept, again } = selectionSums(all, ids);
  const n = ticked.length;

  const here = results.filter(canTick);
  const ticks = here.filter((t) => ids.has(t.id)).length;
  const hidden = n - ticks;
  const everyone = here.length > 0 && ticks === here.length;
  const some = ticks > 0 && !everyone;
  const box = useRef<HTMLInputElement>(null);
  useImperativeHandle<HTMLInputElement | null, HTMLInputElement | null>(
    selectAll,
    () => box.current,
    [],
  );
  useEffect(() => {
    if (box.current) box.current.indeterminate = some;
  }, [some]);
  const toggleAll = () => {
    const next = new Set(ids);
    for (const t of here) {
      if (everyone) next.delete(t.id);
      else next.add(t.id);
    }
    useSelection.setState({ ids: next });
  };

  const queue = queueTime(status);
  const time = status.speed === null ? null : `about ${estimate(seconds * status.speed)}`;
  const missing = missingProgram(programs);
  // Nothing could be saved anywhere: no folder is allowed yet.
  const nowhere = !all.some((t) => t.subsAllowed);
  const refused = results.filter((t) => !t.subsAllowed).length;
  const settings = (
    <Link to="/settings#subtitles" className="btn-text">
      Settings
    </Link>
  );

  // Read out a moment after the last change, not after every tick.
  const summary = nowhere
    ? ''
    : n
      ? `${plural(n, 'title')}, ${plural(videos, 'video')}${time ? `, ${time}` : ''}.`
      : 'Choosing titles. Space ticks a title, Escape stops.';
  const [said, setSaid] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSaid(summary), 500);
    return () => clearTimeout(timer);
  }, [summary]);

  return (
    <section
      aria-label="Chosen titles"
      data-testid="select-bar"
      className="flex min-h-20 shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-t border-border-strong bg-surface-1 px-6 py-3"
    >
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      <label
        className={`flex min-h-8 items-center gap-2.5 whitespace-nowrap ${here.length ? 'cursor-pointer' : 'text-text-muted'}`}
      >
        <input
          ref={box}
          type="checkbox"
          className="size-4 accent-accent"
          checked={everyone}
          disabled={!here.length}
          onChange={toggleAll}
        />
        Select all {count(here.length)}
      </label>
      <div className="min-w-0 flex-1 basis-100 border-l border-border-strong pl-5">
        {nowhere ? (
          <p className="m-0">First choose where JavVault may save subtitles. {settings}</p>
        ) : (
          <p className="m-0">
            {n ? (
              <>
                <b>{plural(n, 'title')}</b> · {plural(videos, 'video')} · {runtime(seconds)}
              </>
            ) : (
              'Click the covers of the titles you want.'
            )}
          </p>
        )}
        <p className="m-0 flex flex-wrap items-baseline gap-x-1.5 text-sm text-text-muted">
          {n > 0 &&
            (time ? (
              <span>
                Takes {time}
                {!!queue && `, after about ${estimate(queue)} for the queue`}.
              </span>
            ) : (
              <span>How long it takes is known after the first video.</span>
            ))}
          {kept > 0 && (
            <span>
              {plural(kept, 'video')} {kept === 1 ? 'has' : 'have'} English already.
            </span>
          )}
          {again > 0 && (
            <span>
              Replaces the English subtitles of {plural(again, 'video')}. JavVault keeps a copy.
            </span>
          )}
          {hidden > 0 && !only && (
            <span>
              {count(hidden)} of them {hidden === 1 ? 'isn’t' : 'aren’t'} shown.{' '}
              <button
                type="button"
                className="btn-text"
                onClick={() => {
                  useSelection.setState({ only: ticked.map((t) => t.id) });
                  box.current?.focus();
                }}
              >
                Show all {count(n)} ticked
              </button>
            </span>
          )}
          {refused > 0 && !nowhere && (
            <span>
              {plural(refused, 'title')} {refused === 1 ? 'is' : 'are'} in a folder where JavVault
              may not save subtitles. {settings}
            </span>
          )}
          {missing ? (
            <span>
              These will wait: {missing}. {settings}
            </span>
          ) : (
            status.stopped && <span>These will wait: the queue is stopped.</span>
          )}
        </p>
      </div>
      <div className="ml-auto flex items-center gap-3">
        {n > 0 && (
          <button
            type="button"
            className="btn-text text-sm"
            onClick={() => {
              useSelection.setState({ ids: new Set(), anchor: null });
              selectAll.current?.focus();
            }}
          >
            Clear
          </button>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={!n || nowhere}
          onClick={() => onMake(ticked)}
        >
          {n ? `Make ${plural(videos, 'subtitle')}` : 'Make subtitles'}
        </button>
      </div>
    </section>
  );
}
