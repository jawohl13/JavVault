<div align="center">

<img src="assets/icon.svg" width="72" height="72" alt="">

# JavVault

**A private library for your own JAV collection, VR and standard.**

[Installing](#installing) · [User guide](guide/using.md) · [Docker](guide/installing.md#docker) · [Troubleshooting](#troubleshooting)

<img src="screenshots/library.gif" width="1024" alt="The library, with filters on the left and a grid of covers, shown in each of the 8 themes">

<sub>The titles, names and covers in the screenshots are made up.</sub>

</div>

JavVault scans your video folders, finds the details and covers, makes preview pictures, and plays each title
in your own video player. It runs on your PC and never moves, renames or deletes a video.

## Features

- Browse and search by actress, maker, genre, year, resolution and more.
- Show VR titles, standard titles or both, with one switch.
- See a sheet of preview pictures for every video, and start playing from any of them.
- Make [English subtitles](guide/using.md#english-subtitles) from the Japanese audio, on your own PC (Windows).
- **Works with HereSphere:** browse and play your VR titles [right in your Quest headset](guide/using.md#watch-on-other-devices). DeoVR works too.
- Watch on [phones and tablets](guide/using.md#watch-on-other-devices) at home, behind a PIN.
- Use folders on your PC or on a NAS.
- Press `B` to blur every picture.
- Pick one of eight themes.

| A title | Its previews |
| --- | --- |
| ![A title page with its cover, buttons, details and preview pictures](screenshots/title.webp) | ![Twelve pictures from one video with their times](screenshots/previews.webp) |

## Installing

### Windows

1. Install [Node.js](https://nodejs.org) 24 and [FFmpeg](https://ffmpeg.org/download.html) (`ffmpeg` and `ffprobe`
   must be on your `PATH`).
2. Download this repository and double-click **`Open library.cmd`**. The first start takes a few minutes.
3. Your browser opens. Choose the folder with your videos and a folder for JavVault's own data.

Prefer an icon next to the clock to an open window? Use **`JavVault.exe`** instead.

### Docker

```sh
JAVVAULT_LIBRARY=/path/to/videos docker compose up -d --build
```

Then open http://127.0.0.1:8737 and choose `/library` as the folder with your videos.

**[guide/installing.md](guide/installing.md) has the full detail:** Linux without Docker, ports, playing videos from
Docker, and working on the code.

## Updating your library

Double-click **`Update library.cmd`** after you add, move or remove videos. It only looks at what changed.
[More about updating](guide/using.md#keep-the-library-up-to-date)

## Troubleshooting

- **It doesn't start:** check that Node.js 24 is installed. Versions after 24 don't include Corepack, which JavVault needs.
- **No previews or video details:** check that `ffmpeg` and `ffprobe` are on your `PATH`, then start JavVault again.
- **No details or covers:** **Settings › Details and pictures** says what is wrong.
- **A title has the wrong details:** choose **Fix ID…** on its page.
- **A phone or headset can't connect:** if Windows asks whether Node.js may use private networks, choose Allow.

## More

| Topic | Where |
| --- | --- |
| Using JavVault, page by page | [guide/using.md](guide/using.md) |
| Installing on Linux or with Docker | [guide/installing.md](guide/installing.md) |
| Keyboard shortcuts | [guide/using.md](guide/using.md#keyboard), or press `?` in the app |
| What is stored and sent | [guide/using.md](guide/using.md#your-data-and-privacy) |
