/**
 * The WhisperJAV command from Settings. The user pastes the one they use themselves; JavVault adds
 * the video and where the files go, and leaves out what it does itself. It is never run by a
 * shell: it is taken apart here.
 */
import path from 'node:path';
import { InvalidSettingError } from '../fs/settings.js';

export interface WhisperCommand {
  /** Full path of whisperjav.exe; null: where its installer puts it. */
  exe: string | null;
  args: string[];
}

/** The user's own settings (2026-12-22): Cohere, then Parakeet, merged with Cohere leading. */
export const DEFAULT_COMMAND = `whisperjav
--ensemble
--ensemble-serial
--pass1-pipeline cohere-crispasr
--pass1-sensitivity balanced
--pass1-speech-segmenter firered-vad
--pass1-model cohere-asr-ja-v0.1
--pass1-scene-detector semantic
--pass2-pipeline parakeet-crispasr
--pass2-sensitivity aggressive
--pass2-speech-segmenter ten
--pass2-model parakeet-tdt-0.6b-ja
--pass2-scene-detector semantic
--merge-strategy pass1_primary
--subs-language native
--language japanese
--model-refresh-audio-minutes 20`;

/** Decided by JavVault, or of no use to it. */
const OURS =
  /^(--(output-dir|output-format|temp-dir|keep-temp|skip-existing|translate(-.+)?|ollama-.+|stream|yes|no-signature|no-progress|help|version|check|check-verbose|dump-params)|-[hy])$/i;
/** The video, or something that stands for it. */
const VIDEO = /^\{(file|input|video)\}$|\.(mp4|mkv|avi|wmv|m4v|mov|ts|m2ts|iso|webm|mpg)$/i;

/** Splits it the way Windows does: "…" keeps spaces, \" is a quote. '…' works as well. */
function words(text: string): string[] {
  // A line that goes on: ^ in cmd, ` in PowerShell, \ in other shells.
  const line = text.replace(/(^|\s)[\^`\\][ \t]*\r?\n/g, '$1 ');
  const out: string[] = [];
  let word: string | null = null;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    const slashes = quote === "'" ? '' : (/^\\+(?=")/.exec(line.slice(i))?.[0] ?? '');
    if (slashes) {
      word = (word ?? '') + '\\'.repeat(Math.floor(slashes.length / 2));
      i += slashes.length - 1;
      if (slashes.length % 2) {
        word += '"';
        i++;
      }
    } else if (quote ? c === quote : c === '"' || c === "'") {
      quote = quote ? '' : c;
      word ??= '';
    } else if (!quote && /\s/.test(c)) {
      if (word !== null) out.push(word);
      word = null;
    } else word = (word ?? '') + c;
  }
  if (quote) throw new InvalidSettingError(`There is a ${quote} without a second one.`);
  if (word !== null) out.push(word);
  return out;
}

const isOption = (word: string) => /^--?[a-z]/i.test(word);

function program(word: string): string | null {
  const name = path.win32.basename(word).toLowerCase();
  if (name !== 'whisperjav' && name !== 'whisperjav.exe') {
    throw new InvalidSettingError('Start the command with whisperjav, then its options.');
  }
  if (!/[\\/]/.test(word)) return null;
  if (!/^[a-z]:[\\/].+\.exe$/i.test(word)) {
    throw new InvalidSettingError('Give the full path of whisperjav.exe, starting with a drive.');
  }
  return word;
}

/** `leftOut`: options that were taken out, because JavVault decides those. */
export function parseCommand(text: string): WhisperCommand & { leftOut: string[] } {
  const list = words(text);
  if (list[0] === '&') list.shift(); // PowerShell
  const first = list[0];
  if (first === undefined) throw new InvalidSettingError('The command is empty.');
  const exe = isOption(first) ? null : program(first);
  const args: string[] = [];
  const leftOut = new Set<string>();
  // An option has one value or none; other words are the video.
  let option: { name: string; value?: string } | null = null;
  const done = () => {
    if (!option) return;
    const { name, value } = option;
    const [bare = name, inline] = name.split(/=(.*)/s);
    if (OURS.test(bare)) leftOut.add(bare);
    else {
      checkJapanese(bare, inline ?? value);
      args.push(name, ...(value === undefined ? [] : [value]));
    }
    option = null;
  };
  for (const word of isOption(first) ? list : list.slice(1)) {
    if (isOption(word)) {
      done();
      option = { name: word };
    } else if (option && option.value === undefined && !VIDEO.test(word)) option.value = word;
  }
  done();
  return { exe, args, leftOut: [...leftOut] };
}

/** The translator gets Japanese. */
function checkJapanese(option: string, value: string | undefined): void {
  const wanted: Record<string, string> = {
    '--subs-language': 'native',
    '--task': 'transcribe',
    '--language': 'japanese',
  };
  const right = wanted[option];
  if (right && value !== right) {
    throw new InvalidSettingError(
      `JavVault does the translating, so WhisperJAV has to write Japanese: use ${option} ${right}, or leave it out.`,
    );
  }
}

const quoted = (word: string): string =>
  /^[^\s"']+$/.test(word)
    ? word
    : `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

/** One option per line, for the text box. */
export function formatCommand({ exe, args }: WhisperCommand): string {
  const lines = [exe ? quoted(exe) : 'whisperjav'];
  for (const word of args) {
    if (isOption(word)) lines.push(quoted(word));
    else lines.push(`${lines.pop()} ${quoted(word)}`);
  }
  return lines.join('\n');
}
