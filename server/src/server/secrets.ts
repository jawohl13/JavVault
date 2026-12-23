import { timingSafeEqual } from 'node:crypto';

/** Compares without giving away, through how long it takes, how much was right. */
export const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
