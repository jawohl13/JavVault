import { useId } from 'react';

/** One of a few options, all visible. */
export function Choice<T extends string | number>({
  legend,
  value,
  options,
  onChange,
  hideLegend = false,
  disabled = false,
}: {
  legend: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  /** Still read out by screen readers. */
  hideLegend?: boolean;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="m-0 border-0 p-0" disabled={disabled}>
      <legend className={hideLegend ? 'sr-only' : 'mb-2 p-0 font-medium'}>{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className={`relative flex h-10 items-center gap-2 rounded-md border px-3 has-focus-visible:outline-2 has-focus-visible:outline-focus ${disabled ? 'opacity-60' : 'cursor-pointer'} ${value === o.value ? 'border-accent bg-accent-tint text-accent-text' : 'border-border-strong'}`}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === o.value}
              onChange={() => onChange(o.value)}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
