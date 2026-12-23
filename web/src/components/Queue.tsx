import { ArrowClockwise, Stop, Warning } from '@phosphor-icons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type { QueueTitle } from '../api/types';
import { count, plural, progressText } from '../lib/format';
import { refreshLibrary, useAction, useEta, useStatus } from '../lib/hooks';
import { Lane, QueueBar } from './Lane';
import { LoadError } from './LoadError';
import { SubtitleQueue } from './SubtitleQueue';

const GROUP: Record<string, string> = {
  failed: 'Couldn’t get the details',
  'not-found': 'No details found',
  'cover-only': 'Only a cover found',
};

/** What is being fetched and made, what is waiting, and what went wrong. */
export function Queue() {
  const { data: status, error: noStatus, refetch: askStatus } = useStatus();
  const waiting = useQuery({ queryKey: ['queue'], queryFn: api.queue });
  const queue = waiting.data;
  const client = useQueryClient();
  const act = useAction();
  const job = status?.job;
  const scraper = status?.scraper;
  const counts = status?.counts;
  const running = !!job?.running || !!job?.external;
  const framesLeft = counts ? counts.parts - counts.framesDone - counts.framesFailed : 0;
  const eta = useEta(
    counts?.framesDone ?? 0,
    (counts?.parts ?? 0) - (counts?.framesFailed ?? 0),
    running,
  );

  const run = (fn: () => Promise<unknown>, text?: string) =>
    act(async () => {
      await fn();
      void refreshLibrary(client);
      return text;
    });

  if (!status || !queue || !counts || !job || !scraper) {
    const error = (!status && noStatus) || (!queue && waiting.error);
    return (
      <main className="flex-1 px-6 pt-5">
        <title>Queue</title>
        <h1 className="m-0 font-display text-2xl font-extrabold">Queue</h1>
        {error ? (
          <LoadError
            error={error}
            onRetry={() => {
              void askStatus();
              void waiting.refetch();
            }}
          />
        ) : (
          <p className="text-text-muted">Loading…</p>
        )}
      </main>
    );
  }

  const byStatus = (s: string) => queue.problems.filter((t) => t.status === s);
  const complete = counts.titles - queue.waiting.length - queue.problems.length;
  const groups = ['failed', 'not-found', 'cover-only']
    .map((s) => ({ status: s, titles: byStatus(s) }))
    .filter((g) => g.titles.length);
  const titleRow = (t: QueueTitle, actions: ReactNode) => (
    <li
      key={t.id}
      className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2"
    >
      <Link className="btn-text font-mono" to={`/title/${encodeURIComponent(t.id)}`}>
        {t.name}
      </Link>
      <span className="min-w-0 flex-1 text-sm break-words text-text-muted">{t.error}</span>
      {actions}
    </li>
  );

  return (
    <main className="relative min-w-0 flex-1 overflow-y-auto px-6 pt-5 pb-16">
      <title>Queue</title>
      <h1 className="m-0 font-display text-2xl font-extrabold">Queue</h1>
      {/* What is going on, for screen readers: only when it changes, not every count. */}
      <p className="sr-only" aria-live="polite">
        {[
          running && (job.external ? 'An update is running in another window.' : job.step),
          scraper.queue.length ? 'Getting details.' : null,
        ]
          .filter(Boolean)
          .join(' ')}
      </p>

      {running && (
        <section className="mt-5 grid max-w-200 grid-cols-1 gap-2 rounded-lg bg-surface-1 p-4">
          <p className="m-0 font-medium">
            {job.external
              ? 'An update is running in another window.'
              : job.stopping
                ? 'Stopping after this one…'
                : (job.step ?? 'Starting…')}
          </p>
          {job.running && job.current && (
            <p className="m-0 font-mono text-sm break-words text-text-muted">
              {job.current} · {progressText(job)}
            </p>
          )}
          {job.running && (
            <button
              type="button"
              className="btn justify-self-start"
              disabled={job.stopping}
              onClick={() => run(api.stopJob)}
            >
              <Stop size={18} aria-hidden /> Stop
            </button>
          )}
        </section>
      )}

      {status.subtitles && <SubtitleQueue />}

      <Lane
        title="Details and covers"
        aside={
          queue.waiting.length > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() => run(() => api.scrapeAll('pending'), 'Getting the details')}
            >
              <ArrowClockwise size={18} aria-hidden /> Get details for{' '}
              {plural(queue.waiting.length, 'title')}
            </button>
          )
        }
      >
        <p className="mt-0 mb-2 text-text-muted">
          {count(complete)} of {plural(counts.titles, 'title')} have full details.
        </p>
        <QueueBar
          label="Details"
          segments={[
            { label: 'Complete', value: complete, className: 'bg-success' },
            { label: 'Cover only', value: byStatus('cover-only').length, className: 'bg-info' },
            { label: 'Not found', value: byStatus('not-found').length, className: 'bg-accent' },
            { label: 'Failed', value: byStatus('failed').length, className: 'bg-danger' },
            { label: 'Waiting', value: queue.waiting.length, className: 'bg-border-strong' },
          ]}
        />
        {scraper.queue.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <p className="m-0">
              Getting details for <span className="font-mono">{scraper.queue[0]}</span>
              {scraper.queue.length > 1 && ` and ${count(scraper.queue.length - 1)} more`}…
            </p>
            <button type="button" className="btn" onClick={() => run(api.stopScraper)}>
              <Stop size={18} aria-hidden /> Stop
            </button>
          </div>
        )}
        {scraper.error && (
          <p role="alert" className="mt-4 mb-0 flex gap-2 text-danger">
            <Warning size={20} className="mt-0.5 shrink-0" aria-hidden />
            {scraper.error}
          </p>
        )}
        {groups.map((g) => (
          <details key={g.status} className="mt-4" open>
            <summary className="font-medium">
              {GROUP[g.status]} ({count(g.titles.length)})
            </summary>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn"
                onClick={() => run(() => api.scrapeAll(g.status), 'Trying again')}
              >
                <ArrowClockwise size={18} aria-hidden /> Try all again
              </button>
              {g.status !== 'failed' && (
                <Link className="btn" to="/review">
                  Fix their IDs in Issues
                </Link>
              )}
            </div>
            <ul className="m-0 mt-2 list-none p-0">
              {g.titles.map((t) =>
                titleRow(
                  t,
                  <button
                    type="button"
                    className="btn-text text-sm"
                    onClick={() => run(() => api.scrape(t.id))}
                  >
                    Try again<span className="sr-only"> for {t.name}</span>
                  </button>,
                ),
              )}
            </ul>
          </details>
        ))}
        {queue.waiting.length > 0 && (
          <p className="mt-4 mb-0 text-sm text-text-muted">
            Waiting:{' '}
            {queue.waiting
              .slice(0, 12)
              .map((t) => t.name)
              .join(' · ')}
            {queue.waiting.length > 12 && ' · …'}
          </p>
        )}
      </Lane>

      <Lane
        title="Preview pictures"
        aside={
          <>
            <button
              type="button"
              className="btn"
              disabled={running || framesLeft === 0}
              onClick={() => run(() => api.makeAllFrames(false), 'Making the missing previews')}
            >
              Make the missing ones
            </button>
            {counts.framesFailed > 0 && (
              <button
                type="button"
                className="btn"
                disabled={running}
                onClick={() => run(() => api.makeAllFrames(true), 'Trying the failed ones again')}
              >
                <ArrowClockwise size={18} aria-hidden /> Try failed ones again
              </button>
            )}
          </>
        }
      >
        <p className="mt-0 mb-2 text-text-muted">
          {count(counts.framesDone)} of {plural(counts.parts, 'video')} have previews
          {running && eta && ` · ${eta}`}
          {running && !job.running && ' (being made in another window)'}.
        </p>
        <QueueBar
          label="Preview pictures"
          segments={[
            { label: 'Done', value: counts.framesDone, className: 'bg-success' },
            { label: 'Failed', value: counts.framesFailed, className: 'bg-danger' },
            { label: 'Waiting', value: Math.max(0, framesLeft), className: 'bg-border-strong' },
          ]}
        />
        {queue.previewsNext.length > 0 && (
          <p className="mt-4 mb-0 text-sm text-text-muted">
            Up next: {queue.previewsNext.map((p) => `${p.name} part ${p.part}`).join(' · ')}
          </p>
        )}
        {queue.previewsFailed.length > 0 && (
          <details className="mt-4">
            <summary className="font-medium">
              Couldn’t read ({count(queue.previewsFailed.length)})
            </summary>
            <ul className="m-0 mt-2 list-none p-0">
              {queue.previewsFailed.map((p) => (
                <li
                  key={p.file}
                  className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border py-2 text-sm"
                >
                  <Link className="btn-text font-mono" to={`/title/${encodeURIComponent(p.id)}`}>
                    {p.name} part {p.part}
                  </Link>
                  <span className="min-w-0 flex-1 font-mono break-words text-text-muted">
                    {p.error}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Lane>
    </main>
  );
}
