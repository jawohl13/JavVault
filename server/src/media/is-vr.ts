/** Is a title VR? The first rule that knows decides; see docs/design/ui-spec.md §12.4. */
import type { FolderType } from '../fs/config.js';
import { hasVrTag } from './vr-format.js';

export interface VrFacts {
  /** The user's own choice for this title. */
  choice: 'vr' | 'nonvr' | null;
  /** The type of the library folder it is in. */
  folder: FolderType;
  genres: string[];
  /** Label of the ID, like "SAVR". */
  label: string | null;
  files: { name: string; size: number; width: number | null; height: number | null }[];
}

export type VrReason = 'choice' | 'folder' | 'genre' | 'name' | 'shape' | 'unknown';

/** Two pictures side by side (2:1), or one above the other (1:1). */
function vrShape(w: number, h: number): boolean {
  const ratio = w / h;
  if (w >= 2880) return (ratio > 1.8 && ratio < 2.2) || (ratio > 0.9 && ratio < 1.1);
  return ratio > 1.95 && ratio < 2.05;
}

export function isVr(t: VrFacts): { vr: boolean; reason: VrReason } {
  if (t.choice) return { vr: t.choice === 'vr', reason: 'choice' };
  if (t.folder === 'vr') return { vr: true, reason: 'folder' };
  // DMM's "VR Exclusive" (VR専用), "High-Quality VR", "8KVR". Also in a non-VR folder: a title
  // whose name didn't give it away must not turn up between the non-VR ones.
  if (t.genres.some((g) => g.includes('VR'))) return { vr: true, reason: 'genre' };
  if (t.folder === 'nonvr') return { vr: false, reason: 'folder' };
  if (/VR$/i.test(t.label ?? '') || t.files.some((f) => hasVrTag(f.name))) {
    return { vr: true, reason: 'name' };
  }
  const [main] = t.files.filter((f) => f.width && f.height).sort((a, b) => b.size - a.size);
  if (main?.width && main.height) {
    return { vr: vrShape(main.width, main.height), reason: 'shape' };
  }
  return { vr: true, reason: 'unknown' };
}
