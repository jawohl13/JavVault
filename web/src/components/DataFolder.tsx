import { CheckCircle, FolderOpen, WarningOctagon } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { MoveCheck, MoveState } from '../api/types';
import { bytes, count } from '../lib/format';
import { useAction, useModal } from '../lib/hooks';
import { PathField } from './Folders';
import { Toasts } from './Toasts';

const STEP: Record<MoveState['step'], string> = {
  copy: 'Copying',
  check: 'Checking every copy',
  switch: 'Switching to the new folder',
  delete: 'Deleting the old folder',
};

function Progress({ move: m }: { move: MoveState }) {
  const share = m.step === 'switch' ? 1 : m.done / Math.max(1, m.total);
  return (
    <div className="grid gap-3">
      <p className="m-0" aria-live="polite">
        {STEP[m.step]}…
      </p>
      <div
        role="progressbar"
        aria-label={STEP[m.step]}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
        data-testid="move-progress"
        className="h-2 overflow-hidden rounded-xs bg-surface-2"
      >
        <div className="h-full bg-accent" style={{ width: `${share * 100}%` }} />
      </div>
      <p className="m-0 font-mono text-sm text-text-muted">
        {m.step === 'delete'
          ? `${count(m.done)} of ${count(m.total)} files`
          : m.step === 'switch'
            ? ' '
            : `${bytes(m.done)} of ${bytes(m.total)}`}
      </p>
      <p className="m-0 text-sm text-text-muted">
        Keep JavVault open. If something goes wrong it goes back to the old folder by itself.
      </p>
    </div>
  );
}

function MoveDialog({
  move,
  onStarted,
  onClose,
}: {
  /** The move that is going on, whoever started it. */
  move: MoveState | null;
  onStarted: (m: MoveState) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState('');
  const check = useMutation({ mutationFn: api.checkMove });
  // An answer about a path that is no longer in the field says nothing.
  const current = check.variables === path;
  const ok: MoveCheck | undefined = current ? check.data : undefined;
  const start = useMutation({ mutationFn: api.startMove, onSuccess: onStarted });
  const run = (p: string) => {
    start.reset();
    check.mutate(p);
  };
  useModal(dialog);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="move-title"
      className="popover m-auto w-[min(640px,calc(100vw-32px))] p-6 backdrop:bg-overlay"
      // It goes on by itself, so there is nothing to cancel.
      onCancel={(e) => move && e.preventDefault()}
      // The browser lets the second Escape in a row through all the same.
      onClose={() => (move ? dialog.current?.showModal() : onClose())}
    >
      <h2 id="move-title" className="mt-0 mb-4 font-display text-xl font-bold">
        {move ? 'Moving JavVault’s data' : 'Move JavVault’s data'}
      </h2>
      {move ? (
        <Progress move={move} />
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(path);
          }}
        >
          <PathField
            label="New folder"
            value={path}
            checking={check.isPending && current}
            error={(current ? check.error?.message : null) ?? start.error?.message ?? null}
            onCheck={run}
            onChange={(v) => {
              setPath(v);
              start.reset();
            }}
          />
          <p className="m-0 -mt-2 text-sm text-text-muted">
            A new or empty folder, not on a drive that holds your videos. It is made if it doesn’t
            exist.
          </p>
          <div role="status" className={ok ? '' : 'sr-only'}>
            {ok && (
              <>
                <p className="m-0 flex items-start gap-2" data-testid="move-check">
                  <CheckCircle size={18} aria-hidden className="mt-0.5 shrink-0 text-success" />
                  {bytes(ok.bytes)} in {count(ok.files)} files to move · {bytes(ok.free)} free there
                </p>
                <p className="mb-0">
                  JavVault copies everything to{' '}
                  <span className="font-mono break-all">{ok.path}</span>, checks every copy, and
                  starts using it. <b>Then the old folder is deleted.</b> Your videos are not
                  touched.
                </p>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary h-10"
              disabled={!ok || start.isPending}
              onClick={() => ok && start.mutate(ok.path)}
            >
              Move data
            </button>
            <button type="button" className="btn" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <Toasts />
    </dialog>
  );
}

/** Settings › JavVault’s own data: rows of the card. The dialog also shows while that data is on the move. */
export function DataFolder({ dataDir }: { dataDir: string | undefined }) {
  const client = useQueryClient();
  const act = useAction();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { data: move } = useQuery({
    queryKey: ['move'],
    queryFn: api.move,
    refetchInterval: (q) => (q.state.data?.state === 'running' ? 500 : false),
  });
  const running = move?.state === 'running';
  // Everything on the page failed to load meanwhile, or came from the old folder.
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !running) {
      void client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'move' });
      button.current?.focus(); // the dialog that had it is gone
    }
    was.current = running;
  }, [running, client]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-5">
        <span className="min-w-0 flex-1 basis-60 font-mono break-all">{dataDir}</span>
        <button
          type="button"
          className="btn-text text-sm"
          onClick={() => act(async () => void (await api.openFolder()))}
        >
          <FolderOpen size={16} aria-hidden /> Open
        </button>
        <button
          ref={button}
          type="button"
          className="btn-text text-sm"
          onClick={() => setOpen(true)}
        >
          Move…
        </button>
        {(open || running) && (
          <MoveDialog
            key={running ? 'running' : 'form'}
            move={running ? move : null}
            onStarted={(m) => {
              client.setQueryData(['move'], m);
              setOpen(false);
            }}
            onClose={() => {
              setOpen(false);
              requestAnimationFrame(() => button.current?.focus());
            }}
          />
        )}
      </div>
      {move?.state === 'done' && (
        <div role="status" className="flex items-start gap-2 px-4 py-4 text-sm sm:px-5">
          <CheckCircle size={18} aria-hidden className="mt-0.5 shrink-0 text-success" />
          <div>
            Moved and checked.{' '}
            {move.left.length === 0 ? (
              'The old folder is deleted.'
            ) : (
              <>
                Some files in the old folder <span className="font-mono">{move.from}</span> were not
                deleted, because they changed or were in use:
                <ul className="m-0 font-mono">
                  {move.left.map((f) => (
                    <li key={f} className="break-all">
                      {f}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
      {move?.state === 'failed' && (
        <p role="alert" className="m-0 flex items-start gap-2 px-4 py-4 text-sm sm:px-5">
          <WarningOctagon size={18} aria-hidden className="mt-0.5 shrink-0 text-danger" />
          <span>
            The data wasn’t moved: {move.error} JavVault keeps using{' '}
            <span className="font-mono break-all">{move.from}</span>.
          </span>
        </p>
      )}
    </>
  );
}
