/** Is a subtitle file English? Its name often doesn't say ("GAG-001.srt"), so its text decides. */
import { decodeText, parseCues } from '../server/media.js';

/**
 * 'empty': no subtitles in it at all. 'unreadable': there is something in it, but not what a
 * subtitle file looks like, so nothing can be said about it.
 */
export type SubtitleLanguage = 'english' | 'other' | 'empty' | 'unreadable';

/** The spoken text of an .ass file is the tenth field of its Dialogue lines. */
const dialogue = (text: string): string[] =>
  [...text.matchAll(/^Dialogue:(?:[^,\r\n]*,){9}(.*)$/gm)].map((m) =>
    (m[1] ?? '').replace(/\{[^{}]*\}|\\[Nnh]/g, ' ').trim(),
  );

const COMMON = {
  english: 'the you and is are of to that this my your it have what with not don’t it’s i’m',
  // What is an English word as well ("die", "was", "me") is left out.
  others:
    'und ich nicht das ist ein eine wir sie mir mich dich aber auch ' + // German
    'que el los las es una por para con pero muy estás está más ' + // Spanish
    'je tu est les vous pas une des dans avec c’est mais oui ' + // French
    'che non è di sono il mi sei bene anche ' + // Italian
    'você não uma isso está meu sim ' + // Portuguese
    'ik je het een niet dat wat jij ' + // Dutch
    'yang tidak aku kamu itu ini saya', // Indonesian
};
const ENGLISH = new Set(COMMON.english.split(' '));
const OTHERS = new Set(COMMON.others.split(' '));

/** Latin letters, but clearly another language. When in doubt it is English, and left alone. */
function foreign(lines: readonly string[]): boolean {
  let english = 0;
  let others = 0;
  for (const word of lines
    .join(' ')
    .toLowerCase()
    .replaceAll("'", '’')
    .match(/[\p{L}’]+/gu) ?? []) {
    if (ENGLISH.has(word)) english++;
    else if (OTHERS.has(word)) others++;
  }
  return others >= 3 && others > english * 2;
}

export function languageOf(name: string, file: Buffer | null): SubtitleLanguage {
  if (!file) return 'unreadable'; // too big to be one
  const lines = /\.ass$/i.test(name)
    ? dialogue(decodeText(file)).filter(Boolean)
    : parseCues(file).map((c) => c[2]);
  if (!lines.length) return decodeText(file).trim().length < 20 ? 'empty' : 'unreadable';
  // Counted per line: a file with both languages has English on every line, and that is enough.
  const english = lines.filter((l) => /[a-z]{2}/i.test(l)).length;
  return english >= lines.length / 2 && !foreign(lines) ? 'english' : 'other';
}
