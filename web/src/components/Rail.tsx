import {
  ArrowsClockwise,
  DeviceMobile,
  Eye,
  EyeSlash,
  FilmReel,
  GearSix,
  Goggles,
  type Icon,
  ListChecks,
  Tray,
  UsersThree,
} from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api } from '../api/client';
import type { HeadsetState } from '../api/types';
import { headsetApps } from '../lib/format';
import { useDismiss, useStatus } from '../lib/hooks';
import { usePrefs } from '../lib/store';
import { ON, ScopeSwitch } from './ScopeSwitch';
import { SignInCode } from './SignInCode';
import { UpdatePanel } from './UpdatePanel';

const ITEM =
  'relative flex min-h-14 w-15 [@media(max-height:660px)]:min-h-12 flex-col items-center justify-center gap-1 rounded-md px-0 py-1.5 text-center text-label leading-tight text-text-muted no-underline transition-colors duration-140 hover:bg-surface-2 hover:text-text';
/** The page you are on; what is switched on looks like `ON`. */
const ACTIVE = 'bg-accent-tint !text-accent-text';

const Line = () => (
  <div className="my-1.5 h-px w-10 shrink-0 bg-border [@media(max-height:660px)]:my-1" />
);

/** A number on an item of the rail. */
function RailCount({ n, what }: { n: number; what: string }) {
  return (
    n > 0 && (
      <span className="absolute top-1 right-0.5 min-w-5 rounded-full bg-accent px-1 text-xs leading-5 font-bold text-on-accent">
        {n > 99 ? '99+' : n}
        <span className="sr-only"> {what}</span>
      </span>
    )
  );
}

function RailLink({
  to,
  icon: I,
  label,
  active,
  badge,
  children,
}: {
  to: string;
  icon: Icon;
  label: string;
  active: boolean;
  badge?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Link
      to={to}
      className={`${ITEM} ${active ? ACTIVE : ''}`}
      aria-current={active ? 'page' : undefined}
    >
      {children ?? <I size={22} weight={active ? 'fill' : 'regular'} aria-hidden />}
      {label}
      {badge}
    </Link>
  );
}

function RailPopover({
  label,
  icon,
  children,
}: {
  label: string;
  icon: ReactNode;
  /** A function is given what closes the popover, for links. */
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={`${ITEM} ${open ? 'bg-surface-2 text-text' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {icon}
        {label}
      </button>
      {open && (
        <div className="popover fixed bottom-3 left-21 z-50 max-h-[calc(100vh-24px)] w-96 animate-rise overflow-y-auto p-5">
          {typeof children === 'function' ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  );
}

/** Goes round while nobody knows how long it takes (`value` null). */
function Ring({ value }: { value: number | null }) {
  const c = 2 * Math.PI * 9;
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      aria-hidden="true"
      className={value === null ? 'animate-spin' : ''}
    >
      <circle cx="11" cy="11" r="9" fill="none" stroke="var(--color-border)" strokeWidth="3" />
      <circle
        cx="11"
        cy="11"
        r="9"
        fill="none"
        stroke="var(--color-accent-text)"
        strokeWidth="3"
        strokeDasharray={`${c * Math.min(1, Math.max(0.03, value ?? 0.25))} ${c}`}
        transform="rotate(-90 11 11)"
      />
    </svg>
  );
}

/** How to connect a phone, and what to type in the headset. */
function HeadsetInfo({ headset: h, onLeave }: { headset: HeadsetState; onLeave: () => void }) {
  const pin = h.pin ?? '';
  const [address] = h.addresses;
  return (
    <>
      <h2 className="m-0 font-display text-lg font-bold">
        {h.phones ? 'Other devices can connect' : 'Headset access is on'}
      </h2>
      {h.phones && address && (
        <>
          <p className="mt-3 mb-2 text-sm text-text-muted">
            Phone or tablet: point its camera at this code.
          </p>
          <SignInCode size={160} />
          <p className="mt-2 mb-0 text-sm text-text-muted">Or go to</p>
          <p data-testid="rail-address-phone" className="m-0 font-mono font-bold break-all">
            {address}
          </p>
        </>
      )}
      {address && !h.enabled ? null : address ? (
        headsetApps(address).map((x) => (
          <div key={x.app}>
            <p className="mt-3 mb-0 text-sm text-text-muted">Address for {x.app}</p>
            <p
              data-testid={`rail-address-${x.app.toLowerCase()}`}
              className="m-0 font-mono font-bold break-all"
            >
              {x.address}
            </p>
          </div>
        ))
      ) : (
        <p className="mt-3 mb-0">No home network found (port {h.port}).</p>
      )}
      <p className="mt-3 mb-0 text-sm text-text-muted">PIN</p>
      <p className="m-0 font-mono text-lg font-bold tracking-[0.3em]">
        <span role="img" aria-label={`PIN ${pin.split('').join(' ')}`}>
          {pin}
        </span>
      </p>
      <p className="mt-3 mb-0 text-sm text-text-muted">
        {h.enabled
          ? 'In the headset: sign in with any user name and this PIN as the password.'
          : 'Type it on the phone when it asks.'}
      </p>
      <Link to="/settings#headset" className="btn-text mt-1 text-sm" onClick={onLeave}>
        {h.phones ? 'Settings' : 'Headset settings'} ›
      </Link>
    </>
  );
}

/** `covered`: something full-screen lies on top. */
export function Rail({ covered }: { covered: boolean }) {
  const { discreet, set } = usePrefs();
  const { pathname, search } = useLocation();
  const { data: status } = useStatus();
  const params = new URLSearchParams(search);
  const { data: headset } = useQuery({
    queryKey: ['headset'],
    queryFn: api.headset,
    refetchInterval: 30_000,
  });
  const job = status?.job;
  const busy = !!job?.running || !!job?.external;
  const previews = status ? status.counts.framesDone / Math.max(1, status.counts.parts) : 0;
  const progress = !job?.running ? previews : job.total ? job.done / job.total : null;
  const page = pathname.split('/')[1];
  const onActresses =
    page === 'actresses' || (pathname === '/' && params.getAll('actress').length === 1);
  const onLibrary = !onActresses && !['review', 'queue', 'settings'].includes(page ?? '');
  const review = status?.review ?? 0;
  const scraping = status?.scraper.queue.length ?? 0;
  const making = !!status?.subtitles?.now;
  const look = status?.subtitles?.counts.look ?? 0;

  return (
    <nav
      aria-label="Main"
      inert={covered}
      className="z-40 flex h-full w-18 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface-1 py-3 [@media(max-height:660px)]:gap-0.5 [@media(max-height:660px)]:py-2"
    >
      <ScopeSwitch />
      <Line />
      <RailLink to="/" icon={FilmReel} label="Library" active={onLibrary} />
      <RailLink to="/actresses" icon={UsersThree} label="Actresses" active={onActresses} />
      <RailLink
        to="/review"
        icon={Tray}
        label="Issues"
        active={page === 'review'}
        badge={<RailCount n={review} what="to check" />}
      />
      <RailLink
        to="/queue"
        icon={ListChecks}
        label="Queue"
        active={page === 'queue'}
        badge={
          <>
            {scraping > 0 && <span className="sr-only">, getting details</span>}
            {making && <span className="sr-only">, making subtitles</span>}
            <RailCount n={look} what={look === 1 ? 'needs a look' : 'need a look'} />
          </>
        }
      >
        <span className="relative">
          <ListChecks size={22} weight={page === 'queue' ? 'fill' : 'regular'} aria-hidden />
          {(scraping > 0 || making) && look === 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-1 size-2 rounded-full bg-accent-text"
            />
          )}
        </span>
      </RailLink>
      <div className="flex-1" />
      <Line />
      {headset?.running && (
        <RailPopover
          label={headset.phones ? 'Devices' : 'Headset'}
          icon={
            headset.phones ? (
              <DeviceMobile size={22} aria-hidden />
            ) : (
              <Goggles size={22} aria-hidden />
            )
          }
        >
          {(close) => <HeadsetInfo headset={headset} onLeave={close} />}
        </RailPopover>
      )}
      <RailPopover
        label={busy ? 'Updating' : 'Update'}
        icon={busy ? <Ring value={progress} /> : <ArrowsClockwise size={22} aria-hidden />}
      >
        <UpdatePanel />
      </RailPopover>
      <button
        type="button"
        className={`${ITEM} ${discreet ? ON : ''}`}
        aria-pressed={discreet}
        title="Blur every picture (B)"
        onClick={() => set({ discreet: !discreet })}
      >
        {discreet ? <EyeSlash size={22} aria-hidden /> : <Eye size={22} aria-hidden />}
        Discreet
      </button>
      <RailLink to="/settings" icon={GearSix} label="Settings" active={page === 'settings'} />
    </nav>
  );
}
