/** Tests set `wide` to false for a narrow window, or `size` for a phone or tablet. */
export const screenSize: { wide: boolean; size: [number, number] | null } = {
  wide: true,
  size: null,
};

export function mediaMatches(query: string): boolean {
  if (!screenSize.size) return screenSize.wide;
  const [w, h] = screenSize.size;
  if (query.includes('orientation: portrait')) return h >= w;
  const limits = [...query.matchAll(/\((min|max)-(width|height): (\d+)px\)/g)];
  return (
    limits.length > 0 &&
    limits.every(([, end, side, px]) => {
      const now = side === 'width' ? w : h;
      return end === 'min' ? now >= Number(px) : now <= Number(px);
    })
  );
}
