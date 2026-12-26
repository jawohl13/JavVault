import { ArrowsClockwise, Stop, Warning } from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { count, estimate, progressText } from '../lib/format';
import { useAction, useStatus } from '../lib/hooks';
import { timeLeftNow } from '../lib/subtitles';

/** Without a total it moves back and forth: busy, but nobody knows for how long. */
export function ProgressBar({
  done,
  total,
  label,
}: {
  done: number;
  total: number;
  label: string;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      {...(total ? { 'aria-valuenow': done, 'aria-valuemin': 0, 'aria-valuemax': total } : {})}
      className="h-2 overflow-hidden rounded-xs bg-surface-1"
    >
      <div
        className={`h-full bg-accent ${total ? 'transition-[width] duration-200' : 'w-1/4 animate-seek'}`}
        style={total ? { width: `${(done / total) * 100}%` } : undefined}
      />
    </div>
  );
}

export function UpdatePanel() {
  const { data: status } = useStatus();
  const act = useAction();
  const client = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  if (!status) return <p className="m-0">Loading…</p>;

  const { job, counts } = status;
  const run = (fn: () => Promise<unknown>) =>
    act(async () => {
      await fn();
      await client.invalidateQueries({ queryKey: ['status'] });
      return undefined;
    });
  const left = counts.parts - counts.framesDone - counts.framesFailed;
  const { refused, warnings } = job;
  const making = status.subtitles?.now;
  const makingLeft = status.subtitles ? timeLeftNow(status.subtitles) : null;

  return (
    <>
      <h2 className="m-0 font-display text-lg font-bold">Update library</h2>
      {job.running ? (
        <div className="mt-3 grid grid-cols-1 gap-3">
          <p className="m-0 font-medium">
            {job.stopping ? 'Stopping after this one…' : (job.step ?? 'Starting…')}
          </p>
          <ProgressBar done={job.done} total={job.total} label={job.step ?? 'Progress'} />
          {(job.total > 0 || job.done > 0) && (
            <p className="m-0 flex justify-between gap-4 font-mono text-sm text-text-muted">
              <span className="min-w-0 truncate">{job.current}</span>
              <span className="shrink-0">{progressText(job)}</span>
            </p>
          )}
          <button
            type="button"
            className="btn"
            disabled={job.stopping}
            onClick={() => run(api.stopJob)}
          >
            <Stop size={18} aria-hidden /> Stop
          </button>
          <p className="m-0 text-sm text-text-muted">
            You can stop at any time. The next update carries on from there.
          </p>
        </div>
      ) : job.external ? (
        <div className="mt-3 grid gap-3">
          <p className="m-0">An update is running in another window.</p>
          <ProgressBar done={counts.framesDone} total={counts.parts} label="Previews" />
          <p className="m-0 font-mono text-sm text-text-muted">
            Previews {count(counts.framesDone)} / {count(counts.parts)}
          </p>
        </div>
      ) : (
        <div className="mt-2 grid gap-3">
          <p className="m-0 text-text-muted">
            Finds new, moved and removed titles, then gets details, covers and previews for whatever
            is new.
          </p>
          {left > 0 && <p className="m-0">{count(left)} videos still need previews.</p>}
          {job.error && (
            <p role="alert" className="m-0 text-danger">
              {job.error}
            </p>
          )}
          {job.summary && <p className="m-0 text-success">{job.summary}</p>}
          {making && (
            <p className="m-0 text-sm text-text-muted">
              Subtitles are being made. The update starts after this video
              {makingLeft !== null && `, within about ${estimate(makingLeft)}`}.
            </p>
          )}
          <button
            type="button"
            className="btn-primary"
            onClick={() => run(() => api.startUpdate())}
          >
            <ArrowsClockwise size={18} aria-hidden /> Update now
          </button>
        </div>
      )}
      {refused && !job.running && (
        <div className="mt-4 grid gap-2 border-t border-border pt-4">
          <p className="m-0 flex gap-2">
            <Warning size={20} className="mt-0.5 shrink-0 text-accent-text" aria-hidden />
            {refused}
          </p>
          <button
            type="button"
            className="btn"
            onClick={(e) => {
              // The second half of a double click: nobody has read the question yet.
              if (e.detail > 1) return;
              if (confirming) void run(() => api.startUpdate(true));
              setConfirming(!confirming);
            }}
          >
            {confirming ? 'Yes, they really are gone' : 'Remove the missing titles'}
          </button>
        </div>
      )}
      {warnings.length > 0 && (
        <details className="mt-4 border-t border-border pt-3 text-sm">
          <summary>
            {warnings.length} {warnings.length === 1 ? 'note' : 'notes'}
          </summary>
          <ul className="m-0 mt-2 max-h-40 overflow-auto pl-4 text-text-muted">
            {warnings.map((w) => (
              <li key={w} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
