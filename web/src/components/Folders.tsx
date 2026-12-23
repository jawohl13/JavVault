import { CheckCircle, FolderOpen, Plus, WarningCircle, X } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useRef, useState } from 'react';
import { api } from '../api/client';
import type { FolderCheck, FolderInfo, FolderType, SettingsInfo } from '../api/types';
import { bytes, count, plural } from '../lib/format';
import { refreshLibrary, useAction, useModal, useStatus } from '../lib/hooks';
import { Choice } from './Choice';
import { FixId } from './Detail';
import { FolderPicker } from './FolderPicker';
import { Toasts } from './Toasts';

export const TYPES: { value: FolderType; label: string }[] = [
  { value: 'auto', label: 'Detect automatically' },
  { value: 'vr', label: 'VR' },
  { value: 'nonvr', label: 'Standard' },
];

/** What choosing Standard for a folder does. */
export const NO_VR = 'VR titles in this folder are left out.';

export const field =
  'h-10 w-full max-w-160 rounded-md border border-border-strong bg-surface-2 px-3 font-mono text-sm';

/** After the folders changed: everything on screen may be different. */
function useFoldersChanged() {
  const client = useQueryClient();
  /** Done when what is on the page is up to date: the next change builds on that. */
  return async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['headset'] }),
      refreshLibrary(client),
    ]);
  };
}

/** A path to type, paste or browse to, with a button that checks it. */
export function PathField({
  label,
  value,
  onChange,
  onCheck,
  checking,
  error,
  example = 'D:\\Videos or \\\\NAS\\Videos',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onCheck: (path: string) => void;
  checking: boolean;
  error: string | null;
  example?: string;
}) {
  const id = useId();
  const [browsing, setBrowsing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div>
      <label className="mb-2 block font-medium" htmlFor={id}>
        {label}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          ref={input}
          id={id}
          className={`${field} min-w-60 flex-1`}
          value={value}
          placeholder={example}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={!!error}
          aria-describedby={`${id}-error`}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" className="btn" onClick={() => setBrowsing(true)}>
          Browse…
        </button>
        <button type="submit" className="btn" disabled={!value.trim() || checking}>
          {checking ? 'Checking…' : 'Check'}
        </button>
      </div>
      <p
        id={`${id}-error`}
        role="alert"
        className={`mt-2 mb-0 flex items-start gap-2 text-sm text-danger ${error ? '' : 'sr-only'}`}
      >
        {error && (
          <>
            <WarningCircle size={18} aria-hidden className="mt-0.5 shrink-0" /> {error}
          </>
        )}
      </p>
      {browsing && (
        <FolderPicker
          start={value.trim().replace(/^"|"$/g, '')}
          onPick={(p) => {
            onChange(p);
            onCheck(p);
          }}
          onClose={() => {
            setBrowsing(false);
            requestAnimationFrame(() => input.current?.focus());
          }}
        />
      )}
    </div>
  );
}

/** A folder that passed the check. */
export function FoundVideos({ check: ok }: { check: FolderCheck }) {
  return (
    <p className="m-0 flex items-start gap-2 text-sm" data-testid="folder-check">
      <CheckCircle size={18} aria-hidden className="mt-0.5 shrink-0 text-success" />
      {ok.videos === 0
        ? 'No videos in here yet. JavVault will only read this folder.'
        : `${ok.more ? 'More than ' : ''}${plural(ok.videos, 'video')} found${ok.withId < ok.videos ? `, ${count(ok.withId)} ${ok.more ? 'so far ' : ''}with a JAV ID` : ''}. JavVault will only read this folder.`}
    </p>
  );
}

const ONLY_IDS =
  'For a folder with other videos in it. Those are ignored and don’t show up in Issues.';

/** For folders with other things in them, like series. */
export function OnlyIds({
  checked,
  disabled = false,
  brief = false,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  /** The explanation shows on hover only. Screen readers always get it. */
  brief?: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="relative text-sm">
      <label className="flex min-h-6 items-center gap-2" title={brief ? ONLY_IDS : undefined}>
        <input
          type="checkbox"
          className="size-4 accent-accent"
          checked={checked}
          disabled={disabled}
          aria-describedby={id}
          onChange={(e) => onChange(e.target.checked)}
        />
        Only videos with a JAV ID
      </label>
      <p id={id} className={brief ? 'sr-only' : 'mt-1 mb-0 text-text-muted'}>
        {ONLY_IDS}
      </p>
    </div>
  );
}

interface SkipListProps {
  /** The library folder they are in; null while that isn't known yet. */
  folder: string | null;
  list: string[];
  /** What is in the field. */
  text: string;
  disabled: boolean;
  error: string | null;
  onText: (v: string) => void;
  onAdd: (path: string) => void;
  onRemove: (path: string) => void;
}

/** The folders inside a library folder that are left out. Can be part of a form. */
export function SkipList(p: SkipListProps) {
  const id = useId();
  const [browsing, setBrowsing] = useState(false);
  const browse = useRef<HTMLButtonElement>(null);
  const disabled = p.disabled || !p.folder;
  const add = () => {
    if (!disabled && p.text.trim()) p.onAdd(p.text);
  };
  return (
    <details className="text-sm">
      <summary className="min-h-8 cursor-pointer content-center">
        {p.list.length ? `Skipped folders: ${p.list.join(', ')}` : 'Skipped folders: none'}
      </summary>
      <div className="mt-2 grid gap-2">
        <p id={id} className="m-0 text-text-muted">
          {p.folder
            ? 'Videos in these folders are not listed.'
            : 'Videos in these folders are not listed. Choose and check the folder above first.'}
        </p>
        <ul className="m-0 grid list-none gap-1 p-0">
          {p.list.map((s) => (
            <li key={s} className="flex items-center gap-2">
              <span className="font-mono break-all">{s}</span>
              <button
                type="button"
                className="grid size-6 place-items-center rounded-xs hover:bg-surface-2"
                aria-label={`List the videos in ${s} again`}
                disabled={disabled}
                onClick={() => p.onRemove(s)}
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="Folder to skip"
            aria-describedby={id}
            className={`${field} min-w-60 flex-1`}
            value={p.text}
            placeholder="sett\Clips"
            spellCheck={false}
            autoComplete="off"
            disabled={!p.folder}
            onChange={(e) => p.onText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault(); // not the form around it
              add();
            }}
          />
          <button
            ref={browse}
            type="button"
            className="btn"
            aria-label="Browse for a folder to skip…"
            disabled={disabled}
            onClick={() => setBrowsing(true)}
          >
            Browse…
          </button>
          <button type="button" className="btn" disabled={disabled || !p.text.trim()} onClick={add}>
            Skip this folder
          </button>
        </div>
        {p.error && (
          <p role="alert" className="m-0 text-danger">
            {p.error}
          </p>
        )}
      </div>
      {browsing && p.folder && (
        <FolderPicker
          start={p.folder}
          onPick={p.onAdd}
          onClose={() => {
            setBrowsing(false);
            requestAnimationFrame(() => browse.current?.focus());
          }}
        />
      )}
    </details>
  );
}

/** The skipped folders of a library folder that is still being added. */
export function useNewSkips(folder: string | null) {
  // They belong to one folder: another one starts without any.
  const [saved, setSaved] = useState<{ folder: string | null; list: string[] }>({
    folder: null,
    list: [],
  });
  const [text, setText] = useState('');
  const list = folder && saved.folder === folder ? saved.list : [];
  const check = useMutation({
    mutationFn: (v: { folder: string; path: string }) => api.checkSkip(v.folder, v.path),
    onSuccess: ({ skip }, v) => {
      setSaved((old) => ({
        folder: v.folder,
        list: [...new Set([...(old.folder === v.folder ? old.list : []), skip])],
      }));
      setText('');
    },
  });
  const props: SkipListProps = {
    folder,
    list,
    text,
    disabled: check.isPending,
    error: (check.variables?.folder === folder && check.error?.message) || null,
    onText: (v) => {
      setText(v);
      check.reset();
    },
    onAdd: (path) => folder && check.mutate({ folder, path }),
    onRemove: (path) => setSaved({ folder, list: list.filter((x) => x !== path) }),
  };
  // Typed but not added yet: that was meant to be skipped too.
  return { props, all: text.trim() ? [...list, text.trim()] : list };
}

function AddFolder({ onClose }: { onClose: () => void }) {
  const changed = useFoldersChanged();
  const act = useAction();
  const [path, setPath] = useState('');
  const [type, setType] = useState<FolderType>('auto');
  const [onlyIds, setOnlyIds] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const check = useMutation({ mutationFn: api.checkFolder });
  // An answer about a path that is no longer in the field says nothing.
  const current = check.variables === path;
  const ok: FolderCheck | undefined = current ? check.data : undefined;
  const shares = !!ok && (ok.sameDrive || ok.appOnDrive);
  const skips = useNewSkips(ok?.path ?? null);
  const add = useMutation({
    mutationFn: api.addFolder,
    onSuccess: () => {
      void changed();
      void act(async () => 'Folder added. Looking for titles…');
      onClose();
    },
  });
  const run = (p: string) => {
    setAgreed(false);
    add.reset();
    check.mutate(p);
  };
  return (
    <form
      aria-label="Add a folder"
      className="setting gap-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        run(path);
      }}
    >
      <PathField
        label="Folder"
        value={path}
        checking={check.isPending && current}
        error={(current ? check.error?.message : null) ?? add.error?.message ?? null}
        onCheck={run}
        onChange={(v) => {
          setPath(v);
          add.reset();
        }}
      />
      <div role="status" className={ok ? 'grid gap-3' : 'sr-only'}>
        {ok && (
          <>
            <FoundVideos check={ok} />
            {shares && (
              <div className="text-sm">
                <p className="mt-0 mb-2">
                  {ok.sameDrive
                    ? 'This folder is on the same drive as JavVault’s own data. That’s allowed: JavVault still never writes inside it. But on the drives of your other folders it keeps no data at all, and that extra safety doesn’t exist here.'
                    : 'JavVault itself is on the drive of this folder and keeps a small settings file beside it. That’s allowed: everything else goes in the data folder, and nothing is ever written inside this folder.'}
                </p>
                <label className="flex min-h-6 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                  />
                  I understand
                </label>
              </div>
            )}
          </>
        )}
      </div>
      <div>
        <Choice legend="What’s in it?" value={type} options={TYPES} onChange={setType} />
        <p className="mt-2 mb-0 text-sm text-text-muted">
          {type === 'nonvr'
            ? NO_VR
            : 'Detect automatically looks at DMM’s details, the file names and the picture shape of each title.'}
        </p>
      </div>
      <OnlyIds checked={onlyIds} onChange={setOnlyIds} />
      <SkipList {...skips.props} />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary h-10"
          disabled={!ok || (shares && !agreed) || skips.props.disabled || add.isPending}
          onClick={() =>
            ok && add.mutate({ path: ok.path, type, onlyIds, skip: skips.all, sameDrive: shares })
          }
        >
          {add.isPending ? 'Adding…' : 'Add folder'}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RemoveFolder({ folder: f, onClose }: { folder: FolderInfo; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const changed = useFoldersChanged();
  const act = useAction();
  const remove = useMutation({
    mutationFn: () => api.removeFolder(f.path),
    onSuccess: () => {
      void changed();
      void act(async () => 'Folder removed from JavVault');
      dialog.current?.close();
    },
  });
  useModal(dialog);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="remove-title"
      className="popover m-auto w-[min(520px,calc(100vw-32px))] p-6 backdrop:bg-overlay"
      onClose={onClose}
    >
      <h2 id="remove-title" className="m-0 font-display text-xl font-bold">
        Remove this folder from JavVault?
      </h2>
      <p className="font-mono text-sm break-all">{f.path}</p>
      <p>
        Its {plural(f.titles, 'title')} disappear from JavVault.{' '}
        <b>Nothing in the folder is changed, moved or deleted.</b>
      </p>
      <p className="text-sm text-text-muted">
        JavVault forgets their details, covers and previews, so adding the folder again means
        fetching and making those again. IDs you fixed are remembered.
      </p>
      {remove.error && (
        <p role="alert" className="text-danger">
          {remove.error.message}
        </p>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        <button
          type="button"
          className="btn"
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          {remove.isPending ? 'Removing…' : 'Remove from JavVault'}
        </button>
      </div>
      <Toasts />
    </dialog>
  );
}

function Skipped({ folder: f, locked }: { folder: FolderInfo; locked: boolean }) {
  const changed = useFoldersChanged();
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: (skip: string[]) => api.changeFolder(f.path, { skip }),
    onSuccess: () => {
      setText('');
      return changed();
    },
  });
  return (
    <SkipList
      folder={f.path}
      list={f.skip}
      text={text}
      disabled={locked || save.isPending}
      error={save.error?.message ?? null}
      onText={setText}
      onAdd={(path) => save.mutate([...f.skip, path])}
      onRemove={(path) => save.mutate(f.skip.filter((x) => x !== path))}
    />
  );
}

function Row({ folder: f, index, locked, busy, only }: RowProps) {
  const id = useId();
  const act = useAction();
  const changed = useFoldersChanged();
  const [removing, setRemoving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const type = useMutation({
    mutationFn: (t: FolderType) => api.changeFolder(f.path, { type: t }),
    onSuccess: changed,
    onError: (err) => act(async () => Promise.reject(err)),
  });
  const onlyIds = useMutation({
    mutationFn: (v: boolean) => api.changeFolder(f.path, { onlyIds: v }),
    onSuccess: () => {
      void act(async () => 'Looking through the folder again…');
      return changed();
    },
    onError: (err) => act(async () => Promise.reject(err)),
  });
  return (
    <li data-testid="folder-row" className="setting gap-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 basis-60 font-mono break-all">{f.path}</span>
        <button
          type="button"
          className="btn-text text-sm"
          onClick={() => act(async () => void (await api.openFolder(index)))}
        >
          <FolderOpen size={16} aria-hidden /> Open
        </button>
        <button
          ref={button}
          type="button"
          className="btn-text text-sm"
          aria-label={`Remove ${f.path}…`}
          title={only ? 'This is the only folder. Add another one first.' : undefined}
          disabled={locked || only}
          onClick={() => setRemoving(true)}
        >
          Remove…
        </button>
      </div>
      {!f.available && <p className="m-0 text-danger">Not available right now</p>}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span className="font-mono text-text-muted">
          {plural(f.videos, 'video')} · {plural(f.titles, 'title')}
        </span>
        <span className="flex items-center gap-2">
          <label htmlFor={id}>What’s in it</label>
          <select
            id={id}
            value={type.isPending ? type.variables : f.type}
            disabled={busy || type.isPending}
            className="h-9 rounded-md border border-border-strong bg-surface-2 px-2"
            onChange={(e) => type.mutate(e.target.value as FolderType)}
          >
            {TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </span>
      </div>
      {f.type === 'nonvr' && <p className="m-0 text-sm text-text-muted">{NO_VR}</p>}
      <OnlyIds
        brief
        checked={onlyIds.isPending ? onlyIds.variables : f.onlyIds}
        disabled={busy || onlyIds.isPending}
        onChange={(v) => onlyIds.mutate(v)}
      />
      <Skipped folder={f} locked={busy} />
      {removing && (
        <RemoveFolder
          folder={f}
          onClose={() => {
            setRemoving(false);
            requestAnimationFrame(() => button.current?.focus());
          }}
        />
      )}
    </li>
  );
}

interface RowProps {
  folder: FolderInfo;
  index: number;
  /** An update is running: changing the folder starts it again. */
  locked: boolean;
  /** Something is running that a change can't interrupt. */
  busy: boolean;
  only: boolean;
}

const WHY = { skipped: 'In skipped folders', choice: 'Not JAV, by your choice' } as const;

/** The videos that are left out, so nothing disappears without a trace. */
function Unlisted({ n }: { n: number }) {
  const [open, setOpen] = useState(false);
  const [fixing, setFixing] = useState<string | null>(null);
  const { data, error } = useQuery({
    queryKey: ['unlisted'],
    queryFn: api.unlisted,
    enabled: open,
  });
  if (!n) return null;
  return (
    <details className="px-4 text-sm sm:px-5" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer content-center">
        {plural(n, 'video')} not listed
      </summary>
      {error && <p className="text-danger">{error.message}</p>}
      {(['choice', 'skipped'] as const).map((why) => {
        const list = data?.filter((v) => v.why === why) ?? [];
        if (!list.length) return null;
        return (
          <section key={why} className="pt-1 pb-4">
            <h3 className="mt-0 mb-1 text-sm font-medium">
              {WHY[why]} ({count(list.length)})
            </h3>
            <ul className="m-0 grid max-h-80 list-none gap-1 overflow-y-auto p-0">
              {list.map((v) => (
                <li
                  key={`${v.folder}/${v.name}`}
                  className="flex flex-wrap items-center gap-x-3 font-mono"
                >
                  <span className="min-w-0 flex-1 basis-60 break-all">
                    <span className="text-text-muted">{v.folder && `${v.folder}/`}</span>
                    {v.name}
                  </span>
                  <span className="text-text-muted">{bytes(v.size)}</span>
                  <button
                    type="button"
                    className="btn-text min-h-6"
                    aria-label={`Give ${v.name} an ID…`}
                    onClick={() => setFixing(v.id)}
                  >
                    Give it an ID…
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {fixing && <FixId id={fixing} onClose={() => setFixing(null)} onUndone={() => undefined} />}
    </details>
  );
}

/** Settings › Library folders: rows of the card. */
export function Folders({ s }: { s: SettingsInfo }) {
  const { data: status } = useStatus();
  const [adding, setAdding] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const locked =
    !!status && (!!status.job.running || status.job.external || status.scraper.queue.length > 0);
  const busy = locked && (status.job.running !== 'sync' || status.scraper.queue.length > 0);
  return (
    <>
      {locked && (
        <p className="setting m-0 text-sm" role="status">
          {busy
            ? 'An update is running. You can change folders when it’s done, or stop it in Queue.'
            : 'An update is running. Changing a folder here starts it again. To add or remove one, wait until it’s done or stop it in Queue.'}
        </p>
      )}
      <ul className="m-0 list-none divide-y divide-border p-0">
        {s.folders.map((f, i) => (
          <Row
            key={f.path}
            folder={f}
            index={i}
            locked={locked}
            busy={busy}
            only={s.folders.length === 1}
          />
        ))}
      </ul>
      {adding ? (
        <AddFolder
          onClose={() => {
            setAdding(false);
            requestAnimationFrame(() => button.current?.focus());
          }}
        />
      ) : (
        <div className="setting">
          <button
            ref={button}
            type="button"
            className="btn justify-self-start"
            disabled={locked}
            onClick={() => setAdding(true)}
          >
            <Plus size={18} aria-hidden /> Add a folder
          </button>
        </div>
      )}
      <Unlisted n={s.unlisted} />
    </>
  );
}
