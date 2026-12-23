import { CircleNotch } from '@phosphor-icons/react';
import type { PartDetail } from '../api/types';
import { clock } from '../lib/format';
import type { Slide } from './Lightbox';

/** Every frame of the title in play order, as lightbox slides. */
export function frameSlides(
  files: PartDetail[],
  play: (index: number, start: number) => void,
  setCover?: (part: string, frame: number) => void,
): Slide[] {
  return files.flatMap((f, part) =>
    f.frames.map((fr, i) => ({
      src: fr.view,
      alt: `Part ${part + 1}, frame at ${clock(fr.t)}`,
      caption: `Part ${part + 1} · ${clock(fr.t)}${f.duration ? ` / ${clock(f.duration)}` : ''} · frame ${i + 1} of ${f.frames.length}`,
      width: fr.w,
      height: fr.h,
      play: () => play(part, fr.t),
      ...(setCover && { setCover: () => setCover(f.id, fr.i) }),
    })),
  );
}

/** Index of a part's first slide within frameSlides(). */
export const slideOffset = (files: PartDetail[], part: number): number =>
  files.slice(0, part).reduce((n, f) => n + f.frames.length, 0);

/** Why a part has no pictures (yet). */
export function FramesNote({
  part,
  busy,
  onRetry,
}: {
  part: PartDetail;
  busy: boolean;
  onRetry: () => void;
}) {
  if (part.framesStatus === 'failed') {
    return (
      <div className="text-sm">
        <p className="m-0 text-danger">
          Couldn’t read this video.{' '}
          {part.framesError && <span className="font-mono break-words">{part.framesError}</span>}
        </p>
        <button type="button" className="btn-text" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  return (
    <p className="m-0 flex items-center gap-2 text-sm text-text-muted">
      {busy && <CircleNotch size={16} className="animate-spin" aria-hidden />}
      {busy ? 'Waiting for its preview pictures' : 'No preview yet'}
    </p>
  );
}
