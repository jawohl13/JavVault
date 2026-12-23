import { ArrowSquareOut, Check, ListChecks, WarningOctagon } from '@phosphor-icons/react';
import { type PointerEvent, type Ref, useRef, useState } from 'react';
import type { TitleCard } from '../api/types';
import { hasJapanese, resolution, runtime } from '../lib/format';
import { noTick } from '../lib/library';
import { type Density, usePrefs } from '../lib/store';

const FLAG: Record<string, string> = {
  pending: 'Not scraped yet',
  failed: 'Scrape failed',
  'not-found': 'Not found',
};
/** Pointer has to rest this long before the cover turns into a scrubber. */
const HOVER_INTENT_MS = 350;

/** Typographic poster for titles without a picture. */
export function Fallback({ title: t }: { title: TitleCard }) {
  return (
    <span className="leader absolute inset-0 flex flex-col justify-between p-3" aria-hidden="true">
      {t.dvdId ? (
        <span>
          <span className="block font-mono text-lg font-bold break-all text-text-muted">
            {t.label}
          </span>
          <span className="block font-display text-2xl font-extrabold">{t.number}</span>
        </span>
      ) : (
        <span className="line-clamp-5 font-medium break-words">{t.title}</span>
      )}
      <span className="truncate text-sm text-text-muted">{t.maker ?? ''}</span>
    </span>
  );
}

interface Props {
  title: TitleCard;
  width: number;
  coverHeight: number;
  density: Density;
  /** On a phone there is only room for the ID and what matters most. */
  small?: boolean;
  href: string;
  active: boolean;
  eager: boolean;
  linkRef: Ref<HTMLAnchorElement>;
  onOpen: () => void;
  onFocus: () => void;
  /** While choosing titles: the card is a tick box. `range`: up to here from the last one. */
  tick?: { on: boolean; toggle: (range: boolean) => void } | undefined;
}

export function CoverCard(p: Props) {
  // `linkRef` apart: used as p.linkRef, the React Compiler takes all of `p` for a ref.
  const { title: t, width, coverHeight, density, small = false, tick, linkRef } = p;
  const { href, active, eager, onOpen, onFocus } = p;
  const refused = tick ? noTick(t) : null;
  const ticked = !!tick?.on && !refused;
  const tiny = small && density === 's';
  const discreet = usePrefs((s) => s.discreet);
  const hoverPreview = usePrefs((s) => s.hoverPreview);
  // VR is the norm here, so only the others are marked, and only where they are mixed.
  const flat = usePrefs((s) => s.scope === 'both') && !t.vr;
  const [scrub, setScrub] = useState<number | null>(null);
  const [reveal, setReveal] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const res = resolution(t.width);

  const zone = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const n = Math.floor(((e.clientX - box.left) / Math.max(1, box.width)) * t.scrub.length);
    return Math.min(t.scrub.length - 1, Math.max(0, n));
  };
  const enter = (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'mouse' || (!discreet && !hoverPreview)) return;
    const first = zone(e);
    timer.current = setTimeout(
      () => (discreet ? setReveal(true) : t.scrub.length > 1 && setScrub(first)),
      discreet ? 600 : HOVER_INTENT_MS,
    );
  };
  const leave = () => {
    clearTimeout(timer.current);
    setScrub(null);
    setReveal(false);
  };
  const src = scrub === null ? null : t.scrub[scrub];

  const card = (
    <a
      ref={linkRef}
      href={href}
      data-testid="cover-card"
      data-id={t.id}
      tabIndex={active ? 0 : -1}
      // Still the same element, so starting and stopping doesn't lose the focus.
      {...(tick && {
        role: 'checkbox',
        'aria-checked': ticked,
        'aria-disabled': refused !== null,
      })}
      className="group block rounded-sm text-text no-underline active:scale-[0.985]"
      style={{ width }}
      onFocus={onFocus}
      onBlur={() => setReveal(false)}
      onKeyDown={(e) => {
        if (tick && (e.key === ' ' || e.key === 'Enter')) {
          // On a link Enter clicks too, and a click ticks.
          e.preventDefault();
          if (e.key === 'Enter') onOpen();
          else if (!e.repeat) tick.toggle(e.shiftKey);
          return;
        }
        if (e.key !== ' ' || !discreet) return;
        e.preventDefault();
        setReveal(!reveal);
      }}
      onClick={(e) => {
        if (tick) {
          e.preventDefault();
          tick.toggle(e.shiftKey);
          return;
        }
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        leave();
        onOpen();
      }}
    >
      <span
        className={`relative block overflow-hidden rounded-sm transition-shadow duration-140 group-hover:shadow-glow group-focus-visible:shadow-glow ${reveal ? 'reveal' : ''}`}
        style={{ height: coverHeight, backgroundColor: t.color ?? 'var(--color-skeleton)' }}
        onPointerEnter={enter}
        onPointerMove={(e) => scrub !== null && setScrub(zone(e))}
        onPointerLeave={leave}
      >
        {t.cover && broken !== t.cover.small ? (
          <img
            src={t.cover.small}
            srcSet={
              t.cover.large === t.cover.small
                ? undefined
                : `${t.cover.small} 240w, ${t.cover.large} 378w`
            }
            sizes={`${Math.round(width)}px`}
            width={Math.round(width)}
            height={Math.round(coverHeight)}
            alt=""
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            className="pic size-full object-cover"
            onError={() => setBroken(t.cover?.small ?? null)}
          />
        ) : (
          <Fallback title={t} />
        )}
        {src && (
          <>
            <img
              src={src}
              alt=""
              width={Math.round(width)}
              height={Math.round(coverHeight)}
              className="pic absolute inset-0 size-full bg-frame-matte object-cover"
            />
            <span className="absolute inset-x-1.5 bottom-1.5 flex gap-1" aria-hidden="true">
              {t.scrub.map((s, i) => (
                <span
                  key={s}
                  className={`h-0.75 flex-1 rounded-xs ${i === scrub ? 'bg-(--lamp)' : 'bg-[#e6ddce]/40'}`}
                />
              ))}
            </span>
          </>
        )}
        {FLAG[t.status] && !tick && (
          <span className="absolute top-2 left-2 inline-flex h-6 items-center gap-1 rounded-xs bg-danger-tint px-1.5 text-label font-medium text-danger">
            <WarningOctagon size={14} aria-hidden />
            {FLAG[t.status]}
          </span>
        )}
        <span className="pointer-events-none absolute inset-0 rounded-sm shadow-cover" />
        {ticked && <span className="tick-frame" />}
        {refused ? (
          <span className="cover-label">
            {t.subs === 'waiting' && <ListChecks size={16} aria-hidden className="mr-1.5" />}
            {refused}
          </span>
        ) : (
          tick && (
            <span className="tick" data-on={ticked}>
              {ticked && <Check size={18} weight="bold" aria-hidden />}
            </span>
          )
        )}
      </span>{' '}
      {/* The link is named by this text, so what is read out matches what is on screen. */}
      <span className="mt-2 flex h-5 items-center gap-1">
        <span
          className={`min-w-0 flex-1 truncate font-mono text-sm group-hover:text-accent-text group-focus-visible:text-accent-text ${ticked ? 'font-bold text-accent-text' : 'font-medium text-text-muted'}`}
        >
          {t.dvdId ?? t.id}
        </span>{' '}
        {flat && !tiny && <span className="badge">Standard</span>}{' '}
        {res && res !== 'HD' && !tiny && <span className="badge">{res}</span>}{' '}
        {tick && t.noEnglish > 0 && t.noEnglish < t.parts ? (
          <span className="badge">
            {t.noEnglish} of {t.parts}
            <span className="sr-only"> videos need English subtitles</span>
          </span>
        ) : (
          t.parts > 1 &&
          !small && (
            <span className="badge">
              ×{t.parts}
              <span className="sr-only"> parts</span>
            </span>
          )
        )}{' '}
        {t.srt > 0 && !small && (
          <span className="badge">
            SRT<span className="sr-only"> subtitles</span>
          </span>
        )}
      </span>{' '}
      {density === 's' ? (
        <span className="sr-only">{t.title}</span>
      ) : (
        <span>
          <span
            className="mt-1 line-clamp-2 h-10 text-sm leading-5 font-medium break-words"
            lang={hasJapanese(t.title) ? 'ja' : undefined}
          >
            {t.title}
          </span>{' '}
          <span className="mt-0.5 block h-5 truncate text-sm text-text-muted">
            {[
              t.actresses[0] &&
                t.actresses[0].name + (t.actresses.length > 1 ? ` +${t.actresses.length - 1}` : ''),
              t.release?.slice(0, 4),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
      )}
      {density === 'l' && !small && (
        <span className="block h-5 truncate text-sm text-text-muted">
          {[t.maker, runtime(t.duration)].filter(Boolean).join(' · ')}
        </span>
      )}
    </a>
  );
  if (!tick) return card;
  const name = t.dvdId ?? t.title;
  return (
    <>
      {card}
      <button
        type="button"
        tabIndex={-1} // the keyboard has Enter
        aria-label={`Open ${name}`}
        className="cover-open opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        style={{ top: coverHeight - 40 }}
        onClick={onOpen}
      >
        <ArrowSquareOut size={16} aria-hidden /> Open
      </button>
    </>
  );
}
