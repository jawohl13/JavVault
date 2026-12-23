import { usePrefs } from '../lib/store';
import { type ShownTheme, THEMES } from '../lib/themes';
import { Mark } from './Logo';

/** Has a data-theme of its own, so it is drawn with that theme's colours, letters and mark. */
function Swatch({ theme, small, bare }: { theme: ShownTheme; small: boolean; bare?: boolean }) {
  return (
    <span data-theme={theme} className={`theme-swatch ${small ? 'theme-swatch-small' : ''}`}>
      <Mark theme={theme} className={small ? 'h-5 w-7.5' : 'h-6 w-9'} />
      {!bare && (
        <span className="swatch-post">
          <b>Aa</b>
          <i />
          {!small && <i />}
        </span>
      )}
    </span>
  );
}

/** Settings, and the phone's More panel (`small`). The page itself shows what was chosen. */
export function ThemePicker({
  name,
  small = false,
  systemLabel,
}: {
  name: string;
  small?: boolean;
  /** What "system" is called here: on a phone it isn't Windows. */
  systemLabel?: string;
}) {
  const { theme, set } = usePrefs();
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={small ? 'caps mb-2 p-0' : 'mb-3 p-0 font-medium'}>Theme</legend>
      <div
        className={`grid gap-2 ${small ? 'grid-cols-3' : 'grid-cols-2 min-[720px]:grid-cols-3 min-[720px]:gap-3'}`}
      >
        {THEMES.map(({ value, label }) => (
          <label
            key={value}
            className={`theme-tile ${value === 'system' && !small ? 'max-[719px]:col-span-2' : ''}`}
          >
            <span aria-hidden="true" className="block">
              {value === 'system' ? (
                <span className="grid grid-cols-2">
                  <Swatch theme="light" small={small} bare />
                  <Swatch theme="dark" small={small} bare />
                </span>
              ) : (
                <Swatch theme={value} small={small} />
              )}
            </span>
            <span
              className={`flex min-h-10 items-center gap-2 border-t border-border-strong ${small ? 'px-2 text-sm leading-tight' : 'px-3'}`}
            >
              <input
                type="radio"
                name={name}
                value={value}
                checked={theme === value}
                onChange={() => set({ theme: value })}
                className="size-4 shrink-0 accent-accent-text"
              />
              {value === 'system' ? (systemLabel ?? label) : label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
