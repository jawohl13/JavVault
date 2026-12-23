import { type ReactNode, useState } from 'react';

/** One card with a heading. Its children are the rows of the card. */
export function Section({
  title,
  id,
  intro,
  children,
}: {
  title: string;
  id: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="mt-10 first:mt-0">
      {/* Gets the focus when a link leads here. */}
      <h2 tabIndex={-1} className="m-0 font-display text-lg font-bold outline-none">
        {title}
      </h2>
      <p className="mt-1 mb-3 text-sm text-text-muted">{intro}</p>
      <div className="card">{children}</div>
    </section>
  );
}

/** One setting: what it is on the left, its control on the right when there is room. */
export function Setting({
  label,
  help,
  htmlFor,
  children,
}: {
  label: string;
  help?: ReactNode;
  /** The control `label` belongs to. Without it the control has a name of its own. */
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="setting setting-side">
      <div className="min-w-0">
        {htmlFor ? (
          <label className="font-medium" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <p className="m-0 font-medium" aria-hidden="true">
            {label}
          </p>
        )}
        {help && <p className="setting-help">{help}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function SwitchSetting({
  label,
  help,
  checked,
  busy,
  testId,
  onChange,
}: {
  label: string;
  help?: string;
  checked: boolean;
  busy?: boolean;
  testId?: string | undefined;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="setting cursor-pointer grid-cols-[auto_1fr] gap-x-3">
      <input
        type="checkbox"
        data-testid={testId}
        className="mt-1 size-4 accent-accent"
        checked={checked}
        aria-busy={busy}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="min-w-0">
        <span className="font-medium">{label}</span>{' '}
        {help && <span className="setting-help block">{help}</span>}
      </span>
    </label>
  );
}

/** Something that is rarely needed, folded away. The summary says what it is set to. */
export function More({
  summary,
  startOpen = false,
  children,
}: {
  summary: string;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <details
      className="px-4 text-sm sm:px-5"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="min-h-11 cursor-pointer content-center">{summary}</summary>
      <div className="grid gap-3 pt-1 pb-4">{children}</div>
    </details>
  );
}
