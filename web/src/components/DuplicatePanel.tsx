import { Check, FolderOpen } from '@phosphor-icons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type Ref, useRef } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type { DuplicateTitle, SameSizeFile } from '../api/types';
import { bytes, count } from '../lib/format';
import { refreshLibrary, useAction, useHotkeys } from '../lib/hooks';
import { useToasts } from '../lib/store';

export type SameSize = { group: string; size: number; files: SameSizeFile[] };
export type Duplicate =
  | { reason: 'duplicate'; group: string; title: DuplicateTitle }
  | { reason: 'same-file'; group: string; same: SameSize };

const windowsPath = (p: string) => p.replaceAll('/', '\\');
const partRange = (parts: number[]) =>
  parts.length === 1 ? `part ${parts[0]}` : `parts ${parts[0]}–${parts.at(-1)}`;

function OpenFolder({ id, part, folder }: { id: string; part: string; folder: string }) {
  const act = useAction();
  return (
    <button
      type="button"
      className="btn"
      aria-label={`Open folder ${windowsPath(folder)}`}
      onClick={() => act(async () => void (await api.reveal(id, part)))}
    >
      <FolderOpen size={18} aria-hidden /> Open folder
    </button>
  );
}

const TitleLink = ({ id }: { id: string }) => (
  <Link to={`/title/${encodeURIComponent(id)}`} state={{ fromGrid: true }} className="btn">
    Open {id}
  </Link>
);

/** Two copies to compare. The user decides in Explorer; the app never removes a file. */
export function DuplicatePanel({
  item,
  headingRef,
  onDone,
  onUndone,
  onSkip,
}: {
  item: Duplicate;
  headingRef: Ref<HTMLHeadingElement>;
  onDone: () => void;
  onUndone: () => void;
  onSkip: () => void;
}) {
  const client = useQueryClient();
  const show = useToasts((s) => s.show);
  const root = useRef<HTMLDivElement>(null);
  const keep = useMutation({
    mutationFn: () => api.keepDuplicate(item.group, true),
    onSuccess: () => {
      void refreshLibrary(client);
      show('Kept both', false, {
        label: 'Undo',
        run: () =>
          void api
            .keepDuplicate(item.group, false)
            .then(() => {
              void refreshLibrary(client);
              onUndone();
            })
            .catch((err: Error) => show(err.message, true)),
      });
      onDone();
    },
    onError: (err) => show(err.message, true),
  });
  useHotkeys({ k: () => (keep.isPending ? false : keep.mutate()), s: onSkip }, true, root);
  return (
    <div ref={root} className="grid gap-5">
      <div>
        <p className="caps m-0 mb-2 text-text-muted!" data-testid="review-reason">
          {item.reason === 'duplicate' ? 'Same ID in more than one folder' : 'Same file twice?'}
        </p>
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="m-0 text-md font-medium break-words outline-none"
        >
          {item.reason === 'duplicate' ? (
            <>
              <span className="font-mono">{item.title.id}</span> · {item.title.title}
            </>
          ) : (
            `${item.same.files.length} videos of exactly ${count(item.same.size)} bytes (${bytes(item.same.size)})`
          )}
        </h2>
        <p className="mt-2 mb-0 text-sm text-text-muted">
          JavVault never moves or deletes your videos. Open the folders to compare, then decide
          yourself.
        </p>
      </div>
      <ul className="m-0 grid list-none gap-2 p-0" aria-label="Copies">
        {item.reason === 'duplicate'
          ? item.title.copies.map((c) => (
              <li
                key={c.folder}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-border p-3"
              >
                <span className="min-w-0 flex-1 basis-60 font-mono text-sm break-all">
                  {windowsPath(c.folder)}
                </span>
                <span className="font-mono text-sm text-text-muted">
                  {partRange(c.parts)} · {bytes(c.size)}
                </span>
                <OpenFolder id={item.title.id} part={c.part} folder={c.folder} />
              </li>
            ))
          : item.same.files.map((f) => (
              <li
                key={`${f.titleId}/${f.part}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-border p-3"
              >
                <span className="min-w-0 flex-1 basis-60 font-mono text-sm break-all">
                  {f.name}
                  <span className="block text-text-muted">in {windowsPath(f.folder)}</span>
                </span>
                <TitleLink id={f.titleId} />
                <OpenFolder id={f.titleId} part={f.part} folder={f.folder} />
              </li>
            ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary"
          data-testid="dup-keep"
          disabled={keep.isPending}
          onClick={() => keep.mutate()}
        >
          <Check size={18} aria-hidden /> Keep both, stop asking
        </button>
        {item.reason === 'duplicate' && <TitleLink id={item.title.id} />}
        <button type="button" className="btn h-12" onClick={onSkip}>
          Skip
        </button>
      </div>
    </div>
  );
}
