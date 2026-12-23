import { expect, it } from 'vitest';

const css = Object.values(
  import.meta.glob<string>('../src/styles/theme.css', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
)[0] as string;

const light = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const themes = [...css.matchAll(/^\[data-theme="([\w-]+)"\] \{([^}]*)/gm)].flatMap(
  ([, name, body]) => {
    const colors = Object.fromEntries(
      [...(body ?? '').matchAll(/--color-([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
    );
    return colors['accent-text'] ? [{ name, colors }] : [];
  },
);

it('finds all 8 themes', () => expect(themes).toHaveLength(8));

it.each(themes)('$name: text can be read on every surface (4.5:1)', ({ colors }) => {
  const low = ['text', 'text-muted', 'accent-text'].flatMap((text) =>
    ['bg', 'surface-1', 'surface-2', 'surface-3'].flatMap((on) => {
      const ratio = contrast(colors[text] as string, colors[on] as string);
      return ratio < 4.5 ? [`${text} on ${on}: ${ratio.toFixed(2)}`] : [];
    }),
  );
  expect(low).toEqual([]);
});
