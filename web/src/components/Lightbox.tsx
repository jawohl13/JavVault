import { CaretLeft, CaretRight, ImageSquare, Play, X } from '@phosphor-icons/react';
import { type TouchEvent, useEffect, useRef, useState, type WheelEvent } from 'react';
import { useHotkeys, useModal } from '../lib/hooks';
import { usePrefs } from '../lib/store';
import { Toasts } from './Toasts';

export interface Slide {
  src: string;
  alt: string;
  caption: string;
  width: number;
  height: number;
  play?: () => void;
  /** Makes this picture the title's cover (titles without a real one). */
  setCover?: () => void;
}

interface Props {
  slides: Slide[];
  start: number;
  /** Gets the slide that was on screen last, so focus can return to it. */
  onClose: (index: number) => void;
  /** On a phone: swiping goes to the next picture, and Close is at the top. */
  swipe?: boolean;
}

export function Lightbox({ slides, start, onClose, swipe = false }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(start);
  const [revealed, setRevealed] = useState(false);
  const { discreet, set } = usePrefs();
  const slide = slides[index];
  const go = (n: number) => {
    const to = Math.min(slides.length - 1, Math.max(0, n));
    if (to === index) return;
    setIndex(to);
    setRevealed(false);
  };
  const wheel = useRef({ sum: 0, at: 0, stepped: 0 });
  /** One picture per notch. A touchpad sends many small moves: those are added up. */
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return; // zoom
    const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    const delta = e.deltaMode === 0 ? raw : raw * 33; // some browsers count lines
    const w = wheel.current;
    const now = performance.now();
    if (now - w.at > 200 || w.sum * delta < 0) w.sum = 0;
    w.at = now;
    w.sum += delta;
    if (Math.abs(w.sum) < 50 || now - w.stepped < 120) return;
    go(index + Math.sign(w.sum));
    w.sum = 0;
    w.stepped = now;
  };

  const finger = useRef<{ x: number; y: number; at: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => {
    const touch = e.touches[0];
    // Two fingers zoom, and in a zoomed picture one finger moves it.
    const zoomed = (window.visualViewport?.scale ?? 1) > 1.05;
    finger.current =
      swipe && touch && e.touches.length === 1 && !zoomed
        ? { x: touch.clientX, y: touch.clientY, at: performance.now() }
        : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const from = finger.current;
    const touch = e.changedTouches[0];
    finger.current = null;
    if (!from || !touch) return;
    const dx = touch.clientX - from.x;
    const quick = performance.now() - from.at < 250;
    if (Math.abs(dx) < (quick ? 24 : 40)) return;
    if (Math.abs(dx) < 1.5 * Math.abs(touch.clientY - from.y)) return;
    go(index + (dx < 0 ? 1 : -1));
  };

  useModal(dialog);
  const nextButton = useRef<HTMLButtonElement>(null);
  useEffect(() => nextButton.current?.focus(), []);
  // Neighbours load ahead so stepping through is instant.
  const next = slides[index + 1]?.src;
  const afterNext = slides[index + 2]?.src;
  const previous = slides[index - 1]?.src;
  useEffect(() => {
    for (const src of [next, afterNext, previous]) if (src) new Image().src = src;
  }, [next, afterNext, previous]);

  useHotkeys(
    {
      arrowleft: () => go(index - 1),
      arrowright: () => go(index + 1),
      home: () => go(0),
      end: () => go(slides.length - 1),
      p: () => slide?.play?.(),
      b: () => set({ discreet: !discreet }),
    },
    true,
    dialog,
  );

  if (!slide) return null;
  // Just outside the picture, or over its edge when there is no room beside it.
  const { width: w, height: h } = slide;
  const beside = `min(100% - 64px, min(${w / 2}px, ${(50 * w) / h}cqh) + 16px)`;
  const half = (side: 'left' | 'right') => {
    const back = side === 'left';
    const end = index === (back ? 0 : slides.length - 1);
    const Caret = back ? CaretLeft : CaretRight;
    return (
      <button
        ref={back ? undefined : nextButton}
        type="button"
        className={`group absolute inset-y-0 z-10 w-1/2 focus-visible:shadow-none! focus-visible:outline-none! ${back ? 'left-0' : 'right-0'} ${end ? 'cursor-default' : ''}`}
        aria-label={back ? 'Previous picture' : 'Next picture'}
        aria-disabled={end}
        onClick={() => go(index + (back ? -1 : 1))}
      >
        <span
          className={`absolute top-1/2 grid size-12 -translate-y-1/2 place-items-center rounded-md border border-[#7A6F62] bg-[rgb(5_4_3/0.78)] text-[#E6DDCE] outline-offset-2 outline-(--lamp) group-focus-visible:outline-2 ${end ? 'opacity-30' : 'group-hover:border-(--lamp)'}`}
          style={back ? { right: beside } : { left: beside }}
        >
          <Caret size={24} aria-hidden />
        </span>
      </button>
    );
  };
  return (
    <dialog
      ref={dialog}
      aria-label="Picture viewer"
      data-theme="dark" // always dark, whatever the theme
      className="m-0 h-dvh max-h-none w-dvw max-w-none border-0 bg-frame-matte p-0 text-text"
      onClose={() => onClose(index)}
      onWheel={onWheel}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <div
        className={`flex h-full flex-col gap-3 p-4 text-[#E6DDCE] ${swipe ? 'touch-pan-y touch-pinch-zoom pt-[calc(8px+env(safe-area-inset-top))] pb-[calc(12px+env(safe-area-inset-bottom))]' : ''}`}
      >
        {swipe && (
          <button
            type="button"
            className="grid size-12 shrink-0 place-items-center self-end rounded-md"
            aria-label="Close"
            onClick={() => dialog.current?.close()}
          >
            <X size={24} />
          </button>
        )}
        <div
          className={`relative -mx-4 min-h-0 flex-1 [container-type:size] ${revealed ? 'reveal' : ''}`}
        >
          <img
            key={slide.src}
            src={slide.src}
            alt={slide.alt}
            width={slide.width}
            height={slide.height}
            className="pic absolute inset-0 m-auto h-auto max-h-full w-auto max-w-full rounded-sm object-contain"
          />
          {slides.length > 1 && half('left')}
          {slides.length > 1 && half('right')}
        </div>
        <div className="flex min-h-12 flex-wrap items-center justify-center gap-x-4 gap-y-2">
          <p className="m-0 font-mono text-sm" aria-live="polite">
            {slide.caption}
          </p>
          {slides.length > 1 && (
            <p className="m-0 text-sm text-[#B5AB9B] max-lg:hidden">
              Click left or right, scroll, or press ← →
            </p>
          )}
          {discreet && !revealed && (
            <button type="button" className="btn text-[#E6DDCE]!" onClick={() => setRevealed(true)}>
              Show picture
            </button>
          )}
          {slide.play && (
            <button type="button" className="btn-primary h-10" onClick={slide.play}>
              <Play size={18} weight="fill" aria-hidden /> Play from here
            </button>
          )}
          {slide.setCover && (
            <button
              type="button"
              className="btn text-[#E6DDCE]! hover:bg-[#231F1B]!"
              onClick={slide.setCover}
            >
              <ImageSquare size={18} aria-hidden /> Use as cover
            </button>
          )}
          {!swipe && (
            <button
              type="button"
              className="btn text-[#E6DDCE]! hover:bg-[#231F1B]!"
              onClick={() => dialog.current?.close()}
            >
              <X size={18} aria-hidden /> Close
            </button>
          )}
        </div>
      </div>
      <Toasts />
    </dialog>
  );
}
