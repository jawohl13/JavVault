/** The looks to choose from, in the order of the picker. Their colours are in styles/theme.css. */
export const THEMES = [
  { value: 'system', label: 'Like Windows' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'yotsuba', label: 'Yotsuba' },
  { value: 'yotsuba-b', label: 'Yotsuba B' },
  { value: 'futaba', label: 'Futaba' },
  { value: 'burichan', label: 'Burichan' },
  { value: 'tomorrow', label: 'Tomorrow' },
  { value: 'photon', label: 'Photon' },
] as const;

export type Theme = (typeof THEMES)[number]['value'];
/** What is really on screen. */
export type ShownTheme = Exclude<Theme, 'system'>;

/** `saved` can be anything: it comes out of the browser's storage. public/theme.js does the same. */
export function shownTheme(saved: string, windowsIsDark: boolean): ShownTheme {
  if (saved === 'system') return windowsIsDark ? 'dark' : 'light';
  return THEMES.some((t) => t.value === saved) ? (saved as ShownTheme) : 'dark';
}

/** The picture in the browser's tab. */
export const themeIcon = (theme: ShownTheme) =>
  theme === 'dark' || theme === 'light' ? '/icon.svg' : `/icon-${theme}.svg`;
