import { describe, expect, it } from 'vitest';
import { whisperjavArgs } from '../src/media/whisperjav.js';
import { DEFAULT_COMMAND, formatCommand, parseCommand } from '../src/subtitles/command.js';

describe('The WhisperJAV command', () => {
  it('comes back as it went in', () => {
    expect(formatCommand(parseCommand(DEFAULT_COMMAND))).toBe(DEFAULT_COMMAND);
    for (const args of [
      ['--pass1-params', '{"beam_size": 5, "x": "a\\"b"}'],
      ['--credit', 'C:\\my dir\\', '--initial-prompt', "it's"],
      ['--pass1-vad-threshold', '-0.5', '--config', 'C:\\a.json'],
    ]) {
      const text = formatCommand({ exe: 'C:\\My Apps\\whisperjav.exe', args });
      expect(parseCommand(text)).toEqual({
        exe: 'C:\\My Apps\\whisperjav.exe',
        args,
        leftOut: [],
      });
    }
  });

  it.each([
    'whisperjav "E:\\a b\\GAG-001.mp4" --mode fast --output-dir source --translate --translate-provider ollama --keep-temp',
    'whisperjav.exe --mode fast --output-dir "E:\\a b" --translate-model x --yes E:\\GAG-001.mp4',
    '& whisperjav `\n  --mode fast `\n  --temp-dir=C:\\t `\n  --no-signature "GAG-001.MKV"',
    'whisperjav --mode fast ^\r\n --output-dir \\\r\n E:\\x',
    '--mode fast',
  ])('takes only the options that are the user’s: %s', (text) => {
    expect(parseCommand(text)).toMatchObject({ exe: null, args: ['--mode', 'fast'] });
  });

  it('says what it left out', () => {
    const { leftOut } = parseCommand('whisperjav --output-dir source --mode fast --translate');
    expect(leftOut).toEqual(['--output-dir', '--translate']);
  });

  it.each([
    ['', /empty/],
    ['python -m whisperjav.main', /Start the command with whisperjav/],
    ['C:\\Windows\\System32\\cmd.exe /c del', /Start the command with whisperjav/],
    ['\\\\server\\x\\whisperjav.exe --ensemble', /full path/],
    ['whisperjav --credit "x', /without a second one/],
    ['whisperjav --subs-language direct-to-english', /has to write Japanese/],
    ['whisperjav --task=translate', /has to write Japanese/],
    ['whisperjav --language korean', /has to write Japanese/],
  ])('refuses %s', (text, why) => expect(() => parseCommand(text)).toThrow(why));

  it('gets the video, and sends its files to the data folder', () => {
    const command = parseCommand('whisperjav --mode fast --output-dir E:\\');
    const args = whisperjavArgs({ command, video: 'V.mp4', outputDir: 'OUT', tempDir: 'TMP' });
    expect(args).toEqual(
      'V.mp4 --mode fast --no-signature --no-progress --output-dir OUT --temp-dir TMP'.split(' '),
    );
  });
});
