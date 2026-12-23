import { X } from '@phosphor-icons/react';
import { useRef } from 'react';
import { useModal } from '../lib/hooks';
import { Toasts } from './Toasts';

const KEYS: [string, [string, string][]][] = [
  [
    'Library',
    [
      ['/', 'Search'],
      ['F', 'Show or hide filters'],
      ['D', 'Change cover size'],
      ['← ↑ → ↓', 'Move between titles'],
      ['Enter', 'Open title'],
      ['Space', 'Show one blurred cover'],
      ['X', 'Choose titles for subtitles'],
      ['Space', 'Tick a title (while choosing)'],
      ['Ctrl A', 'Tick all (while choosing)'],
    ],
  ],
  [
    'Title',
    [
      ['P', 'Play part 1'],
      ['S', 'Open preview sheet'],
      ['O', 'Open folder'],
      ['C', 'Copy ID'],
      ['E', 'Fix ID'],
      ['R', 'Get details again'],
      ['J / K', 'Previous / next title'],
      ['Esc', 'Close'],
    ],
  ],
  [
    'Preview sheet',
    [
      ['[ / ]', 'Previous / next part'],
      ['1–9', 'Go to part'],
      ['P', 'Play from the selected picture'],
    ],
  ],
  [
    'Issues and Fix ID',
    [
      ['↑ / ↓', 'Previous / next issue'],
      ['1–3', 'Pick a suggested ID'],
      ['K', 'Keep both copies'],
      ['E', 'Type another ID'],
      ['Enter', 'Look up, then confirm'],
      ['H', 'Not JAV: don’t list it'],
      ['S', 'Skip'],
    ],
  ],
  [
    'Anywhere',
    [
      ['B', 'Blur every picture'],
      ['?', 'Show these keys'],
    ],
  ],
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  return (
    <dialog
      ref={ref}
      aria-labelledby="keys-title"
      className="popover m-auto w-140 max-w-[92vw] p-6"
      onClose={onClose}
      // The page behind has shortcuts of its own (Esc would close the title too).
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <h2 id="keys-title" className="m-0 font-display text-lg font-bold">
          Keyboard shortcuts
        </h2>
        <button
          type="button"
          className="btn-icon"
          aria-label="Close"
          onClick={() => ref.current?.close()}
        >
          <X size={18} />
        </button>
      </div>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        {KEYS.map(([group, keys]) => (
          <section key={group}>
            <h3 className="mt-0 mb-2 text-base font-bold">{group}</h3>
            <dl className="m-0 grid gap-1.5 text-sm">
              {keys.map(([k, what]) => (
                <div key={what} className="flex justify-between gap-3">
                  <dt className="text-text-muted">{what}</dt>
                  <dd className="m-0">
                    <kbd className="rounded-xs border border-border-strong px-1.5 font-mono text-label leading-5">
                      {k}
                    </kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <Toasts />
    </dialog>
  );
}
