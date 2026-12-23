import { WarningCircle } from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { SignInProblem } from '../api/types';
import { Mark } from '../components/Logo';
import { useDocumentPrefs } from '../lib/hooks';
import { useSession } from '../lib/session';
import { RemoteApp } from './RemoteApp';

const WHERE = 'It’s on the PC, in Settings, under Watch on other devices.';

/** The code a phone's camera read from the PC's screen, once. It doesn't stay in the address. */
function takeCode(): string | null {
  const code = /^#k=([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
  if (code) window.history.replaceState(window.history.state, '', window.location.pathname);
  return code;
}

function PinScreen({ first }: { first: ReactNode }) {
  const client = useQueryClient();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  // Until something was typed: why this screen is here, which may arrive a moment later.
  const [own, setMessage] = useState<ReactNode>(undefined);
  const message = own === undefined ? first : own;
  /** How long there is to wait, in ms. */
  const [wait, setWait] = useState(0);
  const field = useRef<HTMLInputElement>(null);

  // The button comes back by itself when the wait is over.
  useEffect(() => {
    if (!wait) return;
    const timer = setTimeout(() => {
      setWait(0);
      setMessage(null);
    }, wait);
    return () => clearTimeout(timer);
  }, [wait]);

  const refused = (p: Partial<SignInProblem>, fallback: string): ReactNode => {
    if (p.problem === 'wait' && p.wait) {
      setWait(p.wait);
      const time = new Date(Date.now() + p.wait).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
      });
      return `Too many wrong PINs. Try again at ${time}.`;
    }
    if (p.problem === 'pin') {
      return p.left === 1
        ? 'That PIN isn’t right. One more try, then you have to wait 5 minutes.'
        : `That PIN isn’t right. ${WHERE}`;
    }
    return fallback;
  };

  const submit = async () => {
    if (busy || wait) return;
    if (!/^\d{6,8}$/.test(pin.trim())) {
      setMessage(`Type the 6 digits of the PIN. ${WHERE}`);
      field.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await api.signIn({ pin: pin.trim() });
      await client.invalidateQueries();
      useSession.setState({ signedIn: true, ended: false });
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      setMessage(refused(err instanceof ApiError ? (err.body as SignInProblem) : {}, text));
      setBusy(false);
      field.current?.focus();
      field.current?.select();
    }
  };

  return (
    <main className="grid h-full place-items-center overflow-y-auto p-6">
      <title>Library</title>
      <form
        data-testid="pin-form"
        className="grid w-full max-w-80 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Mark className="h-9 w-13.5" />
        <h1 className="m-0 font-display text-xl font-bold">Sign in</h1>
        <label className="grid gap-2">
          <span>PIN from the PC</span>
          <input
            ref={field}
            data-testid="pin-input"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            type="text"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={8}
            aria-describedby={message ? 'pin-message' : undefined}
            className="h-12 w-full rounded-md border border-border-strong bg-surface-2 px-4 font-mono text-lg! tracking-[0.3em]"
          />
        </label>
        <div role="alert">
          {message && (
            <p
              id="pin-message"
              data-testid="pin-error"
              className="m-0 flex items-start gap-2 text-sm"
            >
              <WarningCircle size={20} aria-hidden className="shrink-0 text-danger" />
              <span>{message}</span>
            </p>
          )}
        </div>
        <button type="submit" className="btn-primary" disabled={busy || wait > 0}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="m-0 text-sm text-text-muted">
          Easier: point the phone’s camera at the code in Settings on the PC.
        </p>
        <a href="/headset" className="btn-text min-h-11 text-sm">
          On a Quest? Use HereSphere or DeoVR ›
        </a>
      </form>
    </main>
  );
}

/**
 * Signs in with the code from the address, or finds out whether this phone was signed in already.
 * Answers what is wrong, if anything. `signedIn` stays unknown while the PC can't be reached.
 */
async function begin(code: string | null): Promise<string | null> {
  let problem: string | null = null;
  try {
    if (code) {
      try {
        await api.signIn({ code });
        useSession.setState({ signedIn: true });
        return null;
      } catch (err) {
        // Only an answer from the PC says something about the code.
        if (!(err instanceof ApiError) || err.status !== 401) throw err;
        problem = err.message;
      }
    }
    // A used code doesn't matter on a phone that is signed in.
    const { signedIn } = await api.session();
    useSession.setState({ signedIn });
    return signedIn ? null : problem;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** The app on a phone or tablet: the PIN first, then the library. */
export function RemoteStart() {
  useDocumentPrefs();
  const { signedIn, ended } = useSession();
  const [problem, setProblem] = useState<string | null>(null);
  const [code] = useState(takeCode);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    setProblem(await begin(code));
    setBusy(false);
  };
  const first = useEffectEvent(() => void start());
  useEffect(() => first(), []);
  if (signedIn === null) {
    return (
      <main className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center">
        <title>Library</title>
        <div role="alert">
          {problem && (
            <p data-testid="unreachable" className="m-0">
              {problem}
            </p>
          )}
        </div>
        {problem && (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void start()}
          >
            Try again
          </button>
        )}
      </main>
    );
  }
  if (signedIn) return <RemoteApp />;
  return (
    <PinScreen
      first={
        ended ? 'You were signed out, because the PIN was changed. Type the new one.' : problem
      }
    />
  );
}
