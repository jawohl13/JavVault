import { X } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { type Toast, useToasts } from '../lib/store';

/** Messages a screen reader has had time to read (the lists swap when a dialog opens or closes). */
const announced = new Set<number>();

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useToasts((s) => s.dismiss);
  // Apart: moving the mouse away must not take the button from under the keyboard.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  useEffect(() => {
    const timer = setTimeout(() => announced.add(toast.id), 1000);
    return () => clearTimeout(timer);
  }, [toast.id]);
  useEffect(() => {
    if (toast.error || held) return; // errors stay until dismissed
    // Long enough to reach the Undo button.
    const timer = setTimeout(() => dismiss(toast.id), toast.action ? 10_000 : 4000);
    return () => clearTimeout(timer);
  }, [toast, held, dismiss]);
  return (
    <li
      className="popover pointer-events-auto flex w-90 max-w-[90vw] animate-rise items-start gap-3 py-2 pr-2 pl-4"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <p className={`m-0 flex-1 py-1 ${toast.error ? 'text-danger' : ''}`}>{toast.text}</p>
      {toast.action && (
        <button
          type="button"
          className="btn h-8 px-3"
          onClick={() => {
            toast.action?.run();
            dismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        className="grid size-8 place-items-center rounded-md text-text-muted hover:text-text"
        aria-label="Dismiss"
        onClick={() => dismiss(toast.id)}
      >
        <X size={16} />
      </button>
    </li>
  );
}

export function Toasts() {
  const items = useToasts((s) => s.items);
  // A live region only reads what changes after it appeared: messages that were already there
  // and not read yet (a dialog closed right after one came) are added a moment later.
  const [waiting] = useState(
    () => new Set(items.filter((t) => !announced.has(t.id)).map((t) => t.id)),
  );
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 150);
    return () => clearTimeout(timer);
  }, []);
  const shown = ready ? items : items.filter((t) => !waiting.has(t.id));
  return (
    <ul
      className="toasts pointer-events-none fixed right-4 bottom-4 z-60 m-0 flex list-none flex-col gap-2 p-0"
      aria-live="polite"
    >
      {shown.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </ul>
  );
}
