import { CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { api } from '../api/client';
import type { FolderInfo, SettingsInfo } from '../api/types';
import { estimate, plural } from '../lib/format';
import { refreshLibrary, useAction, useStatus } from '../lib/hooks';
import { useSubtitlePrograms } from '../lib/subtitles';
import { LoadError } from './LoadError';
import { More, SwitchSetting } from './SettingsParts';
import { SubtitleOptions } from './SubtitleOptions';

function Need({ ok, children }: { ok: boolean; children: ReactNode }) {
  const Icon = ok ? CheckCircle : WarningCircle;
  return (
    <li className="flex items-start gap-2">
      <Icon
        size={20}
        aria-hidden
        className={`mt-0.5 shrink-0 ${ok ? 'text-success' : 'text-danger'}`}
      />
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/** The programs that do the work. They are the user's own; only the translator can be fetched. */
function Programs() {
  const client = useQueryClient();
  const { data: p, error, isFetching, refetch } = useSubtitlePrograms(true);
  const download = useMutation({
    mutationFn: api.downloadTranslator,
    onSuccess: (next) => client.setQueryData(['subtitle-programs'], next),
  });
  if (!p && error && !isFetching) {
    return (
      <div className="setting">
        <LoadError error={error} onRetry={() => void refetch()} />
      </div>
    );
  }
  if (!p) return <p className="setting m-0 text-text-muted">Looking for what it needs…</p>;
  const { translator } = p;
  const about = (text: string) => <span className="text-text-muted">{text}</span>;
  const name = p.model === p.defaults.model ? 'PLaMo' : p.model;
  const cloud = p.cloud.find((c) => c.id === p.provider)?.name;
  const loading = p.download && !p.download.error ? p.download : null;
  return (
    <div className="setting">
      <h3 className="m-0 text-base font-medium">What it needs</h3>
      <ul className="m-0 grid list-none gap-2 p-0" aria-live="polite">
        <Need ok={p.whisperjav}>
          {p.whisperjav ? (
            <>WhisperJAV: found. {about('It writes down the Japanese.')}</>
          ) : (
            'JavVault can’t find WhisperJAV on this PC. Install it, then check again.'
          )}
        </Need>
        {cloud ? (
          <Need ok={translator === 'ready'}>
            {translator === 'ready' ? (
              <>
                {cloud}: has an API key. {about('It translates, over the internet.')}
              </>
            ) : (
              `${cloud} needs an API key. Enter it below, under Translator.`
            )}
          </Need>
        ) : (
          <Need ok={translator !== 'off'}>
            {translator === 'off' ? (
              'Ollama isn’t running. Start it (or install it), then check again.'
            ) : (
              <>Ollama: running. {about('It runs the translator.')}</>
            )}
          </Need>
        )}
        {!cloud && translator !== 'off' && (
          <Need ok={translator === 'ready'}>
            {translator === 'ready' ? (
              <>Translator: {name} is on this PC.</>
            ) : loading ? (
              'Downloading the translator…'
            ) : (
              `The translator (${name}) isn’t on this PC yet.`
            )}
          </Need>
        )}
      </ul>
      {loading && (
        <div className="flex max-w-160 items-center gap-3">
          <progress
            className="h-2 flex-1 accent-accent"
            max={100}
            value={loading.percent}
            aria-label="Download"
          />
          <span className="font-mono text-sm">{Math.floor(loading.percent)}%</span>
        </div>
      )}
      {(p.download?.error || download.error) && (
        <p role="alert" className="m-0 text-danger">
          {p.download?.error ?? download.error?.message}
        </p>
      )}
      {!loading && !(p.whisperjav && translator === 'ready') && (
        <div className="flex flex-wrap gap-2">
          {translator === 'missing' && (
            <button
              type="button"
              className="btn"
              disabled={download.isPending}
              onClick={() => download.mutate()}
            >
              Download the translator
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            Check again
          </button>
        </div>
      )}
    </div>
  );
}

function FolderBox({ folder: f, disabled }: { folder: FolderInfo; disabled: boolean }) {
  const client = useQueryClient();
  const act = useAction();
  // What was just clicked, shown until the server has answered.
  const [wanted, setWanted] = useState<boolean | null>(null);
  const change = useMutation({
    mutationFn: (addSubtitles: boolean) => api.changeFolder(f.path, { addSubtitles }),
    onSuccess: () => refreshLibrary(client),
    onSettled: () => setWanted(null),
    onError: (err) => act(async () => Promise.reject(err)),
  });
  return (
    <label className="flex min-h-8 flex-wrap items-center gap-x-2">
      <input
        type="checkbox"
        className="size-4 accent-accent"
        checked={wanted ?? f.addSubtitles}
        disabled={disabled || change.isPending}
        onChange={(e) => {
          setWanted(e.target.checked);
          change.mutate(e.target.checked);
        }}
      />
      <span className="font-mono text-sm break-all">{f.path}</span>
      <span className="text-sm text-text-muted">
        {f.available
          ? `${plural(f.noEnglish, 'video')} without English`
          : 'not available right now'}
      </span>
    </label>
  );
}

/** Settings › English subtitles: rows of the card. Off until it is turned on. */
export function Subtitles({ s }: { s: SettingsInfo }) {
  const client = useQueryClient();
  const act = useAction();
  const { data: status } = useStatus();
  // What was just clicked, shown until the server has answered.
  const [wanted, setWanted] = useState<boolean | null>(null);
  const change = useMutation({
    mutationFn: api.enableSubtitles,
    onSettled: async () => {
      await refreshLibrary(client);
      setWanted(null);
    },
    onError: (err) => act(async () => Promise.reject(err)),
  });
  const subtitles = status?.subtitles;
  if (!subtitles) return null;
  const on = wanted ?? subtitles.enabled;
  const { waiting } = subtitles.counts;
  // A folder can't be changed while something reads it.
  const locked = !!status.job.running || status.job.external || status.scraper.queue.length > 0;
  return (
    <>
      <SwitchSetting
        label="Make English subtitles"
        help="Adds a button to the library and to each title."
        testId="subtitles-switch"
        checked={on}
        onChange={(v) => {
          setWanted(v);
          change.mutate(v);
        }}
      />
      {!on && waiting > 0 && (
        <p className="setting m-0 text-sm text-text-muted">
          Off. {plural(waiting, 'video')} {waiting === 1 ? 'stays' : 'stay'} in the queue.
        </p>
      )}
      {on && (
        <>
          <Programs />
          <div className="px-4 py-4 sm:px-5">
            <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0">
              <legend className="sr-only">Folders where JavVault may save subtitles</legend>
              <p className="m-0 text-base font-medium" aria-hidden="true">
                Folders where JavVault may save subtitles
              </p>
              <p className="mt-1 mb-2 text-sm text-text-muted">
                ABC-101.mp4 gets ABC-101.srt beside it. If that file is there already, JavVault
                keeps a copy in its own data first.
              </p>
              {s.folders.map((f) => (
                <FolderBox key={f.path} folder={f} disabled={locked} />
              ))}
              {!s.folders.some((f) => f.addSubtitles) && (
                <p className="mt-2 mb-0 text-sm">
                  Tick at least one folder. Until then no subtitles can be saved.
                </p>
              )}
              {locked && (
                <p className="mt-2 mb-0 text-sm text-text-muted">
                  An update is running. You can change this when it’s done.
                </p>
              )}
            </fieldset>
          </div>
          <More summary="When is a file replaced?">
            <p className="m-0 max-w-[70ch]">
              When it isn’t English, or when you choose a title that has English. Nothing else in
              these folders is ever changed.
            </p>
          </More>
          <SubtitleOptions />
          <p className="setting m-0 text-sm text-text-muted">
            One video at a time.{' '}
            {subtitles.speed === null
              ? 'How long that takes depends on this PC, and is known after the first video.'
              : `A 35-minute video takes about ${estimate(35 * 60 * subtitles.speed)}.`}{' '}
            The PC stays awake while it works. A change counts from the next video on.
          </p>
        </>
      )}
    </>
  );
}
