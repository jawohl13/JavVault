import { ArrowDown, ArrowUp, Check, Plus, X } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../api/client';
import type { HeadsetFolders as Data, FolderOption } from '../api/types';
import { count, plural } from '../lib/format';
import { useAction } from '../lib/hooks';
import { foldName } from '../lib/people';
import { useToasts } from '../lib/store';
import { Choice } from './Choice';
import { Setting } from './SettingsParts';

/** What HereSphere shows before its row of folders has to be scrolled. */
const IN_VIEW = 16;
/** Biggest genres a new list starts with. */
const START_GENRES = 8;

const KIND: Record<FolderOption['kind'], string> = {
  basic: 'General',
  genre: 'Genre',
  shelf: 'Shelf',
  actress: 'Actress',
};
const PLURAL = { basic: 'general', genre: 'genres', shelf: 'shelves', actress: 'actresses' };

/** A folder whose titles are all gone: it isn't shown in the headset. */
const gone = (key: string): FolderOption => ({
  key,
  kind:
    (key.split(':')[0] as FolderOption['kind']) in KIND
      ? (key.split(':')[0] as FolderOption['kind'])
      : 'basic',
  name: key.slice(key.indexOf(':') + 1),
  ja: null,
  titles: 0,
});

/** Settings › Headset: which folders the headset shows, and in which order. */
export function HeadsetFolders() {
  const client = useQueryClient();
  const act = useAction();
  const { data } = useQuery({ queryKey: ['headset-folders'], queryFn: api.headsetFolders });
  const save = useMutation({
    mutationFn: api.setHeadsetFolders,
    onError: (err) => {
      void client.invalidateQueries({ queryKey: ['headset-folders'] });
      void act(async () => Promise.reject(err));
    },
  });
  const [kind, setKind] = useState<FolderOption['kind']>('genre');
  const [find, setFind] = useState('');
  const [said, setSaid] = useState('');
  const [open, setOpen] = useState(false);
  /** The user's own list, while "Automatic" is chosen. */
  const [mine, setMine] = useState<string[] | null>(null);
  const show = useToasts((s) => s.show);
  const list = useRef<HTMLOListElement>(null);
  if (!data) return null;

  // Shown at once; what is on screen is what was sent last.
  const change = (chosen: Data['chosen']) => {
    save.mutate(chosen);
    // An answer that is still on its way is from before this.
    void client
      .cancelQueries({ queryKey: ['headset-folders'] })
      .then(() =>
        client.setQueryData<Data>(['headset-folders'], (now) => ({ ...(now ?? data), chosen })),
      );
  };
  const byKey = new Map(data.options.map((o) => [o.key, o]));
  const chosen = data.chosen ?? [];
  const items = chosen.map((k) => byKey.get(k) ?? gone(k));
  const start = () => [
    'recent',
    'all',
    ...data.options
      .filter((o) => o.kind === 'genre')
      .slice(0, START_GENRES)
      .map((o) => o.key),
  ];

  const focusRow = (i: number, button: string) =>
    requestAnimationFrame(() => {
      const row = list.current?.children[i];
      const wanted = row?.querySelector<HTMLButtonElement>(`[data-do="${button}"]`);
      (wanted?.disabled ? row?.querySelector<HTMLElement>('button:enabled') : wanted)?.focus();
    });
  const move = (from: number, to: number, button: string) => {
    const next = [...chosen];
    const [key] = next.splice(from, 1);
    if (!key) return;
    next.splice(to, 0, key);
    change(next);
    setSaid(`${items[from]?.name}, now number ${to + 1} of ${next.length}`);
    focusRow(to, button);
  };
  const remove = (i: number) => {
    change(chosen.filter((_, n) => n !== i));
    setSaid(`Removed ${items[i]?.name}`);
    focusRow(Math.min(i, chosen.length - 2), 'remove');
  };
  const toggle = (o: FolderOption) => {
    const at = chosen.indexOf(o.key);
    change(at < 0 ? [...chosen, o.key] : chosen.filter((k) => k !== o.key));
    setSaid(at < 0 ? `Added ${o.name}` : `Removed ${o.name}`);
  };

  const want = foldName(find);
  const ofKind = data.options.filter((o) => o.kind === kind);
  const found = ofKind.filter(
    (o) => !want || foldName(o.name).includes(want) || (o.ja && foldName(o.ja).includes(want)),
  );
  const missing = ofKind.filter((o) => !chosen.includes(o.key));

  return (
    <div data-testid="headset-folders">
      <Setting
        label="Folders in the headset"
        help={
          data.chosen
            ? 'Open the address again in the headset to see a change.'
            : 'Recently added, all titles, the common genres, then your shelves. Make your own list to choose what is in it, also actresses.'
        }
      >
        <Choice
          legend="Folders in the headset"
          hideLegend
          value={data.chosen ? 'own' : 'auto'}
          options={[
            { value: 'auto', label: `Automatic (${count(data.automatic)})` },
            { value: 'own', label: 'My own list' },
          ]}
          onChange={(v) => {
            setOpen(v === 'own');
            change(v === 'auto' ? null : (mine ?? start()));
            if (v === 'own' || !data.chosen) return;
            const own = data.chosen;
            setMine(own);
            show('The headset shows the automatic folders', false, {
              label: 'Undo',
              run: () => change(own),
            });
          }}
        />
      </Setting>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      {data.chosen && (
        <details
          className="border-t border-border px-4 sm:px-5"
          open={open}
          onToggle={(e) => setOpen(e.currentTarget.open)}
        >
          <summary className="min-h-11 cursor-pointer content-center text-sm">
            Your list: {plural(chosen.length, 'folder')}
          </summary>
          <p className="mt-0 mb-3 max-w-[70ch] text-sm text-text-muted">
            Saved as you change it. Every title also carries its actresses, genres and shelf as
            tags, which HereSphere can search.
          </p>
          <div className="grid items-start gap-6 pb-4 min-[1280px]:grid-cols-2">
            <section aria-label="Your list">
              <h3 className="mt-0 mb-2 text-sm font-medium">In the headset</h3>
              {chosen.length > IN_VIEW && (
                <p className="mt-0 mb-2 text-sm text-text-muted">
                  HereSphere shows the first {IN_VIEW}; scroll its folder row for the rest.
                </p>
              )}
              {chosen.length === 0 && (
                <p className="m-0 text-sm text-text-muted">
                  Nothing chosen, so the headset shows “All titles”.
                </p>
              )}
              <ol ref={list} className="m-0 grid list-none gap-1 p-0">
                {items.map((o, i) => (
                  <li
                    key={o.key}
                    className="flex items-center gap-2 rounded-md border border-border py-1 pr-1 pl-3"
                  >
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="break-words">{o.name}</span>{' '}
                      <span className="text-text-muted">
                        {o.kind !== 'basic' && `${KIND[o.kind]} · `}
                        {o.titles ? count(o.titles) : 'no titles, not shown'}
                      </span>
                    </span>
                    <button
                      type="button"
                      data-do="up"
                      className="btn-icon size-8"
                      aria-label={`Move ${o.name} up`}
                      disabled={i === 0}
                      onClick={() => move(i, i - 1, 'up')}
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      type="button"
                      data-do="down"
                      className="btn-icon size-8"
                      aria-label={`Move ${o.name} down`}
                      disabled={i === chosen.length - 1}
                      onClick={() => move(i, i + 1, 'down')}
                    >
                      <ArrowDown size={16} />
                    </button>
                    <button
                      type="button"
                      data-do="remove"
                      className="btn-icon size-8"
                      aria-label={`Remove ${o.name}`}
                      onClick={() => remove(i)}
                    >
                      <X size={16} />
                    </button>
                  </li>
                ))}
              </ol>
            </section>

            <section aria-label="Add folders" className="grid gap-3">
              <Choice<FolderOption['kind']>
                legend="Add"
                value={kind}
                options={[
                  { value: 'genre', label: 'Genres' },
                  { value: 'shelf', label: 'Shelves' },
                  { value: 'actress', label: 'Actresses' },
                  { value: 'basic', label: 'General' },
                ]}
                onChange={(k) => {
                  setKind(k);
                  setFind('');
                }}
              />
              {kind !== 'basic' && (
                <input
                  type="search"
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                  aria-label={`Find ${PLURAL[kind]}`}
                  placeholder={`Find ${PLURAL[kind]}…`}
                  className="h-10 w-full rounded-md border border-border-strong bg-surface-2 px-3 placeholder:text-text-faint"
                />
              )}
              <ul
                aria-label={`All ${PLURAL[kind]}`}
                className="m-0 max-h-96 list-none overflow-y-auto rounded-md border border-border p-1"
              >
                {found.map((o) => {
                  const on = chosen.includes(o.key);
                  return (
                    <li key={o.key}>
                      <button
                        type="button"
                        aria-pressed={on}
                        className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-surface-2 ${on ? 'text-accent-text' : ''}`}
                        onClick={() => toggle(o)}
                      >
                        {on ? (
                          <Check size={16} aria-hidden className="shrink-0" />
                        ) : (
                          <Plus size={16} aria-hidden className="shrink-0 text-text-muted" />
                        )}
                        <span className="min-w-0 flex-1">
                          {o.name}
                          {o.ja && o.ja !== o.name && (
                            <span lang="ja" className="ml-2 text-text-muted">
                              {o.ja}
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-text-muted">{count(o.titles)}</span>
                      </button>
                    </li>
                  );
                })}
                {found.length === 0 && (
                  <li className="p-2 text-sm text-text-muted">Nothing matches “{find}”.</li>
                )}
              </ul>
              {kind === 'shelf' && missing.length > 1 && !find && (
                <button
                  type="button"
                  className="btn justify-self-start"
                  onClick={() => {
                    change([...chosen, ...missing.map((o) => o.key)]);
                    setSaid(`Added ${plural(missing.length, 'folder')}`);
                  }}
                >
                  <Plus size={16} aria-hidden /> Add all {count(missing.length)} shelves
                </button>
              )}
            </section>
          </div>
        </details>
      )}
    </div>
  );
}
