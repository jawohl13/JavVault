/**
 * The React Compiler skips a component it can't handle without a word, and then that one draws
 * itself again far too often. (It did so for every component with default values under Babel 8.)
 */
import { transformAsync } from '@babel/core';
import { expect, it } from 'vitest';

const files = import.meta.glob<string>('../src/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

it('handles every component and hook', async () => {
  const skipped: string[] = [];
  let compiled = 0;
  const logger = {
    logEvent(file: string | null, event: { kind: string; fnLoc?: { start?: { line: number } } }) {
      if (event.kind === 'CompileSuccess') compiled++;
      else skipped.push(`${file}:${event.fnLoc?.start?.line} ${JSON.stringify(event)}`);
    },
  };
  for (const [file, code] of Object.entries(files)) {
    await transformAsync(code, {
      filename: file,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ['jsx', 'typescript'] },
      plugins: [['babel-plugin-react-compiler', { logger }]],
    });
  }
  expect(skipped).toEqual([]);
  expect(compiled).toBeGreaterThan(100);
}, 60_000);
