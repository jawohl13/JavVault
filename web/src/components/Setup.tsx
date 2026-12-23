import { CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { App } from '../App';
import { api } from '../api/client';
import type { FolderType, SetupState } from '../api/types';
import { bytes } from '../lib/format';
import { useDocumentPrefs } from '../lib/hooks';
import { useToasts } from '../lib/store';
import { Choice } from './Choice';
import { FoundVideos, NO_VR, OnlyIds, PathField, SkipList, TYPES, useNewSkips } from './Folders';
import { Mark } from './Logo';

/** The app, or the questions of the very first start. */
export function Start() {
  const { data, isPending } = useQuery({ queryKey: ['setup'], queryFn: api.setup, retry: false });
  if (isPending) return null;
  // Without an answer the app itself says what is wrong.
  return data?.needed ? <Setup suggested={data} /> : <App />;
}

function Step({
  title,
  help,
  onCheck,
  children,
}: {
  title: string;
  help: string;
  onCheck: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <form
      aria-labelledby={id}
      className="mt-8 grid gap-4 border-t border-border pt-5"
      onSubmit={(e) => {
        e.preventDefault();
        onCheck();
      }}
    >
      <h2 id={id} className="m-0 font-display text-lg font-bold">
        {title}
      </h2>
      <p className="m-0 -mt-2 text-text-muted">{help}</p>
      {children}
    </form>
  );
}

function Setup({ suggested }: { suggested: Extract<SetupState, { needed: true }> }) {
  useDocumentPrefs();
  const client = useQueryClient();
  const navigate = useNavigate();
  const show = useToasts((s) => s.show);
  const [path, setPath] = useState('');
  const [type, setType] = useState<FolderType>('auto');
  const [onlyIds, setOnlyIds] = useState(false);
  const [dataDir, setDataDir] = useState(suggested.dataDir);
  const [agreed, setAgreed] = useState(false);

  const data = useMutation({ mutationFn: api.checkSetupData });
  const folder = useMutation({
    mutationFn: api.checkSetupFolder,
    // Where the data can go depends on where the titles are.
    onSuccess: (ok) => data.mutate({ path: dataDir, folder: ok.path }),
  });
  const finish = useMutation({
    mutationFn: api.finishSetup,
    onSuccess: () => {
      show('Looking for titles…');
      navigate('/', { replace: true });
      client.setQueryData<SetupState>(['setup'], { needed: false });
    },
    // Perhaps it was done in another tab.
    onError: () => client.invalidateQueries({ queryKey: ['setup'] }),
  });

  // Answers about something that is no longer in the fields say nothing.
  const folderNow = folder.variables === path;
  const folderOk = folderNow ? folder.data : undefined;
  const skips = useNewSkips(folderOk?.path ?? null);
  const dataNow =
    data.variables?.path === dataDir && data.variables.folder === (folderOk?.path ?? null);
  const dataOk = dataNow ? data.data : undefined;

  // Either way something is written on the drive of the titles.
  const shares = !!dataOk && (dataOk.sameDrive || dataOk.appOnDrive);

  const checkFolder = (p: string) => {
    setAgreed(false);
    finish.reset();
    folder.mutate(p);
  };
  const checkData = (p: string) => {
    setAgreed(false);
    finish.reset();
    data.mutate({ path: p, folder: folderOk?.path ?? null });
  };
  const missing = !folderOk
    ? 'Choose and check your title folder first.'
    : !dataOk
      ? 'Check the data folder first.'
      : shares && !agreed
        ? 'Tick the box above first.'
        : null;

  return (
    <main className="h-full overflow-y-auto">
      <title>Set up JavVault</title>
      <div className="mx-auto max-w-176 px-4 py-10">
        <Mark className="mb-4 h-9 w-13.5" />
        <h1 className="m-0 font-display text-2xl font-bold">Welcome to JavVault</h1>
        <p className="mt-2 mb-0">
          Choose two folders to get started. You can change both later in Settings.
        </p>

        <Step
          title="1. Your titles"
          help="The folder with your videos. JavVault only reads it: it never writes, renames, moves or deletes anything in it, unless you let it add English subtitles later in Settings."
          onCheck={() => checkFolder(path)}
        >
          <PathField
            label="Title folder"
            value={path}
            checking={folder.isPending && folderNow}
            error={(folderNow && folder.error?.message) || null}
            onCheck={checkFolder}
            onChange={(v) => {
              setPath(v);
              finish.reset();
            }}
          />
          <div role="status" className={folderOk ? '' : 'sr-only'}>
            {folderOk && <FoundVideos check={folderOk} />}
          </div>
          <Choice legend="What’s in it?" value={type} options={TYPES} onChange={setType} />
          {type === 'nonvr' && <p className="m-0 text-sm text-text-muted">{NO_VR}</p>}
          <OnlyIds checked={onlyIds} onChange={setOnlyIds} />
          <SkipList {...skips.props} />
        </Step>

        <Step
          title="2. JavVault’s own data"
          help="Covers, previews, details and your own changes. Pick an empty folder or the data folder of an earlier JavVault, or type the name of a new one, like D:\JavVault data."
          onCheck={() => checkData(dataDir)}
        >
          {suggested.dataDirFixed ? (
            <div>
              <p className="m-0 font-mono text-sm break-all">{dataDir}</p>
              <p className="mt-2 mb-3 text-sm text-text-muted">
                Set by JAVVR_DATA_DIR, outside JavVault. Change it there, then open JavVault again.
              </p>
              <button type="submit" className="btn" disabled={data.isPending}>
                Check
              </button>
              {dataNow && data.error && (
                <p role="alert" className="mt-2 mb-0 text-sm text-danger">
                  {data.error.message}
                </p>
              )}
            </div>
          ) : (
            <PathField
              label="Data folder"
              example="D:\JavVault data"
              value={dataDir}
              checking={data.isPending && dataNow}
              error={(dataNow && data.error?.message) || null}
              onCheck={checkData}
              onChange={(v) => {
                setDataDir(v);
                finish.reset();
              }}
            />
          )}
          <div role="status" className={dataOk ? 'grid gap-3 text-sm' : 'sr-only'}>
            {dataOk && (
              <>
                <p className="m-0 flex items-start gap-2" data-testid="data-check">
                  <CheckCircle size={18} aria-hidden className="mt-0.5 shrink-0 text-success" />
                  {dataOk.existing
                    ? 'This folder has the data of an earlier JavVault. It will be used again. If its titles came from more than one folder, add the others in Settings.'
                    : `This folder can be used. ${bytes(dataOk.free)} free on its drive.`}
                </p>
                {shares && (
                  <p className="m-0">
                    {dataOk.sameDrive
                      ? 'Your titles are on this drive too, so JavVault will write on it, but never inside your title folder. Keeping the data on another drive is safer still.'
                      : 'JavVault itself is on the drive of your titles and keeps a small settings file beside it. Everything else goes in the data folder, and nothing is ever written inside your title folder.'}
                  </p>
                )}
              </>
            )}
          </div>
          {shares && (
            <label className="flex min-h-6 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              JavVault may write on the drive of my titles
            </label>
          )}
        </Step>

        <div className="mt-8 border-t border-border pt-5">
          <button
            type="button"
            className="btn-primary h-10"
            disabled={!!missing || skips.props.disabled || finish.isPending}
            aria-describedby="setup-missing"
            onClick={() =>
              folderOk &&
              dataOk &&
              finish.mutate({
                folder: folderOk.path,
                type,
                onlyIds,
                skip: skips.all,
                dataDir: dataOk.path,
                sameDrive: shares && agreed,
              })
            }
          >
            {finish.isPending ? 'Starting…' : 'Start JavVault'}
          </button>
          <p id="setup-missing" className="mt-2 mb-0 text-sm text-text-muted">
            {missing ?? 'JavVault then looks for titles in your folder.'}
          </p>
          {finish.error && (
            <p role="alert" className="mt-2 mb-0 flex items-start gap-2 text-sm text-danger">
              <WarningCircle size={18} aria-hidden className="mt-0.5 shrink-0" />
              {finish.error.message}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
