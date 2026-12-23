import type { ReactNode } from 'react';
import { useShownTheme } from '../lib/hooks';
import type { ShownTheme } from '../lib/themes';

/** As in assets/mark.svg. */
const booth = (
  <>
    <path
      className="fill-current"
      d="M14 12H50a12 12 0 0 1 12 12V40a12 12 0 0 1-12 12H44L37 40.91A12 12 0 1 0 27 40.91L20 52H14a12 12 0 0 1-12-12V24a12 12 0 0 1 12-12z"
    />
    <circle cx="32" cy="30" r="7" className="fill-accent" />
  </>
);
/** Filled and outlined, like the labels of a post form. */
const label = (
  <>
    <path
      className="fill-accent stroke-current"
      strokeWidth="3"
      d="M6 13.5H58A2.5 2.5 0 0 1 60.5 16V48A2.5 2.5 0 0 1 58 50.5H44.83L38.51 40.48A11.5 11.5 0 1 0 25.49 40.48L19.17 50.5H6A2.5 2.5 0 0 1 3.5 48V16A2.5 2.5 0 0 1 6 13.5Z"
    />
    <circle cx="32" cy="31" r="6" className="fill-current" />
  </>
);
const pixel = (
  <>
    <path
      className="fill-current"
      d="M8 12H56V16H60V48H56V52H48V48H44V44H40V40H44V24H40V20H24V24H20V40H24V44H20V48H16V52H8V48H4V16H8Z"
    />
    <path className="fill-accent" d="M24 24H40V40H24Z" />
  </>
);
/** An outline with a text cursor in it. */
const cursor = (
  <>
    <path
      fill="none"
      className="stroke-current"
      strokeWidth="3"
      d="M9 13.5H55A5.5 5.5 0 0 1 60.5 19V45A5.5 5.5 0 0 1 55 50.5H44.83L38.51 40.48A11.5 11.5 0 1 0 25.49 40.48L19.17 50.5H9A5.5 5.5 0 0 1 3.5 45V19A5.5 5.5 0 0 1 9 13.5Z"
    />
    <path className="fill-accent" d="M28 24H36V38H28Z" />
  </>
);
/** Light falls out of the lens. */
const beam = (
  <>
    <path
      className="fill-current"
      d="M10 12H54a8 8 0 0 1 8 8V44a8 8 0 0 1-8 8H44L37 40.91A12 12 0 1 0 27 40.91L20 52H10a8 8 0 0 1-8-8V20a8 8 0 0 1 8-8z"
    />
    <path className="fill-accent" opacity=".45" d="M28 35H36L41 52H23Z" />
    <circle cx="32" cy="30" r="7" className="fill-accent" />
  </>
);

const DRAWING: Record<ShownTheme, ReactNode> = {
  dark: booth,
  light: booth,
  yotsuba: label,
  'yotsuba-b': label,
  futaba: pixel,
  burichan: pixel,
  tomorrow: cursor,
  photon: beam,
};

/**
 * The mark of JavVault: a VR visor whose nose notch is a keyhole, drawn in the style of the theme.
 * Cropped to the shape so it stands on the text baseline.
 */
export function Mark({ theme, className = '' }: { theme?: ShownTheme; className?: string }) {
  const shown = useShownTheme();
  return (
    <svg
      viewBox="2 12 60 40"
      width="54"
      height="36"
      aria-hidden="true"
      data-mark={theme ?? shown}
      className={`mark ${className}`}
    >
      {DRAWING[theme ?? shown]}
    </svg>
  );
}
