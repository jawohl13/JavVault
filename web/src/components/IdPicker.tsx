import { ArrowCounterClockwise, Check, EyeSlash, MagnifyingGlass } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, type Ref, useId, useRef, useState } from 'react';
import { api, type IdentityChange } from '../api/client';
import type { IdentityInfo, LookupHit, ReviewReason } from '../api/types';
import { bytes, plural } from '../lib/format';
import { refreshLibrary, useHotkeys } from '../lib/hooks';
import { useToasts } from '../lib/store';

export const REASON: Record<ReviewReason, string> = {
  conflict: 'Folder and file disagree',
  'no-id': 'No ID found',
  'not-found': 'No details found',
  'cover-only': 'Only a cover found',
};

const WHY: Record<ReviewReason, string> = {
  conflict: 'The folder name and the file name hold different IDs. The file name was used.',
  'no-id': 'Neither the file name nor the folder name holds an ID.',
  'not-found':
    'r18.dev, JavCodex, JAVLibrary and JavDB have nothing for this ID, and DMM has no cover for it either.',
  'cover-only':
    'r18.dev, JavCodex, JAVLibrary and JavDB have nothing for this ID, but DMM had a cover. The ID may be wrong.',
};

/** Same rule as the server: letters and a number, optionally with a DMM prefix. */
const TYPED = /^(?:h_\d{3,4}|\d{1,3})?[a-z]{2,10}-?\d{2,5}$/i;

/** `text` with the part the ID was read from highlighted. */
function Marked({ text, token }: { text: string; token: string | null | undefined }) {
  const at = token ? text.indexOf(token) : -1;
  if (!token || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-xs bg-accent-tint px-0.5 text-accent-text">{token}</mark>
      {text.slice(at + token.length)}
    </>
  );
}

function Hit({
  query,
}: {
  query: {
    data: LookupHit | undefined;
    error: Error | null;
    isFetching: boolean;
    refetch: () => Promise<unknown>;
  };
}) {
  const { data: hit, error, isFetching } = query;
  if (isFetching) return <p className="m-0 text-sm text-text-muted">Looking it up…</p>;
  if (error) {
    return (
      <p className="m-0 text-sm text-danger">
        {error.message}{' '}
        <button type="button" className="btn-text" onClick={() => void query.refetch()}>
          Look it up again
        </button>
      </p>
    );
  }
  if (!hit) return null;
  const note =
    hit.titleId && hit.status === 'found'
      ? 'Already in your library'
      : { found: 'Found', 'cover-only': 'Only a cover found', 'not-found': 'Not found' }[
          hit.status
        ];
  return (
    <div className="flex gap-3">
      <div className="h-24 w-17 shrink-0 overflow-hidden rounded-sm bg-surface-1">
        {hit.cover ? (
          <img
            src={hit.cover}
            alt=""
            width={68}
            height={96}
            className="pic size-full object-cover object-right"
          />
        ) : (
          <span className="grid size-full place-items-center text-text-faint" aria-hidden="true">
            —
          </span>
        )}
      </div>
      <div className="min-w-0 text-sm">
        <p className="m-0 font-medium break-words">{hit.title ?? hit.titleJa ?? hit.dvdId}</p>
        <p className="m-0 text-text-muted">
          {[hit.maker, hit.release?.slice(0, 4), hit.actresses.slice(0, 2).join(', ')]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <p className={`m-0 ${hit.status === 'found' ? 'text-success' : 'text-text-muted'}`}>
          {note}
        </p>
      </div>
    </div>
  );
}

function useLookup(id: string, dvdId: string | null) {
  return useQuery({
    queryKey: ['lookup', id, dvdId?.toUpperCase()],
    queryFn: () => api.lookup(id, dvdId as string),
    enabled: !!dvdId,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function Option({
  label,
  checked,
  onPick,
  name,
  children,
}: {
  label: ReactNode;
  checked: boolean;
  onPick: () => void;
  name: string;
  children?: ReactNode;
}) {
  // The preview and the ID field sit beside the label, so the option's name stays short.
  return (
    <div
      className={`grid gap-3 rounded-md border p-3 has-focus-visible:outline-2 has-focus-visible:outline-focus sm:grid-cols-[190px_1fr] ${checked ? 'border-accent bg-accent-tint/40' : 'border-border hover:border-border-strong'}`}
    >
      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="radio"
          name={name}
          className="mt-1 size-4 shrink-0 accent-accent"
          checked={checked}
          onChange={onPick}
        />
        <span>{label}</span>
      </label>
      {children}
    </div>
  );
}

interface Props {
  info: IdentityInfo;
  /** After a change was saved; `id` is where the title is now. */
  onDone: (id: string) => void;
  /** After Undo; `id` is where the title is back. */
  onUndone?: (id: string) => void;
  onSkip?: () => void;
  /** Keys work only while this is the one being decided on. */
  active?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
}

/** Decide on a title's ID: pick one read from its names, type one, or say it isn't JAV. */
export function IdPicker({ info, onDone, onUndone, onSkip, active = true, headingRef }: Props) {
  const client = useQueryClient();
  const show = useToasts((s) => s.show);
  const name = useId();
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Without any to pick from, typing one is all there is.
  const [choice, setChoice] = useState<number | 'typed'>(info.candidates.length ? 0 : 'typed');
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const candidates = info.candidates;
  const picked = choice === 'typed' ? null : candidates[choice];
  const chosen = picked ? picked.dvdId : asked;
  // Only the chosen one is looked up (rate-limited); the others when they are picked.
  const lookup = useLookup(info.id, choice === 'typed' ? asked : (picked?.dvdId ?? null));

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['lookup'] });
    void refreshLibrary(client);
  };
  const change = useMutation({
    mutationFn: (c: IdentityChange) => api.changeIdentity(info.id, c),
    onSuccess: (r, c) => {
      refresh();
      const what =
        'dvdId' in c
          ? r.id === info.id
            ? `${r.id} confirmed`
            : `Now ${r.id}`
          : c.action === 'other'
            ? 'Won’t list it'
            : 'Back to the ID from the names';
      show(`${what}${r.getDetails ? '. Getting its details…' : ''}`, false, {
        label: 'Undo',
        run: () =>
          void api
            .undo(r.undo)
            .then(({ id, getDetails }) => {
              refresh();
              show(`Undone${getDetails ? '. Getting its details again…' : ''}`);
              onUndone?.(id);
            })
            .catch((err: Error) => show(err.message, true)),
      });
      onDone(r.id);
    },
    onError: (err) => setError(err.message),
  });

  const confirm = () => {
    if (change.isPending) return;
    if (choice === 'typed') {
      const text = typed.trim();
      if (!TYPED.test(text)) {
        setError('That doesn’t look like an ID. Use letters and a number, like SAVR-271.');
        field.current?.focus();
        return;
      }
      // First Enter looks it up, the second one confirms what was found.
      if (asked?.toUpperCase() !== text.toUpperCase()) {
        setAsked(text);
        return;
      }
    }
    if (!chosen) return;
    setError(null);
    change.mutate({ dvdId: chosen });
  };
  const other = () => {
    if (!change.isPending) change.mutate({ action: 'other' });
  };
  // Not for a video that is already left out.
  const canOther = info.kind === 'jav' || !!info.reason;

  useHotkeys(
    {
      ...Object.fromEntries(candidates.map((_, i) => [String(i + 1), () => setChoice(i)] as const)),
      e: () => {
        setChoice('typed');
        field.current?.focus();
      },
      h: () => (canOther ? other() : false),
      s: () => (onSkip ? onSkip() : false),
      enter: (e) => {
        // Buttons and links do their own thing with Enter.
        if ((e.target as Element).closest?.('button, a, summary')) return false;
        confirm();
      },
    },
    active,
    root,
  );

  const reason = info.reason;
  return (
    <div ref={root} className="grid gap-5">
      <div>
        {reason && (
          <p className="caps m-0 mb-2 text-text-muted!" data-testid="review-reason">
            {REASON[reason]}
          </p>
        )}
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="m-0 font-mono text-md font-medium break-all outline-none"
        >
          <Marked text={info.file} token={candidates.find((c) => c.from === 'file')?.token} />
        </h2>
        <p className="mt-1 mb-0 font-mono text-sm break-all text-text-muted">
          in{' '}
          <Marked text={info.folder} token={candidates.find((c) => c.from === 'folder')?.token} />
        </p>
        <p className="mt-2 mb-0 text-sm text-text-muted">
          {[reason ? WHY[reason] : null, `${plural(info.parts, 'part')}, ${bytes(info.size)}.`]
            .filter(Boolean)
            .join(' ')}
        </p>
      </div>

      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          confirm();
        }}
      >
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="caps mb-2 p-0 text-text-muted!">Which ID is it?</legend>
          {candidates.map((c, i) => (
            <Option
              key={c.key}
              name={name}
              checked={choice === i}
              onPick={() => setChoice(i)}
              label={
                <span>
                  <span className="font-mono font-bold">{c.dvdId}</span>
                  <span className="block text-sm text-text-muted">
                    {c.from === 'current' ? 'Current ID' : `From the ${c.from} name`} · key {i + 1}
                  </span>
                </span>
              }
            >
              {choice === i && <Hit query={lookup} />}
            </Option>
          ))}
          <Option
            name={name}
            checked={choice === 'typed'}
            onPick={() => {
              setChoice('typed');
              field.current?.focus();
            }}
            label={
              <span>
                Another ID
                <span className="block text-sm text-text-muted">key E</span>
              </span>
            }
          >
            <div className="grid gap-2">
              <div className="flex gap-2">
                <input
                  ref={field}
                  value={typed}
                  aria-label="ID"
                  aria-invalid={!!error && choice === 'typed'}
                  aria-describedby={`${name}-error`}
                  placeholder="SAVR-271"
                  spellCheck={false}
                  autoComplete="off"
                  className="h-10 w-48 rounded-md border border-border-strong bg-surface-2 px-3 font-mono uppercase placeholder:text-text-faint"
                  onFocus={() => setChoice('typed')}
                  onChange={(e) => {
                    setTyped(e.target.value.toUpperCase());
                    setError(null);
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={!typed.trim()}
                  onClick={() => {
                    setChoice('typed');
                    if (TYPED.test(typed.trim())) setAsked(typed.trim());
                    else
                      setError(
                        'That doesn’t look like an ID. Use letters and a number, like SAVR-271.',
                      );
                  }}
                >
                  <MagnifyingGlass size={16} aria-hidden /> Look up
                </button>
              </div>
              {choice === 'typed' && asked && <Hit query={lookup} />}
            </div>
          </Option>
        </fieldset>
        <p id={`${name}-error`} className="m-0 min-h-5 text-sm text-danger" role="alert">
          {error}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className="btn-primary"
            data-testid="review-confirm"
            disabled={change.isPending}
          >
            <Check size={18} aria-hidden />
            {choice === 'typed' && asked?.toUpperCase() !== typed.trim().toUpperCase()
              ? 'Look up'
              : chosen && chosen === info.dvdId
                ? 'Confirm'
                : 'Use this ID'}
          </button>
          {canOther && (
            <button type="button" className="btn h-12" onClick={other}>
              <EyeSlash size={18} aria-hidden /> Not JAV, don’t list it
            </button>
          )}
          {info.manual && (
            <button
              type="button"
              className="btn h-12"
              disabled={change.isPending}
              onClick={() => change.mutate({ action: 'reset' })}
            >
              <ArrowCounterClockwise size={18} aria-hidden /> Use the ID from the names
            </button>
          )}
          {onSkip && (
            <button type="button" className="btn h-12" onClick={onSkip}>
              Skip
            </button>
          )}
        </div>
        <p className="m-0 text-sm text-text-muted">
          This only changes JavVault’s own records. Nothing on the drive is renamed.
        </p>
      </form>
    </div>
  );
}
