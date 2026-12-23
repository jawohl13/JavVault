# Installing JavVault

[Windows](#windows) · [Linux](#linux) · [Docker](#docker) · [Playing videos](#playing-videos-on-docker-or-linux) ·
[FlareSolverr](#flaresolverr) · [Development](#development)

## Windows

1. Install [Node.js](https://nodejs.org) 24, or 22.12 or newer. Later versions don't include Corepack, which
   JavVault uses.
2. Install [FFmpeg](https://ffmpeg.org/download.html), for the previews and video details. `ffmpeg` and
   `ffprobe` must be on your `PATH`.
3. Download this repository and double-click **`Open library.cmd`**. Keep its window open while you use
   JavVault. The first time, it installs what it needs, which takes a few minutes and an internet connection.

Your browser opens http://127.0.0.1:8737, which only this PC can reach. The first time, JavVault asks for
two folders: the one with your videos, and one for its own data (covers, previews, details).

**Without a window:** double-click **`JavVault.exe`** instead. It sits next to the clock, maybe behind the
^ arrow; right-click it to open or exit JavVault. Keep the file in this folder and make a shortcut to it if
you want it on the desktop. With `--wait` added to the shortcut, only the icon appears until you choose Open.

## Linux

You need Node.js 24, or 22.12 or newer. On Ubuntu or Debian with an Intel or AMD processor, in this folder:

```sh
sudo apt install ffmpeg build-essential python3 xvfb libwayland-server0 libnss3
corepack pnpm install
corepack pnpm start --open
```

Making subtitles and the tray icon are for Windows only. Play works as described for
[Docker](#playing-videos-on-docker-or-linux).

<details>
<summary><b>WSL and ARM (Raspberry Pi)</b></summary>

**WSL:** run `sudo umount /tmp/.X11-unix` after every start of WSL. It is read-only there, and
FlareSolverr needs it for a virtual screen.

**ARM:** JavVault can't install FlareSolverr by itself there. Run it with Docker and JavVault finds it:

```sh
docker run -d --name flaresolverr --restart unless-stopped -p 127.0.0.1:8191:8191 ghcr.io/flaresolverr/flaresolverr:latest
```

</details>

## Docker

`docker-compose.yml` runs JavVault and FlareSolverr. Your videos are mounted read-only.

```sh
JAVVAULT_LIBRARY=/path/to/videos docker compose up -d --build
```

In PowerShell:

```powershell
$env:JAVVAULT_LIBRARY = 'D:/Videos'; docker compose up -d --build
```

Open http://127.0.0.1:8737 on the same computer and choose `/library` as the folder with your titles. The
data stays in the `javvault` volume, also when the container is made again. `docker compose down` stops it.

| Variable | What it does |
| --- | --- |
| `JAVVAULT_LIBRARY` | The folder with your videos (required) |
| `JAVVAULT_PORT` | Port of the app (8737) |
| `JAVVAULT_DEVICE_PORT` | Port for phones and headsets (8738) |
| `JAVVAULT_LAN_ADDRESS` | This computer's address on your network, like `192.168.1.20`; needed for phones and headsets |

In Docker, JavVault can't make subtitles or open folders on the PC, and previews are slower because they
are made without the graphics card.

## Playing videos on Docker or Linux

**Play** downloads a small playlist (`.m3u8`). Open it and the video streams to your own player, like VLC or
MPC-BE. In Chrome or Edge, right-click the download and choose “Always open files of this type” to skip
that click. Only VLC can start at a chosen picture.

Subtitle files aren't streamed along. To load them, type in **Settings › Player** where the videos are on the
computer you watch on, like `E:\Videos`. The playlist then opens the real file, with the `.srt` next to it.

## FlareSolverr

The sites with details and covers only answer a real browser, so JavVault downloads and runs
[FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) by itself.

- **Windows:** a 380 MB download, 850 MB unpacked, in `%LOCALAPPDATA%\JavVault`.
- **Linux:** a 260 MB download, 750 MB unpacked, in `~/.local/share/JavVault`, and another 45 MB in
  `~/.local/share/undetected_chromedriver`.
- The download is checked against its checksum. FlareSolverr starts and stops together with JavVault.
- If something is wrong, **Settings › Details and pictures** says what. To use a FlareSolverr you run yourself, set
  its address there under *Advanced*.

## Development

| Command | What it does |
| --- | --- |
| `corepack pnpm verify` | Lint, types, unit tests, build and browser tests |
| `docker build --target test .` | The server's tests on Linux |
| `tray/build.cmd` | Makes `JavVault.exe` again after a change to `tray/JavVault.cs` |

The browser tests use Edge and a made-up library in the temp folder, never your real one.
