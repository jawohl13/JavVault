import {
  CheckCircle,
  Copy,
  WarningCircle,
  WarningOctagon,
  WifiHigh,
  WifiSlash,
} from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { HeadsetState } from '../api/types';
import { ago, headsetApps } from '../lib/format';
import { useAction } from '../lib/hooks';
import { HeadsetFolders } from './HeadsetFolders';
import { More, SwitchSetting } from './SettingsParts';
import { SignInCode } from './SignInCode';

function useNow(every: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

const hostOf = (ip: string) => ip.replace(/^::ffff:/i, '');

/** One status line: icon and words, never colour alone. `key` changes only with the state. */
function headsetStatus(
  h: HeadsetState,
  now: number,
): { key: string; icon: ReactNode; text: ReactNode } {
  if (h.error) {
    return {
      key: 'error',
      icon: <WarningOctagon size={20} aria-hidden className="text-danger" />,
      text: h.error.includes('already used')
        ? `Couldn’t start: another program is using port ${h.port}.`
        : h.error,
    };
  }
  if (h.lockedUntil) {
    return {
      key: 'locked',
      icon: <WarningCircle size={20} aria-hidden className="text-danger" />,
      text: `Too many wrong PINs, so nobody can sign in until ${new Date(h.lockedUntil).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Make a new PIN if you didn’t type them.`,
    };
  }
  if (h.addresses.length === 0) {
    return {
      key: 'offline',
      icon: <WifiSlash size={20} aria-hidden className="text-danger" />,
      text: 'This PC isn’t on a network right now, so other devices can’t reach it.',
    };
  }
  if (h.wrongPin) {
    return {
      key: `wrong-${h.wrongPin.ip}`,
      icon: <WarningCircle size={20} aria-hidden className="text-danger" />,
      text: `Someone typed a wrong PIN ${h.wrongPin.count === 1 ? 'once' : `${h.wrongPin.count} times`} from ${hostOf(h.wrongPin.ip)}, ${ago(h.wrongPin.at, now)}.`,
    };
  }
  if (h.lastSeen) {
    return {
      key: `seen-${h.lastSeen.ip}`,
      icon: <CheckCircle size={20} aria-hidden className="text-success" />,
      text: `${/^(HereSphere|DeoVR|Headset)$/.test(h.lastSeen.app) ? 'Headset' : h.lastSeen.app} connected ${ago(h.lastSeen.at, now)} from ${hostOf(h.lastSeen.ip)}`,
    };
  }
  return {
    key: 'waiting',
    icon: <WifiHigh size={20} aria-hidden className="text-text-muted" />,
    text: h.phones
      ? 'Waiting for a device to connect.'
      : 'Waiting for the headset. Type the address below in HereSphere or DeoVR.',
  };
}

/** Settings › Watch on other devices: rows of the card. */
export function OtherDevices() {
  const client = useQueryClient();
  const act = useAction();
  const { data: h } = useQuery({
    queryKey: ['headset'],
    queryFn: api.headset,
    refetchInterval: (q) => (q.state.data?.enabled || q.state.data?.phones ? 5000 : false),
  });
  const now = useNow(30_000);
  const [said, setSaid] = useState('');
  // What was just clicked, shown until the server has answered.
  const [wanted, setWanted] = useState<{ enabled?: boolean; phones?: boolean }>({});
  const change = useMutation({
    mutationFn: api.setHeadset,
    // A status that was asked for before the change must not overwrite its result.
    onMutate: () => client.cancelQueries({ queryKey: ['headset'] }),
    onSettled: () => setWanted({}),
    onSuccess: (next, vars) => {
      client.setQueryData(['headset'], next);
      if (vars.newPin) setSaid('New PIN made. Every device will ask for it again.');
      else setSaid(next.enabled || next.phones ? '' : 'Off.');
    },
    onError: (err) => act(async () => Promise.reject(err)),
  });
  // Announced when the state changes, not when "2 minutes ago" ticks on.
  const on = !!(h?.enabled || h?.phones);
  const status = h && on ? headsetStatus(h, now) : null;
  const statusKey = status?.key;
  const [announced, setAnnounced] = useState(statusKey);
  const [announce, setAnnounce] = useState('');
  if (statusKey !== announced) {
    setAnnounced(statusKey);
    setAnnounce(typeof status?.text === 'string' ? status.text : '');
    setSaid('');
  }

  if (h === undefined) return null;
  if (h === null) {
    return <p className="setting m-0 text-text-muted">Not available in this version.</p>;
  }
  const [address, ...others] = h.addresses;
  const pin = h.pin ?? '';

  return (
    <>
      {(
        [
          ['enabled', 'Quest headset', 'VR titles, in HereSphere and DeoVR'],
          ['phones', 'Phones and tablets', 'In the browser'],
        ] as const
      ).map(([key, label, how]) => (
        <SwitchSetting
          key={key}
          label={label}
          help={change.isPending && change.variables?.[key] ? 'Starting…' : how}
          testId={key === 'phones' ? 'remote-phones-switch' : undefined}
          checked={wanted[key] ?? h[key]}
          busy={change.isPending}
          onChange={(v) => {
            setWanted({ ...wanted, [key]: v });
            change.mutate({ [key]: v });
          }}
        />
      ))}
      <div className="setting">
        <p className="sr-only" aria-live="polite">
          {said || announce}
        </p>
        {!on && (
          <p className="m-0 text-sm text-text-muted">Off. Other devices can’t reach JavVault.</p>
        )}
        {status && (
          <p className="m-0 flex items-start gap-2" data-testid="headset-status">
            <span className="mt-0.5 shrink-0">{status.icon}</span>
            <span>
              {status.text}
              {status.key === 'error' && (
                <button
                  type="button"
                  className="btn ml-3 h-8"
                  onClick={() => change.mutate({ enabled: h.enabled, phones: h.phones })}
                >
                  Try again
                </button>
              )}
            </span>
          </p>
        )}
        {on && !h.lastSeen && (
          <p className="m-0 text-sm text-text-muted">
            The first time, Windows may ask about Node.js and private networks. Choose Allow, or
            nothing can connect.
          </p>
        )}
      </div>
      {on && address && (
        <>
          {h.phones && (
            <div className="flex flex-wrap items-center gap-5 px-4 py-4 sm:px-5">
              <SignInCode size={160} />
              <div className="min-w-50 flex-1 basis-60">
                <p className="m-0 font-medium">Connect a phone or tablet</p>
                <p className="setting-help">
                  Point its camera at this code and open the link. The code works once and is then
                  replaced.
                </p>
                <p className="setting-help">
                  No camera? Go to{' '}
                  <b data-testid="phone-address" className="font-mono break-all text-text">
                    {address}
                  </b>{' '}
                  and type the PIN.
                </p>
              </div>
            </div>
          )}
          {h.enabled &&
            headsetApps(address).map((x, i) => (
              <div key={x.app} className="setting setting-side">
                <div className="min-w-0">
                  <p className="m-0 font-medium">Address for {x.app}</p>
                  <span
                    data-testid={`headset-address-${x.app.toLowerCase()}`}
                    className="font-mono text-md font-bold break-all"
                  >
                    {x.address}
                  </span>
                  {i === 0 && (
                    <p className="setting-help">
                      Type it into the address bar of the app’s web browser.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="btn justify-self-start"
                  aria-label={`Copy the ${x.app} address`}
                  onClick={() =>
                    act(async () => {
                      await navigator.clipboard.writeText(x.address);
                      return `Copied the ${x.app} address`;
                    })
                  }
                >
                  <Copy size={16} aria-hidden /> Copy
                </button>
              </div>
            ))}
          <div className="setting setting-side">
            <div className="min-w-0">
              <p className="m-0 font-medium">PIN</p>
              <span
                data-testid="headset-pin"
                role="img"
                aria-label={`PIN ${pin.split('').join(' ')}`}
                className="font-mono text-lg font-bold tracking-[0.3em]"
              >
                {pin}
              </span>
              <p className="setting-help">
                {h.enabled && (
                  <>
                    In the headset, type <b className="text-text">quest</b> as the user name and
                    this PIN as the password.{' '}
                  </>
                )}
                A new PIN signs out every device.
              </p>
            </div>
            <button
              type="button"
              className="btn justify-self-start"
              disabled={change.isPending}
              onClick={() => change.mutate({ newPin: true })}
            >
              New PIN
            </button>
          </div>
        </>
      )}
      {h.enabled && <HeadsetFolders />}
      {on && others.length > 0 && (
        <More summary="Other addresses">
          <p className="m-0 text-text-muted">
            Doesn’t the address above open? Type one of these instead.
            {h.phones && ' A phone or tablet then asks for the PIN.'}
            {h.enabled && (
              <>
                {' '}
                For HereSphere, add <span className="font-mono">/heresphere</span> at the end.
              </>
            )}
          </p>
          <ul className="m-0 pl-5 font-mono">
            {others.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </More>
      )}
      {on && (
        <>
          <More summary="Is this safe?">
            <p className="m-0 max-w-[70ch]">
              Anyone on your home Wi-Fi who has the PIN can browse and watch. The connection isn’t
              encrypted, so only use it on a Wi-Fi you trust. Make a new PIN if you’ve shared it,
              and turn this off when you don’t need it.
            </p>
          </More>
          <More summary="Can’t connect?">
            <ol className="m-0 grid max-w-[70ch] list-decimal gap-1 pl-5">
              <li>
                The device and this PC must be on the same Wi-Fi. A guest network often doesn’t
                work, and a phone must not be on mobile data.
              </li>
              <li>Check that Windows Firewall allows Node.js on private networks.</li>
              <li>If you use a VPN on this PC or on the device, pause it.</li>
              <li>
                The address may change after your router restarts. Then scan the code again, or use
                the address shown above.
              </li>
              <li>“Not secure” in the phone’s browser is normal here.</li>
            </ol>
          </More>
        </>
      )}
    </>
  );
}
