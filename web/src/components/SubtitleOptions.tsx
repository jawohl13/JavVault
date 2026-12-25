import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../api/client';
import type { SubtitlePrograms } from '../api/types';
import { Failed, useChange } from '../lib/subtitle-change';
import { useSubtitlePrograms } from '../lib/subtitles';
import { CloudAccount } from './CloudAccount';
import { field } from './Folders';
import { More } from './SettingsParts';

const OTHER = '…';
/** Before the name of a cloud service, in the list with the models. */
const CLOUD = 'cloud ';

/** What translates: a model in Ollama, or a cloud service. */
function Translator({ p }: { p: SubtitlePrograms }) {
  const change = useChange();
  const test = useMutation({ mutationFn: api.testTranslator });
  /** The name being typed; null: one from the list. */
  const [other, setOther] = useState<string | null>(null);
  /** Gets the focus when the button that had it goes away. */
  const list = useRef<HTMLSelectElement>(null);
  const own = p.defaults.model;
  const listed = [...new Set([p.model, ...p.models])].filter((m) => m !== own);
  const choose = (what: { model: string | null } | { provider: string }) => {
    test.reset();
    const typed = other !== null;
    const onSuccess = () => {
      setOther(null);
      if (typed) requestAnimationFrame(() => list.current?.focus());
    };
    change.mutate({ provider: null, ...what }, { onSuccess });
  };
  return (
    <div className="setting">
      <div className="setting-side grid gap-x-8 gap-y-3">
        <div>
          <label className="font-medium" htmlFor="translator">
            Translator
          </label>
          <p className="setting-help">
            A model in Ollama on this PC, or a cloud service with your own API key.
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <select
            ref={list}
            id="translator"
            className="h-10 max-w-full rounded-md border border-border-strong bg-surface-2 px-3"
            value={other !== null ? OTHER : p.provider ? CLOUD + p.provider : p.model}
            disabled={change.isPending}
            onChange={(e) => {
              const v = e.target.value;
              if (v === OTHER) setOther('');
              else {
                setOther(null);
                if (v.startsWith(CLOUD)) choose({ provider: v.slice(CLOUD.length) });
                else choose({ model: v === own ? null : v });
              }
            }}
          >
            <optgroup label="On this PC">
              <option value={own}>PLaMo (what JavVault comes with)</option>
              {listed.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              <option value={OTHER}>Another model…</option>
            </optgroup>
            <optgroup label="Cloud AI">
              {p.cloud.map((c) => (
                <option key={c.id} value={CLOUD + c.id}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          </select>
          {other === null && p.translator === 'ready' && (
            <button
              type="button"
              className="btn"
              disabled={test.isPending || change.isPending}
              onClick={() => test.mutate()}
            >
              {test.isPending ? 'Testing…' : 'Test it'}
            </button>
          )}
        </div>
      </div>
      {other !== null && (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            choose({ model: other });
          }}
        >
          <label className="font-medium" htmlFor="translator-name">
            Name of the model
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="translator-name"
              className={field}
              value={other}
              placeholder="translategemma:4b"
              spellCheck={false}
              autoComplete="off"
              aria-describedby="translator-name-hint"
              onChange={(e) => setOther(e.target.value)}
            />
            <button type="submit" className="btn" disabled={!other.trim() || change.isPending}>
              Use this model
            </button>
          </div>
          <p id="translator-name-hint" className="m-0 text-sm text-text-muted">
            As it is called on ollama.com, or hf.co/… for one on Hugging Face. If it isn’t on this
            PC yet, you can download it next.
          </p>
        </form>
      )}
      <Failed error={change.error} />
      {other === null && <CloudAccount p={p} onChange={test.reset} />}
      <div aria-live="polite" className="empty:-mt-3">
        {test.isPending && (
          <p className="m-0 text-sm text-text-muted">
            Translating three lines. This can take a minute.
          </p>
        )}
        {test.data && (
          <dl className="m-0 grid gap-2 text-sm">
            {test.data.lines.map(({ ja, en }) => (
              <div key={ja}>
                <dt lang="ja" className="text-text-muted">
                  {ja}
                </dt>
                <dd className={`m-0 ${en ? '' : 'text-danger'}`}>{en ?? 'No usable answer.'}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <Failed error={test.error} />
    </div>
  );
}

/** The command that writes down the Japanese. */
function Command({ p }: { p: SubtitlePrograms }) {
  const change = useChange();
  /** What is being typed; null: what is saved. */
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const text = draft ?? p.command;
  const own = p.defaults.command;
  const save = (command: string | null) => {
    box.current?.focus(); // the button goes away
    change.mutate({ command }, { onSuccess: () => setDraft(null) });
  };
  const leftOut = change.data?.leftOut ?? [];
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save(text);
      }}
    >
      <label className="font-medium" htmlFor="whisperjav-command">
        WhisperJAV command
      </label>
      <textarea
        ref={box}
        id="whisperjav-command"
        className="w-full rounded-md border border-border-strong bg-surface-2 p-3 font-mono text-sm"
        rows={Math.min(20, Math.max(6, text.split('\n').length + 1))}
        value={text}
        spellCheck={false}
        autoCapitalize="off"
        aria-describedby="whisperjav-command-hint"
        onChange={(e) => {
          setDraft(e.target.value);
          if (!change.isPending) change.reset();
        }}
      />
      <p id="whisperjav-command-hint" className="m-0 text-sm text-text-muted">
        You can paste your own command here. JavVault fills in the video and where the files go, and
        does the translating. If WhisperJAV is somewhere else, start with the full path of
        whisperjav.exe between quotes.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          className="btn"
          disabled={change.isPending || draft === null || draft === p.command}
        >
          Save command
        </button>
        {(p.command !== own || text !== own) && (
          <button
            type="button"
            className="btn"
            disabled={change.isPending}
            onClick={() => save(null)}
          >
            Back to JavVault’s own
          </button>
        )}
      </div>
      <p role="status" className="m-0 text-sm empty:hidden">
        {change.isPending && 'Asking WhisperJAV if it knows these options…'}
        {change.data &&
          `Saved. ${leftOut.length ? `Left out, because JavVault decides that: ${leftOut.join(', ')}.` : ''}`}
      </p>
      <Failed error={change.error} />
    </form>
  );
}

/** Settings › English subtitles: what listens and what translates. */
export function SubtitleOptions() {
  const { data: p } = useSubtitlePrograms(true);
  if (!p) return null;
  return (
    <>
      <Translator p={p} />
      <More
        summary={`WhisperJAV command: ${p.command === p.defaults.command ? 'JavVault’s own' : 'your own'}`}
      >
        <Command p={p} />
      </More>
    </>
  );
}
