import { ArrowUp, Folder, HardDrive, X } from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../api/client';
import { folderAbove } from '../lib/format';
import { useModal } from '../lib/hooks';
import { Toasts } from './Toasts';

/** Browses the drives of this PC, folders only. (A web page can't ask Windows for a real path.) */
export function FolderPicker({
  start,
  onPick,
  onClose,
}: {
  start: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [at, setAt] = useState<string | null>(start || null);
  const { data, error, isPending } = useQuery({
    queryKey: ['folders', at],
    queryFn: () => api.listFolders(at, at === start),
    retry: false,
    staleTime: 0,
  });
  useModal(dialog);
  const go = (path: string | null) => {
    setAt(path);
    list.current?.focus();
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby="picker-title"
      className="popover m-auto w-[min(640px,calc(100vw-32px))] p-6 backdrop:bg-overlay"
      onClose={onClose}
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="picker-title" className="m-0 font-display text-xl font-bold">
          Choose a folder
        </h2>
        <button
          type="button"
          className="btn-icon"
          aria-label="Close"
          onClick={() => dialog.current?.close()}
        >
          <X size={18} />
        </button>
      </div>
      <div className="mb-2 flex items-center gap-2">
        <button
          type="button"
          className="btn-icon"
          aria-label="Up one level"
          disabled={at === null || isPending}
          onClick={() => go(data ? data.parent : folderAbove(at ?? ''))}
        >
          <ArrowUp size={18} />
        </button>
        <p className="m-0 min-w-0 font-mono text-sm break-all" aria-live="polite">
          {data?.path ?? at ?? 'This PC'}
        </p>
      </div>
      <ul
        ref={list}
        tabIndex={-1}
        aria-label="Folders"
        className="m-0 h-80 list-none overflow-y-auto rounded-md border border-border p-1 outline-none"
      >
        {isPending && <li className="p-3 text-text-muted">Loading…</li>}
        {error && <li className="p-3 text-danger">{error.message}</li>}
        {data?.folders.length === 0 && <li className="p-3 text-text-muted">No folders in here.</li>}
        {data?.folders.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-surface-1 focus-visible:bg-surface-1"
              onClick={() => go(f.path)}
            >
              {at === null ? (
                <HardDrive size={18} aria-hidden className="shrink-0 text-text-muted" />
              ) : (
                <Folder size={18} aria-hidden className="shrink-0 text-text-muted" />
              )}
              <span className="min-w-0 break-all">{f.name}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary h-10"
          disabled={!data?.path}
          onClick={() => {
            if (data?.path) onPick(data.path);
            dialog.current?.close();
          }}
        >
          Use this folder
        </button>
        <button type="button" className="btn" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
      </div>
      <Toasts />
    </dialog>
  );
}
