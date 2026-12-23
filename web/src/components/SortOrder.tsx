import { ArrowDown, ArrowUp } from '@phosphor-icons/react';
import { useState } from 'react';
import { SORTS, type SortKey, sortMenu } from '../lib/library';
import { usePrefs } from '../lib/store';

/** Settings › Appearance: the order of the library's sort menu. The first choice is how the library opens. */
export function SortOrder() {
  const { sortOrder, set } = usePrefs();
  const [said, setSaid] = useState('');
  const keys = sortMenu(sortOrder);
  const usual = Object.keys(SORTS).join() === keys.join();
  const move = (from: number, to: number) => {
    const key = keys[from];
    if (!key || to < 0 || to >= keys.length) return;
    const next = keys.filter((k) => k !== key);
    next.splice(to, 0, key);
    set({ sortOrder: next });
    setSaid(`${SORTS[key]} is now number ${to + 1} of ${keys.length}`);
  };
  // Not called `button`: the React Compiler mixes that up with the tag.
  const arrow = (key: SortKey, from: number, to: number) => {
    const off = to < 0 || to >= keys.length;
    const up = to < from;
    const Icon = up ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        className={`btn-icon size-8 ${off ? 'opacity-40' : ''}`}
        aria-label={`Move ${SORTS[key]} ${up ? 'up' : 'down'}`}
        // Not `disabled`: that would drop the focus once it reaches the top or bottom.
        aria-disabled={off}
        onClick={() => move(from, to)}
      >
        <Icon size={16} />
      </button>
    );
  };
  return (
    <div>
      <p className="mt-0 mb-2 text-text-muted">
        The order of the choices in the library’s sort menu. The library opens sorted by the first
        one.
      </p>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      <ol className="m-0 grid max-w-80 list-none gap-1 p-0">
        {keys.map((key, i) => (
          <li
            key={key}
            className="flex items-center gap-2 rounded-md border border-border py-1 pr-1 pl-3"
          >
            <span className="flex-1 text-sm">{SORTS[key]}</span>
            {arrow(key, i, i - 1)}
            {arrow(key, i, i + 1)}
          </li>
        ))}
      </ol>
      {!usual && (
        <button
          type="button"
          className="btn-text mt-2 text-sm"
          onClick={() => {
            set({ sortOrder: [] });
            setSaid('Back to the usual order');
          }}
        >
          Back to the usual order
        </button>
      )}
    </div>
  );
}
