/** Tiny argv helpers shared by the CLIs. Invalid numbers exit with code 2 instead of silently misbehaving. */
const argv = process.argv.slice(2);

export const flag = (name: string): boolean => argv.includes(name);

export function value(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** Parses a positive integer option; returns `fallback` when absent. */
export function positiveInt(name: string, fallback?: number): number | undefined {
  const raw = value(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`${name} must be a positive whole number (got "${raw}")`);
    process.exit(2);
  }
  return n;
}

export const list = (name: string): string[] | undefined =>
  value(name)
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
