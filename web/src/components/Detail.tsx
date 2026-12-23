import {
  ArrowsClockwise,
  CaretDown,
  CaretLeft,
  CaretRight,
  CopySimple,
  FolderOpen,
  GridNine,
  IdentificationCard,
  Play,
  Playlist,
  X,
} from '@phosphor-icons/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type { PersonRef, TitleCard, TitleDetail } from '../api/types';
import { bytes, clock, hasJapanese, plural, resolution, runtime, shelfLabel } from '../lib/format';
import { useDismiss, useHotkeys, useModal, useStatus, useTitle } from '../lib/hooks';
import type { FacetKey } from '../lib/library';
import { partFacts, useTitleActions } from '../lib/playback';
import { Fallback } from './CoverCard';
import { FramesNote, frameSlides, slideOffset } from './Frames';
import { IdPicker } from './IdPicker';
import { Lightbox, type Slide } from './Lightbox';
import { TitleSubtitles } from './TitleSubtitles';
import { Toasts } from './Toasts';

export const filterHref = (key: FacetKey, value: string) =>
  `/?${new URLSearchParams({ [key]: value })}`;

export function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mt-10 border-t border-border pt-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 font-display text-lg font-bold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-20 shrink-0 text-text-muted">{label}</dt>
      <dd className="m-0 min-w-0">{children}</dd>
    </div>
  );
}

export function FactLink({
  label,
  facet,
  value,
}: {
  label: string;
  facet: FacetKey;
  value: string;
}) {
  return (
    <Fact label={label}>
      <Link className="btn-text" to={filterHref(facet, value)}>
        {facet === 'shelf' ? shelfLabel(value) : value}
      </Link>
    </Fact>
  );
}

function PlayButton({ title: t, play }: { title: TitleDetail; play: (i: number | 'all') => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const pick = (i: number | 'all') => {
    setOpen(false);
    ref.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();
    play(i);
  };
  if (t.files.length < 2) {
    return (
      <button type="button" className="btn-primary" onClick={() => play(0)}>
        <Play size={20} weight="fill" aria-hidden /> Play
      </button>
    );
  }
  const row =
    'flex min-h-10 w-full items-center gap-3 rounded-md px-3 text-left hover:bg-surface-1 focus-visible:bg-surface-1';
  return (
    <div ref={ref} className="relative flex">
      <button type="button" className="btn-primary rounded-r-none" onClick={() => play(0)}>
        <Play size={20} weight="fill" aria-hidden /> Play part 1
      </button>
      <button
        type="button"
        className="btn-primary rounded-l-none border-l border-on-accent/25 px-3"
        aria-label="Choose what to play"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <CaretDown size={18} aria-hidden />
      </button>
      {open && (
        <ul className="popover absolute top-14 left-0 z-20 m-0 max-h-90 w-70 list-none overflow-auto p-2">
          <li>
            <button type="button" className={row} onClick={() => pick('all')}>
              <Playlist size={18} aria-hidden />
              <span className="flex-1">Play all parts</span>
              <span className="font-mono text-sm text-text-muted">{runtime(t.duration)}</span>
            </button>
          </li>
          {t.files.map((f, i) => (
            <li key={f.id}>
              <button type="button" className={row} onClick={() => pick(i)}>
                <Play size={18} aria-hidden />
                <span className="flex-1">Part {i + 1}</span>
                <span className="font-mono text-sm text-text-muted">
                  {f.duration ? clock(f.duration) : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Actress({ person: a }: { person: PersonRef }) {
  return (
    <Link
      to={filterHref('actress', String(a.id))}
      className="flex h-11 items-center gap-2.5 rounded-md border border-border-strong bg-surface-2 pr-3.5 pl-1.5 text-text no-underline hover:border-accent"
    >
      <span className="grid size-8 place-items-center overflow-hidden rounded-sm bg-surface-1 font-display font-extrabold text-text-muted">
        <span className="col-start-1 row-start-1" aria-hidden="true">
          {(a.ja ?? a.name).slice(0, 1)}
        </span>
        <img
          src={`/img/actresses/${a.id}.jpg`}
          alt=""
          width={32}
          height={32}
          className="pic col-start-1 row-start-1 size-8 object-cover"
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
        />
      </span>
      {a.name}
      {a.ja && a.ja !== a.name && (
        <span lang="ja" className="text-sm text-text-muted">
          {a.ja}
        </span>
      )}
    </Link>
  );
}

function Cover({
  title: t,
  detail,
  onReset,
}: {
  title: TitleCard;
  detail: TitleDetail | undefined;
  onReset: () => void;
}) {
  const [jacket, setJacket] = useState(false);
  const full = jacket ? detail?.jacket : null;
  return (
    <div className={full ? 'md:col-span-2' : ''}>
      {full ? (
        <img
          src={full}
          alt="Front and back cover"
          width={800}
          height={538}
          className="pic block h-auto w-full max-w-200 rounded-sm"
        />
      ) : (
        <div
          className="relative aspect-[7/10] w-full max-w-75 overflow-hidden rounded-sm bg-surface-2"
          style={t.color ? { backgroundColor: t.color } : undefined}
        >
          {t.cover ? (
            <img
              src={t.cover.large}
              alt=""
              width={300}
              height={429}
              className="pic size-full object-cover"
            />
          ) : (
            <Fallback title={t} />
          )}
        </div>
      )}
      {detail?.jacket && (
        <button
          type="button"
          className="btn-text mt-3 text-sm"
          aria-pressed={jacket}
          onClick={() => setJacket(!jacket)}
        >
          {jacket ? 'Show front cover only' : 'Show full cover'}
        </button>
      )}
      {detail?.customCover && (
        <button type="button" className="btn-text mt-3 block text-sm" onClick={onReset}>
          Use the default picture
        </button>
      )}
    </div>
  );
}

function PartsList({ data, play }: { data: TitleDetail; play: (i: number) => void }) {
  return (
    <Section title={data.files.length > 1 ? plural(data.files.length, 'part') : 'File'}>
      <ul className="m-0 grid list-none p-0">
        {data.files.map((f, i) => (
          <li
            key={f.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2 last:border-b-0"
          >
            <button
              type="button"
              className="btn-icon size-9"
              aria-label={`Play part ${i + 1}`}
              onClick={() => play(i)}
            >
              <Play size={16} weight="fill" />
            </button>
            <span className="min-w-60 flex-1 font-mono text-sm break-all">{f.name}</span>
            <span className="flex gap-1">
              {f.english && (
                <span className="badge">
                  English<span className="sr-only"> subtitles</span>
                </span>
              )}
              {partFacts(f).map((x) => (
                <span key={x} className="badge">
                  {x}
                </span>
              ))}
            </span>
            <span className="w-16 text-right font-mono text-sm text-text-muted tabular-nums">
              {f.duration ? clock(f.duration) : '—'}
            </span>
            <span className="w-18 text-right font-mono text-sm text-text-muted tabular-nums">
              {bytes(f.size)}
            </span>
          </li>
        ))}
      </ul>
      {data.subtitles.length > 0 && (
        <details className="mt-4">
          <summary>{plural(data.subtitles.length, 'subtitle file')}</summary>
          <ul className="mt-2 mb-0 pl-5 font-mono text-sm text-text-muted">
            {data.subtitles.map((s, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: copies can hold equal names
              <li key={i} className="break-all">
                {s.name}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}

function OnDisk({ data }: { data: TitleDetail }) {
  return (
    <Section title="On disk">
      <ul className="m-0 grid list-none gap-1 p-0 font-mono text-sm">
        {data.folders.map((f) => (
          <li key={f} className="break-all">
            {f}
          </li>
        ))}
      </ul>
      {data.conflict && (
        <p className="mt-3 mb-0 text-sm text-text-muted">
          The folder and file names disagree on the ID ({data.conflict}). The file name was used.
        </p>
      )}
    </Section>
  );
}

const VR_REASON: Record<TitleDetail['vrReason'], string> = {
  choice: 'Your choice',
  folder: 'From its library folder',
  genre: 'From DMM’s genres',
  name: 'From its name',
  shape: 'From the picture shape',
  unknown: 'Not looked at yet',
};

function VrFact({
  data: t,
  onChange,
}: {
  data: TitleDetail;
  onChange: (c: 'vr' | 'nonvr' | null) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <dt className="w-20 shrink-0 text-text-muted">
        <label htmlFor="shown-as">Shown as</label>
      </dt>
      <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-3">
        <select
          id="shown-as"
          value={t.vrReason === 'choice' ? (t.vr ? 'vr' : 'nonvr') : 'auto'}
          onChange={(e) =>
            onChange(e.target.value === 'auto' ? null : (e.target.value as 'vr' | 'nonvr'))
          }
          className="h-8 rounded-md border border-border-strong bg-surface-1 px-2 text-sm"
        >
          <option value="auto">
            {t.vrReason === 'choice' ? 'Automatic' : `Automatic: ${t.vr ? 'VR' : 'Standard'}`}
          </option>
          <option value="vr">VR</option>
          <option value="nonvr">Standard</option>
        </select>
        <span className="text-sm text-text-muted">{VR_REASON[t.vrReason]}</span>
      </dd>
    </div>
  );
}

/** Modal: change the ID of the open title, with the same picker as Review. */
export function FixId({
  id,
  onClose,
  onUndone,
}: {
  id: string;
  onClose: (renamed?: string) => void;
  onUndone: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const done = useRef<string | undefined>(undefined);
  const { data: info, error } = useQuery({
    queryKey: ['identity', id],
    queryFn: () => api.identity(id),
  });
  useModal(dialog);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="fix-id-title"
      className="popover m-auto w-[min(640px,calc(100vw-32px))] p-6 backdrop:bg-overlay"
      onClose={() => onClose(done.current)}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="fix-id-title" className="m-0 font-display text-xl font-bold">
          {info?.kind === 'other' ? 'Give it an ID' : 'Fix ID'}
        </h2>
        <button
          type="button"
          className="btn-icon"
          aria-label="Close"
          onClick={() => dialog.current?.close()}
        >
          <X size={18} />
        </button>
      </div>
      {error && <p className="text-danger">{error.message}</p>}
      {!info && !error && <p className="text-text-muted">Loading…</p>}
      {info && (
        <IdPicker
          info={info}
          onDone={(newId) => {
            done.current = newId;
            dialog.current?.close();
          }}
          onUndone={onUndone}
        />
      )}
      <Toasts />
    </dialog>
  );
}

interface Props {
  id: string;
  /** Known from the grid already: shown while the full details load. */
  card: TitleCard | undefined;
  prev: string | undefined;
  next: string | undefined;
  onStep: (id: string) => void;
  onClose: () => void;
  onSheet: (part: number) => void;
  /** The title's ID was changed: it lives at a new address now. */
  onRenamed: (id: string) => void;
  /** Part shown in the contact sheet on top, if it is open. */
  sheetPart: number | null;
}

export function Detail({
  id,
  card,
  prev,
  next,
  onStep,
  onClose,
  onSheet,
  onRenamed,
  sheetPart,
}: Props) {
  const covered = sheetPart !== null;
  const { data, error } = useTitle(id);
  const { data: status } = useStatus();
  const actions = useTitleActions(id);
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  const [viewer, setViewer] = useState<{ slides: Slide[]; start: number; from: 'f' | 'g' } | null>(
    null,
  );
  const [fixing, setFixing] = useState(false);
  const { mutate: makeFrames } = useMutation({ mutationFn: api.makeFrames });
  const t = data ?? card;
  const getting = !!status?.scraper.queue.includes(id);
  const fixButton = useRef<HTMLButtonElement>(null);
  // Undo can come later, from a message: follow it only while the changed title is still open.
  const shown = useRef<string | null>(id);
  const renamed = useRef<string | null>(null);
  useEffect(() => {
    shown.current = id;
    return () => {
      shown.current = null;
    };
  }, [id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus the heading for each new title
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    if (root.current) root.current.scrollTop = 0;
  }, [id]);

  // Closing the sheet returns focus to the part it was showing.
  const lastSheet = useRef<number | null>(null);
  useEffect(() => {
    if (sheetPart === null && lastSheet.current !== null) {
      root.current?.querySelector<HTMLElement>(`[data-part="${lastSheet.current}"]`)?.focus();
    }
    lastSheet.current = sheetPart;
  }, [sheetPart]);

  // Opening a title puts its missing previews first in line (unless another program is at it).
  const missing = !!data?.files.some((f) => f.framesStatus === 'none');
  const external = status?.job.external;
  useEffect(() => {
    if (missing && external === false) makeFrames(id);
  }, [id, missing, external, makeFrames]);

  useHotkeys(
    {
      escape: onClose,
      j: () => void (prev && onStep(prev)),
      k: () => void (next && onStep(next)),
      p: () => void actions.play(0),
      o: () => void actions.reveal(),
      c: () => {
        if (t?.dvdId) void actions.copy(t.dvdId);
      },
      s: () => {
        if (data?.files.some((f) => f.frames.length)) onSheet(1);
      },
      e: () => setFixing(true),
      r: () => {
        if (t && !getting) void actions.scrape();
      },
    },
    !covered && !viewer && !fixing,
  );

  const pickCover =
    data && !data.jacket
      ? (part: string, frame: number) => void actions.setCover({ part, frame })
      : undefined;
  const slides = data
    ? frameSlides(data.files, (i, start) => void actions.play(i, start), pickCover)
    : [];
  const gallery: Slide[] = Array.from({ length: data?.gallery ?? 0 }, (_, i) => ({
    // The browser keeps these for good, so new details need a new address.
    src: `/img/gallery/${encodeURIComponent(id)}/${i}?v=${data?.scrapedAt ?? 0}`,
    alt: `Studio picture ${i + 1} of ${data?.gallery}`,
    caption: `${i + 1} / ${data?.gallery}`,
    width: 800,
    height: 450,
  }));
  const busy = !!status?.job.running || !!external;

  return (
    <article
      ref={root}
      inert={covered}
      aria-label={t?.dvdId ?? t?.title ?? 'Title'}
      className="absolute inset-y-0 right-0 left-18 z-30 overflow-y-auto bg-bg"
      data-testid="detail"
    >
      {t?.cover && (
        <div
          className="detail-backdrop"
          style={{ backgroundImage: `url("${t.cover.large}")` }}
          aria-hidden="true"
        />
      )}
      <div className="relative mx-auto max-w-300 animate-rise px-8 pb-20">
        <div className="sticky top-0 z-10 flex h-16 items-center gap-2">
          <button type="button" className="btn bg-bg" onClick={onClose}>
            <X size={18} aria-hidden /> Close
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="btn-icon bg-bg"
            aria-label="Previous title"
            title="Previous title (J)"
            disabled={!prev}
            onClick={() => prev && onStep(prev)}
          >
            <CaretLeft size={18} />
          </button>
          <button
            type="button"
            className="btn-icon bg-bg"
            aria-label="Next title"
            title="Next title (K)"
            disabled={!next}
            onClick={() => next && onStep(next)}
          >
            <CaretRight size={18} />
          </button>
        </div>

        {error && !data && (
          <div className="py-16 text-center">
            <h1 ref={heading} tabIndex={-1} className="font-display text-xl font-bold">
              Can’t open this title
            </h1>
            <p className="text-text-muted">{error.message}</p>
          </div>
        )}

        {t && !(error && !data) && (
          <div className="mt-2 grid gap-8 md:grid-cols-[300px_1fr]">
            <Cover key={id} title={t} detail={data} onReset={() => void actions.setCover(null)} />
            <div className="min-w-0">
              <p className="m-0 font-mono font-bold tracking-[0.12em] text-accent-text">
                {t.dvdId ?? shelfLabel(t.shelf)}
              </p>
              <h1
                ref={heading}
                tabIndex={-1}
                lang={hasJapanese(t.title) ? 'ja' : undefined}
                className="mt-2 mb-0 font-display text-[clamp(1.5rem,2.2vw,2rem)] leading-tight font-bold break-words outline-none"
              >
                {t.title}
              </h1>
              {t.titleJa && t.titleJa !== t.title && (
                <p lang="ja" className="mt-2 mb-0 text-text-muted">
                  {t.titleJa}
                </p>
              )}

              <TitleSubtitles key={id} title={data}>
                {data ? (
                  <PlayButton key={id} title={data} play={(i) => void actions.play(i)} />
                ) : (
                  <button type="button" className="btn-primary" disabled>
                    <Play size={20} weight="fill" aria-hidden /> Play
                  </button>
                )}
                <button type="button" className="btn h-12" onClick={() => void actions.reveal()}>
                  <FolderOpen size={18} aria-hidden /> Open folder
                </button>
                {t.dvdId && (
                  <button
                    type="button"
                    className="btn h-12"
                    onClick={() => void actions.copy(t.dvdId as string)}
                  >
                    <CopySimple size={18} aria-hidden /> Copy ID
                  </button>
                )}
                <button
                  ref={fixButton}
                  type="button"
                  className="btn h-12"
                  title="Change which title this is (E)"
                  onClick={() => setFixing(true)}
                >
                  <IdentificationCard size={18} aria-hidden />
                  Fix ID…
                </button>
                <button
                  type="button"
                  className="btn h-12"
                  title="Get details and cover again (R)"
                  disabled={getting}
                  onClick={() => void actions.scrape()}
                >
                  <ArrowsClockwise
                    size={18}
                    aria-hidden
                    className={getting ? 'animate-spin' : undefined}
                  />
                  {getting ? 'Getting details…' : 'Get details again'}
                </button>
              </TitleSubtitles>

              <p className="mt-5 mb-0 font-mono text-sm text-text-muted">
                {[
                  t.release,
                  runtime(t.duration),
                  t.vr ? null : 'Standard',
                  resolution(t.width),
                  plural(t.parts, 'part'),
                  bytes(t.size),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>

              <dl className="mt-5 mb-0 grid gap-x-8 gap-y-2 lg:grid-cols-2">
                {t.maker && <FactLink label="Maker" facet="maker" value={t.maker} />}
                {t.series && <FactLink label="Series" facet="series" value={t.series} />}
                {!!data?.directors.length && (
                  <Fact label="Director">{data.directors.join(', ')}</Fact>
                )}
                <FactLink label="Shelf" facet="shelf" value={t.shelf} />
                {data && <VrFact data={data} onChange={(c) => void actions.setVr(c)} />}
              </dl>

              {t.actresses.length > 0 && (
                <ul className="mt-6 mb-0 flex list-none flex-wrap gap-2 p-0" aria-label="Actresses">
                  {t.actresses.map((a) => (
                    <li key={a.id}>
                      <Actress person={a} />
                    </li>
                  ))}
                </ul>
              )}
              {t.genres.length > 0 && (
                <ul className="mt-3 mb-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Genres">
                  {t.genres.map((g) => (
                    <li key={g}>
                      <Link
                        to={filterHref('genre', g)}
                        className="flex h-8 items-center rounded-md border border-border px-2.5 text-sm text-text-muted no-underline hover:border-accent hover:text-text"
                      >
                        {g}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {data && (
          <div key={id}>
            <Section
              title="Preview"
              aside={
                slides.length > 0 && (
                  <button type="button" className="btn" onClick={() => onSheet(1)}>
                    <GridNine size={18} aria-hidden /> Open full sheet
                  </button>
                )
              }
            >
              <ol className="m-0 grid list-none gap-3 p-0">
                {data.files.map((f, part) => (
                  <li key={f.id} className="grid items-center gap-3 md:grid-cols-[88px_1fr]">
                    <button
                      type="button"
                      data-part={part + 1}
                      className="btn-text justify-self-start"
                      disabled={!f.frames.length}
                      onClick={() => onSheet(part + 1)}
                    >
                      {data.files.length > 1 ? `Part ${part + 1}` : 'Video'}
                    </button>
                    {f.frames.length ? (
                      <div className="grid grid-cols-6 gap-1 lg:grid-cols-12">
                        {f.frames.map((fr, i) => {
                          const n = slideOffset(data.files, part) + i;
                          return (
                            <button
                              key={fr.tile}
                              type="button"
                              data-slide={`f${n}`}
                              className="aspect-square overflow-hidden rounded-sm bg-frame-matte hover:shadow-glow"
                              onClick={() => setViewer({ slides, start: n, from: 'f' })}
                            >
                              <img
                                src={fr.tile}
                                alt={`Part ${part + 1}, frame at ${clock(fr.t)}`}
                                width={84}
                                height={84}
                                loading="lazy"
                                decoding="async"
                                className="pic size-full object-cover"
                              />
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <FramesNote part={f} busy={busy} onRetry={() => void actions.makeFrames()} />
                    )}
                  </li>
                ))}
              </ol>
            </Section>

            <PartsList data={data} play={(i) => void actions.play(i)} />

            {gallery.length > 0 && (
              <Section title="Studio pictures">
                <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
                  {gallery.map((s, i) => (
                    <button
                      key={s.src}
                      type="button"
                      data-slide={`g${i}`}
                      className="aspect-video overflow-hidden rounded-sm bg-frame-matte hover:shadow-glow"
                      onClick={() => setViewer({ slides: gallery, start: i, from: 'g' })}
                    >
                      <img
                        src={s.src}
                        alt={s.alt}
                        width={320}
                        height={180}
                        loading="lazy"
                        decoding="async"
                        className="pic size-full object-cover"
                      />
                    </button>
                  ))}
                </div>
              </Section>
            )}
            <OnDisk data={data} />
          </div>
        )}
      </div>
      {fixing && (
        <FixId
          id={id}
          onClose={(to) => {
            setFixing(false);
            renamed.current = to ?? null;
            if (to && to !== id) onRenamed(to);
            else requestAnimationFrame(() => fixButton.current?.focus());
          }}
          onUndone={(back) => {
            if (shown.current && shown.current === renamed.current && back !== shown.current) {
              onRenamed(back);
            }
          }}
        />
      )}
      {viewer && (
        <Lightbox
          slides={viewer.slides}
          start={viewer.start}
          onClose={(i) => {
            const from = viewer.from;
            setViewer(null);
            requestAnimationFrame(() =>
              root.current?.querySelector<HTMLElement>(`[data-slide="${from}${i}"]`)?.focus(),
            );
          }}
        />
      )}
    </article>
  );
}
