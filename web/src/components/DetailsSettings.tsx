import { CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import type { SettingsInfo } from '../api/types';
import { Choice } from './Choice';
import { field } from './Folders';
import type { Save } from './PlayerSettings';
import { More, Setting } from './SettingsParts';

/** JavVault looks after FlareSolverr itself, so there is nothing to do here unless it fails. */
function Helper() {
  const client = useQueryClient();
  const { data: h } = useQuery({
    queryKey: ['helper'],
    queryFn: api.helper,
    refetchInterval: 2000,
  });
  const start = useMutation({
    mutationFn: api.startHelper,
    onSuccess: () => client.invalidateQueries({ queryKey: ['helper'] }),
  });
  if (!h) return null;
  const Icon = h.state === 'failed' ? WarningCircle : h.state === 'on' ? CheckCircle : null;
  return (
    <div className="setting">
      <p className="m-0 flex items-start gap-2" role="status">
        {Icon && (
          <Icon
            size={20}
            aria-hidden
            className={`mt-0.5 shrink-0 ${h.state === 'on' ? 'text-success' : 'text-danger'}`}
          />
        )}
        {h.message}
      </p>
      {h.percent !== null && (
        <div className="flex max-w-160 items-center gap-3">
          <progress
            className="h-2 flex-1 accent-accent"
            max={100}
            value={h.percent}
            aria-label="Download"
          />
          <span className="font-mono text-sm">{h.percent}%</span>
        </div>
      )}
      {(h.state === 'failed' || h.state === 'idle') && (
        <button
          type="button"
          className="btn justify-self-start"
          disabled={start.isPending}
          onClick={() => start.mutate()}
        >
          {h.state === 'failed' ? 'Try again' : 'Start'}
        </button>
      )}
    </div>
  );
}

function Flaresolverr({ s, save }: { s: SettingsInfo; save: Save }) {
  const [url, setUrl] = useState(s.flaresolverrUrl);
  const [result, setResult] = useState<string | null>(null);
  const test = useMutation({
    mutationFn: () => api.testFlaresolverr(url),
    onSuccess: (r) => setResult(r.ok ? 'FlareSolverr answers.' : 'No answer.'),
    onError: (err) => setResult(err.message),
  });
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save({ flaresolverrUrl: url });
      }}
    >
      <label className="font-medium" htmlFor="flaresolverr">
        FlareSolverr address
      </label>
      <p className="m-0 -mt-2 text-sm text-text-muted">
        Only if you run your own FlareSolverr somewhere else.
      </p>
      <input
        id="flaresolverr"
        className={field}
        value={url}
        onChange={(e) => {
          setUrl(e.target.value);
          setResult(null);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" onClick={() => test.mutate()}>
          Test
        </button>
        <button type="submit" className="btn">
          Save address
        </button>
        <p className="m-0 text-sm" aria-live="polite">
          {test.isPending ? 'Testing…' : result}
        </p>
      </div>
    </form>
  );
}

/** Settings › Details and pictures: rows of the card. */
export function DetailsSettings({ s, save }: { s: SettingsInfo; save: Save }) {
  return (
    <>
      <Helper />
      <Setting
        label="Pictures per video"
        help="For previews made from now on. 12 takes about 7 seconds per video."
      >
        <Choice
          legend="Pictures per video"
          hideLegend
          value={s.framesPerPart}
          options={[6, 12, 24].map((n) => ({ value: n, label: String(n) }))}
          onChange={(n) => void save({ framesPerPart: n })}
        />
      </Setting>
      <More summary="Advanced">
        <p className="m-0 max-w-[70ch] text-text-muted">
          Details come from r18.dev, and from JavCodex, JAVLibrary or JavDB for what it doesn’t
          have. A small program, FlareSolverr, helps with that. It starts and stops with JavVault.
        </p>
        <Flaresolverr s={s} save={save} />
      </More>
    </>
  );
}
