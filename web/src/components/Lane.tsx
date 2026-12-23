import type { ReactNode } from 'react';
import { count } from '../lib/format';

interface Segment {
  label: string;
  value: number;
  className: string;
}

/** A segmented bar with a text legend, so no state is told by colour alone. */
export function QueueBar({ label, segments }: { label: string; segments: Segment[] }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const done = segments[0]?.value ?? 0;
  return (
    <div className="grid gap-2">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={segments.map((s) => `${s.label} ${count(s.value)}`).join(', ')}
        data-testid="queue-bar"
        className="flex h-3 gap-px overflow-hidden rounded-xs bg-surface-1"
      >
        {segments
          .filter((s) => s.value > 0)
          .map((s) => (
            <div key={s.label} className={s.className} style={{ flexGrow: s.value }} />
          ))}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm text-text-muted">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span className={`size-2.5 rounded-xs ${s.className}`} aria-hidden="true" />
            {s.label} <span className="font-mono">{count(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One kind of work on the Queue page. */
export function Lane({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mt-8 border-t border-border pt-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 font-display text-lg font-bold">{title}</h2>
        <div className="flex flex-wrap gap-2">{aside}</div>
      </div>
      {children}
    </section>
  );
}
