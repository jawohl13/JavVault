import { X } from '@phosphor-icons/react';
import { type ReactNode, useRef } from 'react';
import { Toasts } from '../components/Toasts';
import { useModal } from '../lib/hooks';

/** A panel over the page: from the bottom on a phone, in the middle on a tablet. */
export function Panel({
  title,
  testId,
  full = false,
  onClose,
  children,
  footer,
}: {
  title: string;
  testId: string;
  /** Fills the screen of a phone. */
  full?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useModal(dialog);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes a dialog already
    <dialog
      ref={dialog}
      aria-label={title}
      data-testid={testId}
      className={`panel ${full ? 'panel-full' : ''}`}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current.close();
      }}
    >
      <div className="flex max-h-[inherit] flex-col">
        <div className="flex min-h-14 shrink-0 items-center justify-between gap-3 pr-2 pl-4">
          <h2 className="m-0 font-display text-lg font-bold">{title}</h2>
          <button
            type="button"
            className="grid size-12 place-items-center rounded-md text-text-muted"
            aria-label="Close"
            onClick={() => dialog.current?.close()}
          >
            <X size={20} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
          {children}
        </div>
        {footer && <div className="shrink-0 border-t border-border p-3">{footer}</div>}
      </div>
      <Toasts />
    </dialog>
  );
}

/** One choice out of a list, as big rows. */
export function Choices<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="m-0 mt-2 border-0 p-0">
      <legend className="caps mb-1 p-0">{legend}</legend>
      {options.map((o) => (
        <label
          key={o.value}
          className="flex min-h-12 items-center gap-3 rounded-md px-2 has-checked:bg-accent-tint has-checked:text-accent-text has-focus-visible:outline-2 has-focus-visible:outline-focus"
        >
          <input
            type="radio"
            name={name}
            className="size-5 accent-accent"
            checked={o.value === value}
            onChange={() => onChange(o.value)}
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}
