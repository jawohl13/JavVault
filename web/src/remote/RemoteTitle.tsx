import { CaretLeft, CaretRight, GridNine, Play } from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { TitleCard, TitleDetail } from '../api/types';
import { Fallback } from '../components/CoverCard';
import { Actress, Fact, FactLink, filterHref, Section } from '../components/Detail';
import { frameSlides, slideOffset } from '../components/Frames';
import { Lightbox, type Slide } from '../components/Lightbox';
import { bytes, clock, hasJapanese, resolution, runtime } from '../lib/format';
import { useHotkeys, useTitle } from '../lib/hooks';
import { isSmall, type Layout, likelyPlays, placeOf, useLayers, whyNot } from '../lib/remote';
import { usePrefs } from '../lib/store';
import { Panel } from './Panel';
import { useWatch } from './Player';

interface Props {
  id: string;
  layout: Layout;
  card: TitleCard | undefined;
  onPrev: (() => void) | undefined;
  onNext: (() => void) | undefined;
  onClose: () => void;
  onPlay: (part: number, start?: number) => void;
  /** The player is on top, and gets the keys. */
  covered: boolean;
}

/** Said before Play, never instead of it: browsers don't always know. */
function useDoubt(data: TitleDetail | undefined, part: number): string | null {
  const f = data?.files[part];
  const { data: plays } = useQuery({
    queryKey: ['plays', f?.vcodec, f?.width, f?.name],
    queryFn: () => (f ? likelyPlays(f) : true),
    enabled: !!f,
    staleTime: 0,
  });
  return f && plays === false ? whyNot(f) : null;
}

function PlayBig({ data, onPlay }: { data: TitleDetail; onPlay: Props['onPlay'] }) {
  const place = placeOf(data.id);
  const again = place && data.files[place.part] ? place : null;
  const many = data.files.length > 1;
  const doubt = useDoubt(data, again?.part ?? 0);
  return (
    <div className="mt-4">
      <button
        type="button"
        data-testid="play-here"
        className="btn-primary h-13 w-full max-w-100"
        aria-describedby={doubt ? 'play-doubt' : undefined}
        onClick={() => (again ? onPlay(again.part, again.t) : onPlay(0))}
      >
        <Play size={20} weight="fill" aria-hidden />
        {again
          ? again.t === 0
            ? `Continue with part ${again.part + 1}`
            : `Continue ${many ? `part ${again.part + 1} · ` : 'at '}${clock(again.t)}`
          : many
            ? 'Play part 1'
            : 'Play'}
      </button>
      {doubt && (
        <p id="play-doubt" className="mt-2 mb-0 text-sm text-text-muted">
          This device probably can’t play it. {doubt}
        </p>
      )}
    </div>
  );
}

/** Every picture of one part. */
function PartSheet({
  data,
  part,
  onPick,
  onClose,
}: {
  data: TitleDetail;
  part: number;
  onPick: (frame: number) => void;
  onClose: () => void;
}) {
  const f = data.files[part];
  if (!f) return null;
  return (
    <Panel
      full
      testId="part-sheet"
      title={data.files.length > 1 ? `Part ${part + 1}` : 'Preview'}
      onClose={onClose}
    >
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
        {f.frames.map((fr, i) => (
          <button
            key={fr.tile}
            type="button"
            className="relative aspect-square overflow-hidden rounded-sm bg-frame-matte"
            onClick={() => onPick(i)}
          >
            <img
              src={fr.tile}
              alt={`Frame at ${clock(fr.t)}`}
              width={114}
              height={114}
              className="pic size-full object-cover"
            />
            <Stamp t={fr.t} />
          </button>
        ))}
      </div>
    </Panel>
  );
}

const Stamp = ({ t }: { t: number }) => (
  <span
    aria-hidden="true"
    className="absolute bottom-1 left-1 rounded-xs bg-[rgb(5_4_3/0.78)] px-1 py-0.5 font-mono text-label font-bold text-[#E6DDCE]"
  >
    {clock(t)}
  </span>
);

export function RemoteTitle(props: Props) {
  const { id, layout, card, onPrev, onNext, onClose, onPlay, covered } = props;
  const { data, error } = useTitle(id);
  // Loaded ahead, so a video starts inside the tap on Play: iPhones refuse it later than that.
  useWatch(id);
  const layers = useLayers();
  const discreet = usePrefs((s) => s.discreet);
  const [revealed, setRevealed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  const t = data ?? card;
  const small = isSmall(layout);

  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  useHotkeys({ escape: onClose }, layers.top === null && !covered);

  const frames = data ? frameSlides(data.files, onPlay) : [];
  const gallery: Slide[] = Array.from({ length: data?.gallery ?? 0 }, (_, i) => ({
    src: `/img/gallery/${encodeURIComponent(id)}/${i}?v=${data?.scrapedAt ?? 0}`,
    alt: `Studio picture ${i + 1} of ${data?.gallery}`,
    caption: `${i + 1} / ${data?.gallery}`,
    width: 800,
    height: 450,
  }));
  const picture = data?.jacket ?? t?.cover?.large;
  const cover: Slide[] = picture
    ? [
        {
          src: picture,
          alt: data?.jacket ? 'Front and back cover' : 'Cover',
          caption: 'Cover',
          width: data?.jacket ? 800 : 378,
          height: data?.jacket ? 538 : 540,
        },
      ]
    : [];

  // What is open on top is in the history entry: "viewer:f:12", "sheet:0".
  const [layer, a, b] = (layers.top ?? '').split(':');
  const sheet = layers.layers.find((l) => l.startsWith('sheet:'));
  const set = a === 'f' ? frames : a === 'g' ? gallery : cover;
  const facts = t && [
    t.release,
    runtime(t.duration),
    t.vr ? null : 'Standard',
    resolution(t.width),
    t.parts > 1 ? `${t.parts} parts` : null,
    t.srt > 0 ? 'Subtitles' : null,
  ];

  return (
    <article
      ref={root}
      aria-label={t?.dvdId ?? t?.title ?? 'Title'}
      data-testid="detail"
      className={`absolute inset-0 z-30 overflow-y-auto bg-bg ${revealed ? 'reveal' : ''}`}
    >
      <div className="sticky top-0 z-10 flex min-h-14 items-center gap-1 border-b border-border bg-bg pt-[env(safe-area-inset-top)] pr-[calc(8px+env(safe-area-inset-right))] pl-2">
        <button type="button" className="btn-text min-h-12 px-2" onClick={onClose}>
          <CaretLeft size={20} aria-hidden /> Back
        </button>
        <span className="flex-1" />
        <button
          type="button"
          className="btn-icon size-12"
          aria-label="Previous title"
          disabled={!onPrev}
          onClick={onPrev}
        >
          <CaretLeft size={20} />
        </button>
        <button
          type="button"
          className="btn-icon size-12"
          aria-label="Next title"
          disabled={!onNext}
          onClick={onNext}
        >
          <CaretRight size={20} />
        </button>
      </div>

      <div
        className={`mx-auto max-w-300 pt-4 pr-[calc(16px+env(safe-area-inset-right))] pb-10 pl-4 ${small ? '' : 'sm:px-6'}`}
      >
        {error && !data && (
          <div className="py-12 text-center">
            <h1 ref={heading} tabIndex={-1} className="font-display text-xl font-bold outline-none">
              Can’t open this title
            </h1>
            <p className="text-text-muted">{error.message}</p>
          </div>
        )}
        {t && !(error && !data) && (
          <>
            <div className="flex gap-4">
              <button
                type="button"
                aria-label="Show the cover"
                disabled={cover.length === 0}
                className={`relative aspect-[7/10] shrink-0 self-start overflow-hidden rounded-sm bg-surface-2 text-left ${small ? 'w-30' : 'w-60'}`}
                style={t.color ? { backgroundColor: t.color } : undefined}
                onClick={() => layers.open('viewer:c:0')}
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
              </button>
              <div className="min-w-0 flex-1">
                {t.dvdId && (
                  <p className="m-0 font-mono text-md font-bold tracking-[0.08em] text-accent-text">
                    {t.dvdId}
                  </p>
                )}
                <p className="mt-2 mb-0 font-mono text-sm text-text-muted">
                  {facts?.filter(Boolean).join(' · ')}
                </p>
                {discreet && (
                  <button
                    type="button"
                    className="btn mt-3"
                    aria-pressed={revealed}
                    onClick={() => setRevealed(!revealed)}
                  >
                    {revealed ? 'Blur again' : 'Show pictures'}
                  </button>
                )}
                {!small && <Heading t={t} headingRef={heading} />}
                {!small && data && <PlayBig data={data} onPlay={onPlay} />}
              </div>
            </div>
            {small && <Heading t={t} headingRef={heading} />}
            {small && data && <PlayBig data={data} onPlay={onPlay} />}
            {t.actresses.length > 0 && (
              <ul className="mt-5 mb-0 flex list-none flex-wrap gap-2 p-0" aria-label="Actresses">
                {t.actresses.map((person) => (
                  <li key={person.id}>
                    <Actress person={person} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {data && (
          <>
            <Section title="Preview">
              {data.files.map((f, part) => (
                <div key={f.id} className="mb-4">
                  <div className="flex min-h-11 items-center justify-between">
                    <h3 className="m-0 text-base font-medium">
                      {data.files.length > 1 ? `Part ${part + 1}` : 'Video'}
                    </h3>
                    {f.frames.length > 0 && (
                      <button
                        type="button"
                        className="btn-text min-h-11 text-sm"
                        aria-label={`All ${f.frames.length} pictures of part ${part + 1}`}
                        onClick={() => layers.open(`sheet:${part}`)}
                      >
                        <GridNine size={18} aria-hidden /> All {f.frames.length}
                      </button>
                    )}
                  </div>
                  {f.frames.length > 0 ? (
                    <div className="-mr-4 flex gap-1.5 overflow-x-auto overscroll-x-contain pb-1">
                      {f.frames.map((fr, i) => {
                        const n = slideOffset(data.files, part) + i;
                        return (
                          <button
                            key={fr.tile}
                            type="button"
                            data-slide={`f${n}`}
                            className="relative size-26 shrink-0 overflow-hidden rounded-sm bg-frame-matte"
                            onClick={() => layers.open(`viewer:f:${n}`)}
                          >
                            <img
                              src={fr.tile}
                              alt={`Part ${part + 1}, frame at ${clock(fr.t)}`}
                              width={104}
                              height={104}
                              loading="lazy"
                              decoding="async"
                              className="pic size-full object-cover"
                            />
                            <Stamp t={fr.t} />
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="m-0 text-sm text-text-muted">No preview pictures yet.</p>
                  )}
                </div>
              ))}
            </Section>

            {data.files.length > 1 && (
              <Section title={`${data.files.length} parts`}>
                <ul className="m-0 grid list-none p-0">
                  {data.files.map((f, i) => (
                    <li key={f.id} className="border-b border-border last:border-b-0">
                      <button
                        type="button"
                        className="flex min-h-14 w-full items-center gap-3 text-left"
                        onClick={() => onPlay(i)}
                      >
                        <Play size={18} weight="fill" aria-hidden className="text-accent-text" />
                        <span className="flex-1">
                          <span className="sr-only">Play </span>Part {i + 1}
                        </span>
                        <span className="font-mono text-sm text-text-muted">
                          {[f.duration ? clock(f.duration) : null, resolution(f.width ?? 0)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            <Section title="Details">
              {data.titleJa && data.titleJa !== data.title && (
                <p lang="ja" className="mt-0 mb-4 text-text-muted">
                  {data.titleJa}
                </p>
              )}
              <dl className="remote-facts m-0 grid gap-y-1">
                {data.maker && <FactLink label="Maker" facet="maker" value={data.maker} />}
                {data.series && <FactLink label="Series" facet="series" value={data.series} />}
                {data.directors.length > 0 && (
                  <Fact label="Director">{data.directors.join(', ')}</Fact>
                )}
                <FactLink label="Shelf" facet="shelf" value={data.shelf} />
                <Fact label="Size">{bytes(data.size)}</Fact>
              </dl>
              {data.genres.length > 0 && (
                <ul className="mt-4 mb-0 flex list-none flex-wrap gap-2 p-0" aria-label="Genres">
                  {data.genres.map((g) => (
                    <li key={g}>
                      <Link
                        to={filterHref('genre', g)}
                        className="flex h-11 items-center rounded-md border border-border px-3 text-sm text-text-muted no-underline"
                      >
                        {g}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {gallery.length > 0 && (
              <Section title="Studio pictures">
                <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-1.5">
                  {gallery.map((s, i) => (
                    <button
                      key={s.src}
                      type="button"
                      data-slide={`g${i}`}
                      className="aspect-video overflow-hidden rounded-sm bg-frame-matte"
                      onClick={() => layers.open(`viewer:g:${i}`)}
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
          </>
        )}
      </div>

      {data && sheet && (
        <PartSheet
          data={data}
          part={Number(sheet.split(':')[1])}
          onPick={(i) =>
            layers.open(`viewer:f:${slideOffset(data.files, Number(sheet.split(':')[1])) + i}`)
          }
          onClose={() => {
            // With the viewer on top this one isn't what is being closed.
            if (layers.top === sheet) layers.close();
          }}
        />
      )}
      {layer === 'viewer' && set.length > 0 && (
        <Lightbox
          slides={set}
          start={Math.min(set.length - 1, Math.max(0, Number(b) || 0))}
          swipe
          onClose={(i) => {
            layers.close();
            if (!sheet && a !== 'c') {
              requestAnimationFrame(() =>
                root.current?.querySelector<HTMLElement>(`[data-slide="${a}${i}"]`)?.focus(),
              );
            }
          }}
        />
      )}
    </article>
  );
}

function Heading({
  t,
  headingRef,
}: {
  t: TitleCard;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <h1
      ref={headingRef}
      tabIndex={-1}
      lang={hasJapanese(t.title) ? 'ja' : undefined}
      className="mt-4 mb-0 font-display text-lg leading-snug font-bold break-words outline-none"
    >
      {t.title}
    </h1>
  );
}
