import { useState } from 'react';
import type { SettingsInfo } from '../api/types';
import { field } from './Folders';
import { More, Setting } from './SettingsParts';

/** False when it failed, which the user was told. */
export type Save = (patch: Record<string, unknown>) => Promise<boolean>;

interface Program {
  path: string;
  startArgs: string[];
}

const split = (args: string) => args.trim().split(/\s+/).filter(Boolean);

/** Typed, so it has a button of its own. */
function PlayerForm({
  start,
  askPath = false,
  onSave,
}: {
  start: Program;
  askPath?: boolean;
  onSave: (p: Program) => void;
}) {
  const [path, setPath] = useState(start.path);
  const [args, setArgs] = useState(start.startArgs.join(' '));
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ path, startArgs: split(args) });
      }}
    >
      {askPath && (
        <div>
          <label className="mb-2 block font-medium" htmlFor="player-path">
            Program
          </label>
          <input
            id="player-path"
            className={field}
            value={path}
            placeholder="C:\Program Files\Player\player.exe"
            spellCheck={false}
            onChange={(e) => setPath(e.target.value)}
          />
        </div>
      )}
      <div>
        <label className="mb-2 block font-medium" htmlFor="player-args">
          Options for playing from a picture
        </label>
        <input
          id="player-args"
          className={field}
          value={args}
          spellCheck={false}
          aria-describedby="player-args-help"
          onChange={(e) => setArgs(e.target.value)}
        />
        <p id="player-args-help" className="mt-1 mb-0 text-sm text-text-muted">
          {'{file}'} is the video, {'{ms}'} or {'{s}'} the start time in milliseconds or seconds.
        </p>
      </div>
      <button type="submit" className="btn justify-self-start">
        Save player
      </button>
    </form>
  );
}

function Player({ s, save }: { s: SettingsInfo; save: Save }) {
  const known = s.players.find((p) => p.path.toLowerCase() === s.player.path?.toLowerCase());
  const saved = s.player.path === null ? 'default' : known ? known.path : 'other';
  /** Just chosen: on its way to the server, or "other", which is saved with its own button. */
  const [wanted, setWanted] = useState<string | null>(null);
  const pick = wanted ?? saved;
  /** What was typed for each player before another one was chosen: choosing saves right away. */
  const [typed, setTyped] = useState<Record<string, Program>>({});
  const choose = async (v: string) => {
    if (v === saved) return setWanted(null);
    setWanted(v);
    if (v === 'other') return;
    const { path, startArgs } = s.player;
    if (path !== null) setTyped((all) => ({ ...all, [saved]: { path, startArgs } }));
    const p = typed[v] ?? s.players.find((x) => x.path === v);
    await save({ player: p ? { path: p.path, startArgs: p.startArgs } : { path: null } });
    // What is saved now shows, also when saving failed.
    setWanted((now) => (now === v ? null : now));
  };
  const saveTyped = async (player: Program) => {
    // A path from the list shows as that player from now on.
    if (await save({ player })) setWanted(null);
  };
  const chosen = s.players.find((p) => p.path === pick);
  const name = pick === 'default' ? s.defaultPlayer?.name : chosen?.name;
  const starts =
    pick === 'default'
      ? s.defaultPlayer?.canStart
      : (pick === saved ? s.player.startArgs : chosen?.startArgs)?.some((a) =>
          /\{(ms|s)\}/.test(a),
        );
  return (
    <>
      <Setting
        label="Video player"
        htmlFor="video-player"
        help={
          pick === 'other'
            ? 'Type which program below.'
            : name && starts
              ? `“Play from here” starts ${name} at that picture.`
              : 'JavVault doesn’t know how to give this player a start time, so “Play from here” starts at the beginning.'
        }
      >
        <select
          id="video-player"
          value={pick}
          onChange={(e) => void choose(e.target.value)}
          className="h-10 max-w-full rounded-md border border-border-strong bg-surface-2 px-3"
        >
          <option value="default">
            Windows default{s.defaultPlayer ? ` (${s.defaultPlayer.name})` : ''}
          </option>
          {s.players.map((p) => (
            <option key={p.path} value={p.path}>
              Always {p.name}
            </option>
          ))}
          <option value="other">Another program…</option>
        </select>
      </Setting>
      {pick === 'other' && (
        <div className="setting">
          <PlayerForm
            askPath
            start={
              (saved === 'other' ? null : typed.other) ?? {
                path: saved === 'other' ? (s.player.path ?? '') : '',
                startArgs: s.player.startArgs,
              }
            }
            onSave={(p) => void saveTyped(p)}
          />
        </div>
      )}
      {known && pick === saved && (
        <More key={known.path} summary="Start time options">
          <PlayerForm
            start={{ path: known.path, startArgs: s.player.startArgs }}
            onSave={(p) => void saveTyped(p)}
          />
        </More>
      )}
    </>
  );
}

/** For Docker: with the real files the player finds the subtitles, which a stream doesn't have. */
function PcFolders({ s, save }: { s: SettingsInfo; save: Save }) {
  const [typed, setTyped] = useState(s.pcFolders);
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save({ pcFolders: typed });
      }}
    >
      <p id="pc-folders-help" className="m-0 max-w-[70ch] text-text-muted">
        Are the videos also on the computer you watch on, or on a NAS it can open? Type where. Your
        player then opens the real file and can load the subtitles next to it. Leave it empty to
        stream.
      </p>
      {s.folders.map((f, i) => (
        <div key={f.path}>
          <label className="mb-1 block" htmlFor={`pc-folder-${i}`}>
            <span className="font-mono break-all">{f.path}</span> on your computer
          </label>
          <input
            id={`pc-folder-${i}`}
            className={field}
            value={typed[f.path] ?? ''}
            placeholder="E:\Videos"
            aria-describedby="pc-folders-help"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setTyped({ ...typed, [f.path]: e.target.value })}
          />
        </div>
      ))}
      <button type="submit" className="btn justify-self-start">
        Save folders
      </button>
    </form>
  );
}

/** Settings › Player: rows of the card. */
export function PlayerSettings({ s, save }: { s: SettingsInfo; save: Save }) {
  if (!s.streams) return <Player s={s} save={save} />;
  return (
    <>
      <p className="setting m-0">
        Play downloads a small playlist (.m3u8). Open it, and the video streams to your own player,
        like VLC or MPC-BE.
      </p>
      <More summary="Skip that click">
        <p className="m-0 max-w-[70ch]">
          In Chrome or Edge, right-click the playlist in the list of downloads and choose “Always
          open files of this type”. If the wrong program opens, choose your player for .m3u8 files
          in your computer’s settings.
        </p>
        <p className="m-0 max-w-[70ch] text-text-muted">
          “Play from here” starts at that picture in VLC only. Subtitle files next to a video aren’t
          streamed.
        </p>
      </More>
      <More
        summary="Subtitles: open the files themselves (optional)"
        startOpen={Object.values(s.pcFolders).some(Boolean)}
      >
        <PcFolders s={s} save={save} />
      </More>
    </>
  );
}
