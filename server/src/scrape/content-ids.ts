/**
 * DMM content-id candidates for a DVD id, using javinizer-go's label → prefix table
 * (data/content-id-prefixes.json, MIT). Examples:
 *   SAVR-271   → savr00271, 84savr00271, h_1241savr00271
 *   3DSVR-1955 → 13dsvr01955, dsvr01955
 *   TMAVR-241  → 55tmavr00241
 *   CCVR-028   → ccvr00028, h_1270ccvr00028
 */
import table from './data/content-id-prefixes.json' with { type: 'json' };

const PREFIXES = (table as { prefixes: Record<string, string[]> }).prefixes;

export function contentIdCandidates(label: string, number: number): string[] {
  let l = label.toLowerCase();
  let preferred: string | null = null;
  // "3DSVR" is DMM's "13" + "dsvr".
  if (l === '3dsvr') {
    l = 'dsvr';
    preferred = '13';
  }
  const n5 = String(number).padStart(5, '0');
  const known = PREFIXES[l];
  const prefixes = known && known.length > 0 ? [...known] : [''];
  if (preferred !== null) {
    prefixes.sort((a, b) => (a === preferred ? -1 : b === preferred ? 1 : 0));
  } else if (l === 'dsvr' && number >= 1000) {
    // DSVR ≥ 1000 exist only as 13dsvr (3DSVR); folder names often drop the "3".
    prefixes.sort((a, b) => (a === '13' ? -1 : b === '13' ? 1 : 0));
  }
  const out = new Set<string>();
  for (const p of prefixes) out.add(`${p}${l}${n5}`);
  if (!known) {
    // Unknown label: also try the common numeric prefixes.
    for (const p of ['1', '84', '55', '13']) out.add(`${p}${l}${n5}`);
  }
  return [...out];
}
