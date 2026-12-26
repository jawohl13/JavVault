import {
  ArrowClockwise,
  CaretRight,
  CheckCircle,
  CircleNotch,
  Play,
  Plus,
  Stop,
  WarningCircle,
} from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type { SubtitleItem, SubtitleList, SubtitleWork } from '../api/types';
import { count, estimate, plural, runtime } from '../lib/format';
import { NOT_SELECTING, useSelection } from '../lib/store';
import { queueTime, useSubtitleActions, waitingFor } from '../lib/subtitles';
import { Lane, QueueBar } from './Lane';
import { LoadError } from './LoadError';
import { ProgressBar } from './UpdatePanel';

/** Titles listed before "Show all". */
const FEW = 12;

function TitleLink({
  item: i,
  part = false,
}: {
  item: SubtitleItem | SubtitleWork;
  part?: boolean;
}) {
  const name = `${i.name}${part && i.parts > 1 ? ` part ${i.part}` : ''}`;
  return i.title ? (
    <Link className="btn-text font-mono break-all" to={`/title/${encodeURIComponent(i.title)}`}>
      {name}
    </Link>
  ) : (
    <span className="font-mono break-all">{name}</span>
  );
}

function Row({ children }: { children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2">
      {children}
    </li>
  );
}

function Group({
  title,
  n,
  open = false,
  children,
}: {
  title: ReactNode;
  n: number;
  open?: boolean;
  children: ReactNode;
}) {
  if (!n) return null;
  return (
    <details className="mt-4" open={open}>
      <summary className="font-medium">
        {title} ({count(n)})
      </summary>
      {children}
    </details>
  );
}

/** The video being worked on, with its two steps. */
function Work({ now }: { now: SubtitleWork }) {
  const translating = now.step !== 'transcribing';
  const busy = <CircleNotch size={18} aria-hidden className="animate-spin" />;
  const step = 'flex items-center gap-1.5';
  return (
    <div
      data-testid="subtitle-work"
      className="mt-4 grid max-w-200 grid-cols-1 gap-2.5 rounded-lg bg-surface-1 p-4"
    >
      <p className="m-0">
        <TitleLink item={now} />
        <span className="ml-2 text-text-muted">
          {[
            now.parts > 1 && `part ${now.part} of ${now.parts}`,
            now.seconds > 0 && runtime(now.seconds),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </p>
      <ol className="m-0 flex list-none flex-wrap items-center gap-2 p-0 text-sm">
        <li className={`${step} ${translating ? 'text-text-muted' : 'font-bold text-accent-text'}`}>
          {translating ? <CheckCircle size={18} aria-hidden className="text-success" /> : busy}
          Transcribing
          {translating && <span className="sr-only">, done</span>}
        </li>
        <CaretRight size={14} aria-hidden className="text-text-muted" />
        <li className={`${step} ${translating ? 'font-bold text-accent-text' : 'text-text-muted'}`}>
          {translating && busy}
          Translating
        </li>
      </ol>
      <ProgressBar
        done={translating ? now.done : 0}
        total={translating ? now.total : 0}
        label={translating ? 'Translating' : 'Transcribing'}
      />
      {translating && now.total > 0 && (
        <p className="m-0 font-mono text-sm text-text-muted">
          {count(now.done)} / {plural(now.total, 'line')}
        </p>
      )}
    </div>
  );
}

/** One line about the whole queue. */
function headline(d: SubtitleList): string {
  const { waiting, done, look, skipped } = d.counts;
  const are = `${plural(waiting, 'video')} ${waiting === 1 ? 'is' : 'are'} waiting.`;
  if (!d.enabled && waiting) {
    return `Off. ${plural(waiting, 'video')} ${waiting === 1 ? 'stays' : 'stay'} in the queue.`;
  }
  if (d.stopped && waiting) return `${d.problem ?? 'Stopped.'} ${are}`;
  const why = waitingFor(d);
  if (why && waiting) return why;
  if (waiting) {
    const total = plural(waiting + done + look + skipped, 'video');
    const left = queueTime(d);
    return left === null
      ? `${count(done)} of ${total} done. The time left is known after ${d.now ? 'this' : 'the next'} video.`
      : `${count(done)} of ${total} done · about ${estimate(left)} left.`;
  }
  if (!done && !look && !skipped) return 'Nothing in the queue.';
  return [
    'Finished.',
    done && `${plural(done, 'video')} ${done === 1 ? 'has' : 'have'} new English subtitles.`,
    look && `${count(look)} ${look === 1 ? 'needs' : 'need'} a look.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Queue page: the videos that get English subtitles, one at a time. */
export function SubtitleQueue() {
  const { data, error, refetch } = useQuery({
    queryKey: ['subtitles'],
    queryFn: api.subtitles,
    refetchInterval: (q) => (q.state.data?.now ? 2000 : 5000),
  });
  const { run: send } = useSubtitleActions();
  // A button that was pressed can disappear with its row: the keyboard goes back to the top.
  const top = useRef<HTMLParagraphElement>(null);
  const pressed = useRef(false);
  const run = (fn: () => Promise<unknown>) => {
    pressed.current = true;
    void send(fn);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks again when the list changed
  useEffect(() => {
    const gone = pressed.current && document.activeElement === document.body;
    pressed.current = false;
    if (gone) top.current?.focus({ preventScroll: true });
  }, [data]);
  const [all, setAll] = useState(false);
  if (!data && error) {
    return (
      <Lane title="English subtitles">
        <LoadError error={error} onRetry={() => void refetch()} />
      </Lane>
    );
  }
  if (!data || (!data.enabled && !data.items.length)) return null;

  const { now, counts, items, enabled, stopped } = data;
  const of = (state: SubtitleItem['state']) =>
    items.filter((i) => i.state === state && i.id !== now?.id);
  const look = of('look');
  const done = of('done');
  const skipped = of('skipped');
  // One line per title.
  const titles = new Map<string, SubtitleItem[]>();
  for (const i of of('waiting')) {
    const key = i.title ?? `file ${i.id}`;
    titles.set(key, [...(titles.get(key) ?? []), i]);
  }
  const waiting = [...titles.values()].flatMap((videos) =>
    videos[0] ? [{ first: videos[0], videos }] : [],
  );
  const listed = all ? waiting : waiting.slice(0, FEW);
  const text = headline(data);
  const noted = done.filter((i) => i.reason).length;

  return (
    <Lane
      title="English subtitles"
      aside={
        <>
          {enabled && (
            <Link
              to="/"
              className="btn no-underline"
              onClick={() => {
                // Titles that were ticked before stay ticked.
                if (useSelection.getState().on) return;
                useSelection.setState({ ...NOT_SELECTING, on: true });
              }}
            >
              <Plus size={18} aria-hidden /> Choose titles
            </Link>
          )}
          {enabled && counts.waiting > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() => run(stopped ? api.carryOnSubtitles : api.stopSubtitles)}
            >
              {stopped ? <Play size={18} aria-hidden /> : <Stop size={18} aria-hidden />}
              {stopped ? 'Carry on' : 'Stop'}
            </button>
          )}
          {items.length > 0 && (stopped || !enabled || !counts.waiting) && (
            <button type="button" className="btn" onClick={() => run(() => api.removeSubtitles())}>
              Clear the list
            </button>
          )}
        </>
      }
    >
      <p ref={top} tabIndex={-1} className="mt-0 mb-2 text-text-muted outline-none">
        {text}{' '}
        {!enabled && (
          <Link to="/settings#subtitles" className="btn-text">
            Settings
          </Link>
        )}
      </p>
      {/* Only when something changes that matters, not every video or line. */}
      <p className="sr-only" aria-live="polite">
        {now ? 'Making English subtitles.' : counts.waiting || items.length ? text : ''}
        {look.length > 0 && ` ${count(look.length)} to look at.`}
      </p>
      {items.length > 0 && (
        <QueueBar
          label="English subtitles"
          segments={[
            { label: 'Done', value: counts.done, className: 'bg-success' },
            { label: 'Needs a look', value: counts.look, className: 'bg-danger' },
            { label: 'Skipped', value: counts.skipped, className: 'bg-info' },
            { label: 'Working on', value: now ? 1 : 0, className: 'bg-accent' },
            {
              label: 'Waiting',
              value: Math.max(0, counts.waiting - (now ? 1 : 0)),
              className: 'bg-border-strong',
            },
          ]}
        />
      )}
      {now && <Work now={now} />}

      <Group
        open
        n={look.length}
        title={
          <span className="inline-flex items-center gap-2 text-danger">
            <WarningCircle size={18} aria-hidden /> Needs a look
          </span>
        }
      >
        {look.length > 1 && (
          <button
            type="button"
            className="btn mt-2"
            onClick={() => run(() => api.retrySubtitles())}
          >
            <ArrowClockwise size={18} aria-hidden /> Try all again
          </button>
        )}
        <ul className="m-0 mt-2 list-none p-0">
          {look.map((i) => (
            <Row key={i.id}>
              <TitleLink item={i} part />
              <span className="min-w-0 flex-1 basis-60 text-sm break-words text-text-muted">
                {i.reason}
              </span>
              <button
                type="button"
                className="btn-text text-sm"
                onClick={() => run(() => api.retrySubtitles([i.id]))}
              >
                Try again
                <span className="sr-only">
                  {' '}
                  for {i.name} part {i.part}
                </span>
              </button>
              <button
                type="button"
                className="btn-text text-sm"
                onClick={() => run(() => api.removeSubtitles([i.id]))}
              >
                Remove
                <span className="sr-only">
                  {' '}
                  {i.name} part {i.part}
                </span>
              </button>
            </Row>
          ))}
        </ul>
      </Group>

      <Group open title="Waiting" n={Math.max(0, counts.waiting - (now ? 1 : 0))}>
        <ul className="m-0 mt-2 list-none p-0">
          {listed.map(({ first, videos }) => (
            <Row key={first.id}>
              <TitleLink item={first} />
              <span className="min-w-0 flex-1 text-sm text-text-muted">
                {plural(videos.length, 'video')}
                {data.speed !== null &&
                  ` · about ${estimate(videos.reduce((s, v) => s + v.seconds, 0) * data.speed)}`}
              </span>
              <button
                type="button"
                className="btn-text text-sm"
                onClick={() => run(() => api.removeSubtitles(videos.map((v) => v.id)))}
              >
                Remove<span className="sr-only"> {first.name}</span>
              </button>
            </Row>
          ))}
        </ul>
        {waiting.length > listed.length && (
          <button type="button" className="btn-text mt-2 text-sm" onClick={() => setAll(true)}>
            Show all {plural(waiting.length, 'title')}
          </button>
        )}
      </Group>

      <Group title={noted ? `Done, ${count(noted)} with a note` : 'Done'} n={done.length}>
        <ul className="m-0 mt-2 list-none p-0">
          {done.map((i) => (
            <Row key={i.id}>
              <TitleLink item={i} part />
              <span className="min-w-0 flex-1 text-sm break-words text-text-muted">{i.reason}</span>
            </Row>
          ))}
        </ul>
      </Group>
      <Group title="Skipped" n={skipped.length}>
        <ul className="m-0 mt-2 list-none p-0">
          {skipped.map((i) => (
            <Row key={i.id}>
              <TitleLink item={i} part />
              <span className="min-w-0 flex-1 text-sm break-words text-text-muted">{i.reason}</span>
            </Row>
          ))}
        </ul>
      </Group>
    </Lane>
  );
}
