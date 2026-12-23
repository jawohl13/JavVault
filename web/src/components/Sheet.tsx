import { ArrowLeft, FolderOpen, Play } from '@phosphor-icons/react';
import { type CSSProperties, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { bytes, clock } from '../lib/format';
import { useHotkeys, useStatus, useTitle } from '../lib/hooks';
import { partFacts, useTitleActions } from '../lib/playback';
import { usePrefs } from '../lib/store';
import { FramesNote, frameSlides, slideOffset } from './Frames';
import { moveIndex } from './Grid';
import { Lightbox } from './Lightbox';

interface Props {
  id: string;
  part: number;
  onPart: (part: number) => void;
  onClose: () => void;
}

/** Full-screen contact sheet: file facts on the left, 3×4 timestamped frames on the right. */
export function Sheet({ id, part, onPart, onClose }: Props) {
  const { data: t } = useTitle(id);
  const { data: status } = useStatus();
  const { sheetFit, set } = usePrefs();
  const actions = useTitleActions(id);
  const [viewer, setViewer] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLElement>(null);
  const files = t?.files ?? [];
  const index = Math.min(Math.max(0, part - 1), Math.max(0, files.length - 1));
  const f = files[index];
  const go = (i: number) => {
    if (i >= 0 && i < files.length) onPart(i + 1);
  };

  useEffect(() => {
    root.current?.focus();
  }, []);

  useHotkeys(
    {
      escape: onClose,
      '[': () => go(index - 1),
      ']': () => go(index + 1),
      ...Object.fromEntries(
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [String(n), () => go(n - 1)] as const),
      ),
      p: () => {
        const onFrame = document.activeElement?.closest('[data-frame]');
        void actions.play(index, onFrame ? f?.frames[active]?.t : undefined);
      },
    },
    viewer === null,
  );

  const focusFrame = (i: number) => {
    setActive(i);
    root.current?.querySelector<HTMLElement>(`[data-frame="${i}"]`)?.focus();
  };
  const onGridKey = (e: KeyboardEvent) => {
    const next = moveIndex(e.key, false, active, f?.frames.length ?? 0, 3, 4);
    if (next === null) return;
    e.preventDefault();
    focusFrame(next);
  };
  const aspect = f?.layout === 'flat' && f.width && f.height ? f.width / f.height : 1;
  const rows = Math.max(1, Math.ceil((f?.frames.length ?? 12) / 3));
  const facts: [string, string | null | undefined][] = f
    ? [
        ['Length', f.duration ? clock(f.duration) : null],
        ['Size', bytes(f.size)],
        ['Picture', f.width && f.height ? `${f.width} × ${f.height}` : null],
        ['Frame rate', f.fps ? `${f.fps.toFixed(2)} fps` : null],
        ['Bitrate', f.bitrate ? `${(f.bitrate / 1e6).toFixed(1)} Mb/s` : null],
        ['Audio', f.acodec?.toUpperCase()],
      ]
    : [];

  return (
    <section
      ref={root}
      tabIndex={-1}
      aria-label={`Preview sheet, part ${index + 1}`}
      className="fixed inset-0 z-50 flex flex-col bg-bg outline-none"
      data-testid="sheet"
    >
      <header className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface-1 px-4 py-2">
        <button type="button" className="btn" onClick={onClose}>
          <ArrowLeft size={18} aria-hidden /> Back
        </button>
        <h1 className="m-0 max-w-[40ch] truncate font-display text-lg font-bold">
          {t?.dvdId ?? t?.title}
        </h1>
        {files.length > 1 && (
          <div
            role="tablist"
            aria-label="Parts"
            className="flex flex-wrap gap-1"
            onKeyDown={(e) => {
              const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
              if (!step || !files[index + step]) return;
              e.preventDefault();
              go(index + step);
              (e.currentTarget.children[index + step] as HTMLElement).focus();
            }}
          >
            {files.map((x, i) => (
              <button
                key={x.id}
                type="button"
                role="tab"
                id={`tab-${i}`}
                aria-selected={i === index}
                aria-controls="sheet-panel"
                aria-label={`Part ${i + 1}`}
                tabIndex={i === index ? 0 : -1}
                className={`size-9 rounded-md font-mono ${i === index ? 'bg-accent-tint text-accent-text' : 'text-text-muted hover:bg-surface-2'}`}
                onClick={() => go(i)}
              >
                {i + 1}
              </button>
            ))}
          </div>
        )}
        <span className="flex-1" />
        <button type="button" className="btn" onClick={() => set({ sheetFit: !sheetFit })}>
          {sheetFit ? 'Larger pictures' : 'Fit to screen'}
        </button>
      </header>

      {f && (
        <div
          id="sheet-panel"
          {...(files.length > 1 && { role: 'tabpanel', 'aria-labelledby': `tab-${index}` })}
          className="flex min-h-0 flex-1 max-md:flex-col max-md:overflow-y-auto"
        >
          <div className="w-80 shrink-0 overflow-y-auto border-r border-border p-5 max-md:w-full max-md:border-r-0 max-md:border-b">
            {files.length > 1 && (
              <p className="m-0 text-sm text-text-muted">
                Part {index + 1} of {files.length}
              </p>
            )}
            <p className="mt-1 mb-0 font-mono font-medium break-all">{f.name}</p>
            <p className="mt-4 mb-0 flex flex-wrap gap-1">
              {partFacts(f).map((x) => (
                <span key={x} className="badge">
                  {x}
                </span>
              ))}
            </p>
            <dl className="mt-4 mb-0 grid gap-y-1 text-sm">
              {facts
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[88px_1fr]">
                    <dt className="text-text-muted">{k}</dt>
                    <dd className="m-0 font-mono tabular-nums">{v}</dd>
                  </div>
                ))}
            </dl>
            <div className="mt-6 grid gap-2">
              <button
                type="button"
                className="btn-primary"
                onClick={() => void actions.play(index)}
              >
                <Play size={18} weight="fill" aria-hidden />
                {files.length > 1 ? `Play part ${index + 1}` : 'Play'}
              </button>
              <button type="button" className="btn" onClick={() => void actions.reveal()}>
                <FolderOpen size={18} aria-hidden /> Open folder
              </button>
            </div>
          </div>

          <div
            className={`min-w-0 flex-1 p-4 ${sheetFit ? 'sheet-area max-md:h-[80vh] max-md:flex-none' : 'overflow-y-auto'}`}
          >
            {f.frames.length ? (
              // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys for the buttons inside
              <div
                className={sheetFit ? 'sheet-fit' : 'grid grid-cols-3 gap-2'}
                style={{ '--aspect': aspect, '--rows': rows } as CSSProperties}
                onKeyDown={onGridKey}
              >
                {f.frames.map((fr, i) => (
                  <button
                    key={fr.tile}
                    type="button"
                    data-frame={i}
                    tabIndex={i === Math.min(active, f.frames.length - 1) ? 0 : -1}
                    className="relative w-full overflow-hidden rounded-sm bg-frame-matte hover:shadow-glow"
                    style={{ aspectRatio: aspect }}
                    onFocus={() => setActive(i)}
                    onClick={() => setViewer(slideOffset(files, index) + i)}
                  >
                    <img
                      src={fr.tile}
                      alt={`Part ${index + 1}, frame at ${clock(fr.t)}`}
                      width={480}
                      height={Math.round(480 / aspect)}
                      className="pic size-full object-cover"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute bottom-1.5 left-1.5 rounded-xs bg-[rgb(5_4_3/0.78)] px-1.5 py-1 font-mono text-label font-bold text-[#E6DDCE]"
                    >
                      {clock(fr.t)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="grid h-full place-items-center">
                <FramesNote
                  part={f}
                  busy={!!status?.job.running || !!status?.job.external}
                  onRetry={() => void actions.makeFrames()}
                />
              </div>
            )}
          </div>
        </div>
      )}
      {viewer !== null && (
        <Lightbox
          slides={frameSlides(
            files,
            (i, start) => void actions.play(i, start),
            t && !t.jacket ? (p, frame) => void actions.setCover({ part: p, frame }) : undefined,
          )}
          start={viewer}
          onClose={(slide) => {
            setViewer(null);
            // The viewer can cross into another part: follow it, then focus the frame seen last.
            let i = 0;
            while (i < files.length - 1 && slide >= slideOffset(files, i + 1)) i++;
            const frame = slide - slideOffset(files, i);
            if (i !== index) go(i);
            requestAnimationFrame(() => focusFrame(frame));
          }}
        />
      )}
    </section>
  );
}
