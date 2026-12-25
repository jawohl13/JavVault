import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../api/client';
import type { CloudService, SubtitlePrograms } from '../api/types';
import { count } from '../lib/format';
import { Failed, useChange } from '../lib/subtitle-change';
import { field } from './Folders';

interface Row {
  s: CloudService;
  /** What was tested before no longer counts. */
  onChange: () => void;
}

function Key({ s, onChange }: Row) {
  const change = useChange();
  /** What is being typed; null: a key is saved, and stays. */
  const [draft, setDraft] = useState<string | null>(s.hasKey ? null : '');
  const replace = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLInputElement>(null);
  /** The button that was pressed goes away. */
  const show = (next: string | null) => {
    setDraft(next);
    requestAnimationFrame(() => (next === null ? replace : box).current?.focus());
  };
  if (draft === null) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 mr-2">{s.name} API key: saved.</p>
        <button ref={replace} type="button" className="btn" onClick={() => show('')}>
          Replace key
        </button>
        <button
          type="button"
          className="btn"
          disabled={change.isPending}
          onClick={() => {
            onChange();
            change.mutate(
              { account: { provider: s.id, key: null } },
              { onSuccess: () => show('') },
            );
          }}
        >
          Remove key
        </button>
        <Failed error={change.error} />
      </div>
    );
  }
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onChange();
        change.mutate({ account: { provider: s.id, key: draft } }, { onSuccess: () => show(null) });
      }}
    >
      <label className="font-medium" htmlFor="cloud-key">
        {s.name} API key
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          ref={box}
          id="cloud-key"
          type="password"
          className={field}
          value={draft}
          spellCheck={false}
          autoComplete="off"
          aria-describedby="cloud-key-hint"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="btn" disabled={!draft.trim() || change.isPending}>
          {change.isPending ? 'Checking…' : 'Save key'}
        </button>
        {s.hasKey && (
          <button type="button" className="btn" onClick={() => show(null)}>
            Cancel
          </button>
        )}
      </div>
      <p id="cloud-key-hint" className="m-0 text-sm text-text-muted">
        <a href={s.keysAt} target="_blank" rel="noreferrer" className="text-text underline">
          Get a key from {s.name}
        </a>
        . It is saved on this PC, in JavVault’s own data.
      </p>
      <Failed error={change.error} />
    </form>
  );
}

function Model({ s, onChange }: Row) {
  const change = useChange();
  const [draft, setDraft] = useState<string | null>(null);
  const { data } = useQuery({
    queryKey: ['cloud-models', s.id],
    queryFn: api.cloudModels,
  });
  const save = (model: string | null) => {
    onChange();
    change.mutate({ account: { provider: s.id, model } }, { onSuccess: () => setDraft(null) });
  };
  const unknown = !!data?.models.length && !data.models.includes(s.model);
  const text = draft ?? s.model;
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save(text);
      }}
    >
      <label className="font-medium" htmlFor="cloud-model">
        {s.name} model
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="cloud-model"
          className={field}
          list="cloud-models"
          value={text}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setDraft(e.target.value)}
        />
        <datalist id="cloud-models">
          {data?.models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <button
          type="submit"
          className="btn"
          disabled={!text.trim() || text.trim() === s.model || change.isPending}
        >
          Use this model
        </button>
        {s.model !== s.defaultModel && (
          <button
            type="button"
            className="btn"
            disabled={change.isPending}
            onClick={() => save(null)}
          >
            Back to {s.defaultModel}
          </button>
        )}
      </div>
      {unknown && (
        <p role="status" className="m-0 text-sm">
          {s.model} isn’t in the list of {s.name}. Test it before you make subtitles.
        </p>
      )}
      <Failed error={change.error} />
    </form>
  );
}

/** What is used of the free characters of this month. */
function Usage({ s }: { s: CloudService }) {
  const { data } = useQuery({
    queryKey: ['cloud-models', s.id],
    queryFn: api.cloudModels,
    staleTime: 0,
  });
  if (!data?.usage) return null;
  const { used, limit } = data.usage;
  return (
    <p className="m-0 text-sm">
      {count(used)} of {count(limit)} characters used this month. A video has about 4,000.
    </p>
  );
}

/** The API key and the model of the cloud service that translates. */
export function CloudAccount({ p, onChange }: { p: SubtitlePrograms; onChange: () => void }) {
  const s = p.cloud.find((c) => c.id === p.provider);
  if (!s) return null;
  return (
    <div className="grid gap-4">
      <p className="m-0 text-sm text-text-muted">
        The Japanese text of each video is sent to {s.name}
        {s.id === 'deepl'
          ? '. A key of the free plan (DeepL API Free) stops when the characters of the month are used up.'
          : ', which can charge you for it. Some services refuse adult text.'}{' '}
        The video and its name stay on this PC.
      </p>
      <Key key={s.id} s={s} onChange={onChange} />
      {s.hasKey &&
        (s.defaultModel ? (
          <Model key={`${s.id} model`} s={s} onChange={onChange} />
        ) : (
          <Usage s={s} />
        ))}
    </div>
  );
}
