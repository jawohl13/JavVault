/**
 * DVD-ID extraction from noisy folder / file names.
 *
 * Inspired by javinizer-go's internal/matcher, narrowed to the shapes found in
 * this library (see test/id-matcher.test.ts for the real-world cases):
 *   2023-10-27 SAVR-271 8K            -> SAVR-271   (hyphen form)
 *   第一會所新片@SIS001@KIWVR-328-A      -> KIWVR-328  (site prefix up to last @)
 *   546265_3xplanet_SAVR-995_001       -> SAVR-995
 *   savr00271vrv18khia1                -> SAVR-271   (DMM content-id form)
 *   13dsvr01955_1_8k                   -> 3DSVR-1955 (13 + dsvr = 3DSVR)
 *   h_1270ccvr00028vrv1uhqe1           -> CCVR-028   (h_NNNN maker prefix)
 *   4k2.com@55tmavr00241_1_8k          -> TMAVR-241  (numeric content prefix)
 */

export interface IdMatch {
  /** Display ID, e.g. "SAVR-271". Numbers are padded to at least 3 digits. */
  dvdId: string;
  label: string;
  number: number;
  /** Grouping key: aliases (DSVR/3DSVR) collapse to the same key. */
  key: string;
  form: 'hyphen' | 'content-id';
  /** The piece of the name it was read from, as written there. */
  token: string;
}

/** Labels that are written differently in DVD form vs content-id form. */
const CONTENT_PREFIX_LABEL: Record<string, string> = {
  '13dsvr': '3DSVR',
};

/** Labels whose leading digit is genuine (everything else drops it: 1nhvr → NHVR). */
const KEEP_DIGIT_LABELS = new Set(['3dsvr']);

/** Labels that are the same title line (grouping only). */
const ALIAS_KEY: Record<string, string> = {
  '3DSVR': 'DSVR',
};

/** Tokens that look like IDs but are not (resolution / codec / release-group noise). */
const NOISE_LABELS = new Set([
  'VR',
  'MP',
  'MKX',
  'FISHEYE',
  'PART',
  'EP',
  'CD',
  'DISC',
  'HEVC',
  'H',
  'X',
  'XXX',
  'FHD',
  'UHD',
  'HQ',
  'UHQ',
  'SBS',
  'LR',
  'TB',
  'SIS',
  'COM',
  'WWW',
  'NET',
  'ORG',
  'P',
]);

/** What cameras and people call any video: "GOPR0123", "clip001". */
const FILE_WORDS = new Set(
  'CLIP MOVIE VIDEO VID IMG DSC DSCN DSCF GOPR MVI SCENE SAMPLE TRAILER FILE'.split(' '),
);

function make(label: string, num: string, form: IdMatch['form'], token: string): IdMatch | null {
  const L = label.toUpperCase();
  const n = Number.parseInt(num, 10);
  if (!Number.isFinite(n) || n === 0 || NOISE_LABELS.has(L)) return null;
  const dvdId = `${L}-${String(n).padStart(3, '0')}`;
  const key = `${ALIAS_KEY[L] ?? L}-${n}`;
  return { dvdId, label: L, number: n, key, form, token };
}

const SITE = /^(www\.)?[\w-]+(\.[\w-]+)*\.[a-z]{2,6}$/i;
const HAS_ID = /(?<![a-z0-9])\d?[a-z]{2,10}-\d{3,5}(?![0-9])/i;

/** Without the name of the site it is from: in front ("site.com@ID"), or behind ("ID@site.com"). */
function withoutSite(name: string): string {
  const at = name.lastIndexOf('@');
  if (at < 0) return name;
  const before = name.slice(0, at);
  const after = name.slice(at + 1);
  const idBehind = HAS_ID.test(after) || /[a-z]{2,10}\d{5}(?![0-9])/i.test(after);
  const siteBehind = SITE.test(after) && !SITE.test(before);
  const idInFront = HAS_ID.test(before) && !SITE.test(before);
  return siteBehind || (idInFront && !idBehind) ? withoutSite(before) : after;
}

/** Removes date prefixes, the name of a site before or after an "@", and file extensions. */
export function cleanName(name: string): string {
  const bare = name
    .replace(/\.(mp4|mkv|wmv|avi|mov|m4v|webm|srt|ass|vtt)$/i, '')
    .replace(/^\d{4}-\d{2}-\d{2}\s+/, '')
    .replace(/^(?:\[[^\]]*\]\s*)+/, '');
  return withoutSite(bare).trim();
}

// Not "Remux-1080p": that is a picture size.
const HYPHEN = /(?<![a-z0-9])(\d?[a-z]{2,10})-(\d{2,5})(?![0-9]|p(?![a-z]))/gi;
// Content-id at the start: optional h_NNNN / numeric prefix, label, zero-padded number.
// Not "movie1080p" either.
const CONTENT_ID =
  /^(?:h_\d{3,4}|(\d{1,3}))?([a-z]{2,10})(?!(?:360|480|540|576|720|1080|1440|2160|4320)p(?![a-z]))(\d{3,5})(?![0-9])/i;

/** An episode of a series: "Star Trek S07E08 - The Siege of AR-558". */
const EPISODE = /(?<![a-z0-9])s\d{1,2}e\d{1,3}(?![0-9])/i;

/**
 * IDs in names have 3 digits or more ("SAVR-027"): "Quartet-01" is an episode. Someone who types
 * an ID may leave the zeros out.
 */
export function extractId(rawName: string, minDigits = 3): IdMatch | null {
  const name = cleanName(rawName);
  if (EPISODE.test(name)) return null;

  for (const m of name.matchAll(HYPHEN)) {
    if ((m[2] ?? '').length < minDigits) continue;
    // A leading digit is only part of the label for 3DSVR; "1nhvr-184" is content-id noise.
    const raw = (m[1] ?? '').toLowerCase();
    const label = /^\d/.test(raw) && !KEEP_DIGIT_LABELS.has(raw) ? raw.slice(1) : raw;
    const hit = make(label, m[2] ?? '', 'hyphen', m[0]);
    if (hit) return hit;
  }

  const c = CONTENT_ID.exec(name);
  if (c) {
    const prefix = c[1] ?? '';
    const label = (c[2] ?? '').toLowerCase();
    if (!prefix && FILE_WORDS.has(label.toUpperCase())) return null;
    const mapped = CONTENT_PREFIX_LABEL[`${prefix}${label}`];
    // A bare number like "4Z63790R" must not become an ID: require ≥2 letters (regex) and
    // a zero-padded or ≥3-digit number (regex) — plus reject pure noise labels in make().
    const hit = make(mapped ?? label, c[3] ?? '', 'content-id', c[0]);
    if (hit) return hit;
  }
  return null;
}

export interface Identified {
  match: IdMatch | null;
  source: 'file' | 'folder' | null;
  /** Set when the two names disagree. */
  conflict: string | null;
}

/** The ID of a video, from its own name or else its folder's. */
export function identify(fileName: string, folderName: string): Identified {
  const file = extractId(fileName);
  const folder = extractId(folderName);
  const conflict =
    file && folder && file.key !== folder.key
      ? `folder says ${folder.dvdId}, file says ${file.dvdId}`
      : null;
  // "part001" in a folder "ABP-123": letters with a number are only an ID by themselves when they
  // are written the way DMM does, with five digits.
  const loose = file?.form === 'content-id' && !/\d{5}$/.test(file.token);
  if (conflict && loose && folder?.form === 'hyphen') {
    return { match: folder, source: 'folder', conflict };
  }
  if (file) return { match: file, source: 'file', conflict };
  return { match: folder, source: folder ? 'folder' : null, conflict: null };
}

const TYPED = /^(?:h_\d{3,4}|\d{1,3})?[a-z]{2,10}-?\d{2,5}$/i;

/** An ID the user typed ("savr271", "SAVR-271", "55tmavr00241"): all of it must be the ID. */
export function parseId(text: string): IdMatch | null {
  const s = text.trim();
  return TYPED.test(s) ? extractId(s, 2) : null;
}
