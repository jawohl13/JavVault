import { useState } from 'react';
import { plural } from '../lib/format';
import { useTitles } from '../lib/hooks';
import { inScope, SCOPE_LABEL, type Scope } from '../lib/library';
import { isRemote } from '../lib/session';
import { usePrefs } from '../lib/store';

/** Something that is switched on. Not the look of the page you are on. */
export const ON = 'bg-surface-2 text-text! font-bold inset-ring inset-ring-border-strong';

const SCOPES: Scope[] = ['vr', 'nonvr', 'both'];

/** VR, standard or all titles. `row`: side by side, at the top of a page on a phone. For the whole app and remembered; not a filter, so clearing those leaves it. */
export function ScopeSwitch({ row = false }: { row?: boolean }) {
  const { data: titles } = useTitles();
  const { scope, set } = usePrefs();
  const [said, setSaid] = useState('');
  const size = (s: Scope) => (titles ? plural(inScope(titles, s).length, 'title') : '');
  const look = (on: boolean) =>
    row
      ? `h-11 border-b-3 pt-0.75 text-sm has-focus-visible:-outline-offset-2 ${on ? 'border-accent bg-accent-tint font-bold text-accent-text' : 'border-transparent text-text-muted hover:bg-surface-2 hover:text-text'}`
      : `rounded-md text-label ${isRemote() ? 'min-h-11' : 'h-7 [@media(max-height:660px)]:h-6.5'} ${on ? ON : 'text-text-muted hover:bg-surface-2 hover:text-text'}`;
  return (
    <fieldset
      data-testid="scope-switch"
      className={`m-0 border-0 p-0 ${row ? 'min-w-0 flex-1' : `w-15 shrink-0 ${isRemote() ? 'mb-2' : ''}`}`}
      aria-describedby="scope-help"
    >
      <legend
        className={
          row ? 'sr-only' : 'mb-1 w-full p-0 text-center text-label leading-4 text-text-muted'
        }
      >
        Show
      </legend>
      <span id="scope-help" className="sr-only">
        Applies to Library, Actresses and search.
        {!isRemote() && ' Issues and Queue always show everything.'}
      </span>
      <div
        className={
          row
            ? 'grid grid-cols-3 overflow-hidden rounded-md border border-border-strong'
            : 'grid gap-0.5'
        }
      >
        {SCOPES.map((s) => (
          <label
            key={s}
            className={`relative flex cursor-pointer items-center justify-center has-focus-visible:outline-2 has-focus-visible:outline-focus ${look(scope === s)}`}
          >
            <input
              type="radio"
              name="scope"
              className="sr-only"
              aria-label={[SCOPE_LABEL[s], size(s)].filter(Boolean).join(', ')}
              checked={scope === s}
              onChange={() => {
                set({ scope: s });
                setSaid(`Showing ${s === 'both' ? 'all' : SCOPE_LABEL[s]} titles, ${size(s)}`);
              }}
            />
            {SCOPE_LABEL[s]}
          </label>
        ))}
      </div>
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
    </fieldset>
  );
}
