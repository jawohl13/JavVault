# Using JavVault

[Finding your way](#finding-your-way) · [Keyboard](#keyboard) · [Themes](#themes) · [English subtitles](#english-subtitles) ·
[Other devices](#watch-on-other-devices) · [Updating](#keep-the-library-up-to-date) · [Your data](#your-data-and-privacy)

## Finding your way

![A title page with its cover, buttons, details and preview pictures](../screenshots/title.webp)

| Page | What it is for |
| --- | --- |
| **Library** | All your titles, with search, filters and sorting |
| **Actresses** | Everyone in the library; a card shows her titles |
| **Issues** | Titles whose ID is missing, unknown or unclear, and duplicates |
| **Queue** | What is waiting for details, previews or subtitles, and what went wrong |
| **Settings** | Folders, video player, subtitles, other devices, theme and keyboard |

**VR / Standard / All**, at the top left, decides which titles the whole app shows. JavVault works out what is
VR from the folder's type, the genre, the name or the picture shape; you can change it on a title's page.

**Previews:** each video gets a sheet of pictures. Pick one to start playing from there.

![The preview sheet: twelve pictures from one video with their times](../screenshots/previews.webp)

**Fixing an ID:** in Issues, pick a suggested ID, type another one, or say that it isn't JAV. On any title,
**Fix ID…** does the same. Fixes are kept in JavVault's own data, so nothing on your drive is renamed, and each
one can be undone from the message that follows.

**Duplicates** are one ID in more than one folder, or two videos of exactly the same size. JavVault only
shows them; it never moves or deletes a video.

### Keyboard

Press `?` in the app for the full list.

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `/` | Search | `P` | Play part 1 |
| `F` | Show or hide filters | `S` | Open the preview sheet |
| `B` | Blur every picture | `E` | Fix the ID |
| `X` | Choose titles for subtitles | `R` | Get details again |

### Themes

JavVault has 8 themes. Choose one in Settings, under Appearance.

## English subtitles

![The queue: some videos are done, one is being translated and the rest are waiting](../screenshots/queue.webp)

JavVault can listen to a Japanese video, translate it and save the result beside it: `GAG-001.mp4` gets
`GAG-001.srt`. WhisperJAV writes down the Japanese on your PC. A model on your PC or an online service then
translates it. This is for Windows only and off at first.

1. Install [WhisperJAV](https://github.com/meizhong986/WhisperJAV), and [Ollama](https://ollama.com) if you want
   to translate on your PC.
2. Turn on **Make English subtitles** in Settings. It says what is still missing and can download the translator
   for Ollama (PLaMo). To use an online service instead, see [Choose a translator](#choose-a-translator).
3. Tick the folders where JavVault may save subtitles.
4. Press **Make subtitles…** in the library and click the covers, or use the button on a title's page.

Videos are done one at a time, and the queue carries on after a restart. How long one takes depends on your PC,
the translator and how much is said. JavVault measures that, so it shows a time after the first video. When you
change the translator, its model or the WhisperJAV command, it measures again.

### Choose a translator

Choose one in **Settings › English subtitles › Translator**. **Test it** translates three sample lines.

| Translator | Cost | Good to know |
| --- | --- | --- |
| PLaMo, or another model in Ollama | Free | Runs on your PC, so no text leaves it |
| DeepL | Free up to a monthly limit, with DeepL API Free | Fast. Settings shows how many characters you have used |
| DeepSeek, Gemini, Claude, GPT, OpenRouter, GLM, Groq, OpenCode | Depends on the service and the model | You can choose the model |

An online service needs an API key of your own:

1. Choose the service. **Get a key from …** opens the page where you can make one.
2. Paste the key and press **Save key**. JavVault checks it first, and doesn't save one that is refused.

- **DeepL:** sign up for **DeepL API Free**, not for the DeepL Translator plans. Its keys end in `:fx`. At the monthly
  limit the queue waits; it doesn't cost anything. A video has about 4,000 characters.
- **OpenRouter:** the model JavVault starts with costs a little. Names that end in `:free` are free, with a limit
  per day.
- **Adult text:** some services refuse it. Try one title before you add many.
- **When the credit or the connection is gone:** the video waits, and then goes on where it was. Lines that were
  already translated aren't paid for again.
- **After an update of JavVault:** if Settings says the page can't be shown, exit JavVault, open it again and reload
  the page.

<details>
<summary><b>Existing subtitles, your own command, and the command line</b></summary>

- **Existing subtitles:** a `.srt` that isn't English is replaced. If you choose a title that already has
  English subtitles, those are replaced too; when only some of its videos have them, just the others are made.
  The old file is kept in `subtitles` in the data folder.
- **Choosing many titles:** Shift+click takes a range, Ctrl+A takes all.
- **Your own setup:** Settings takes your own WhisperJAV command and any other Ollama model, with a button to
  test it. JavVault leaves out options it decides itself, like `--output-dir`.
- **Command line:** `corepack pnpm subtitles "E:\path\to\title"`

</details>

## Watch on other devices

Settings has one switch for phones and tablets and one for headsets, both off at first. They share one PIN,
and a new PIN signs everything out. The PC has to be on. If Windows asks whether Node.js may use private
networks, choose Allow.

- **Phones and tablets:** scan the code in Settings, or type the address and PIN. You can browse, search and
  watch, but not change anything. It starts with standard titles, because most VR videos are 8K and many phones
  can't play those. Of a VR video the phone shows one eye. What the phone can't play can be opened in the free VLC app.
- **Quest headset:** open the address from Settings in the browser of **HereSphere** (like
  `http://192.168.1.20:8738/heresphere`) or **DeoVR** (like `http://192.168.1.20:8738`). Sign in with any user name
  and the PIN. Only VR titles are listed. **Folders in the headset** lets you make your own lists of genres,
  shelves and actresses.
- **Titles with several parts in HereSphere:** turn on **Multipart encoding** in HereSphere's own settings (it is off at
  first). Then choosing "File 2 of 3" also loads the subtitles of that part.

> [!WARNING]
> The connection isn't encrypted. Use it only on Wi-Fi you trust, and never forward the port on your router.
> In Docker, JavVault may not see which device connects, so it can't be sure that only devices on your
> home network get in, and wrong PINs can lock out all devices together.

## Keep the library up to date

Double-click **`Update library.cmd`**, or run `corepack pnpm sync`. It finds new, moved, renamed and removed
videos, and gets the details, covers and previews that are missing. A moved or renamed folder keeps
everything. You can stop it with Ctrl+C and run it again to continue.

If a drive isn't fully available, nothing is lost: JavVault removes no entries after read errors, and refuses
when a folder is suddenly empty or more than 10% of the library would disappear.

<details>
<summary><b>Options</b></summary>

| Option | What it does |
| --- | --- |
| `--dry-run` | Only show what would change |
| `--keep-missing` | Keep entries whose files are gone |
| `--no-scrape` | Don't look up details and covers |
| `--no-frames` | Don't make previews |
| `--cpu` | Make previews without the graphics card |
| `--full` | Read every NAS folder again; normally only changed ones are, and everything once a week |
| `--force-prune` | Remove missing entries even when that is a large part of the library |

</details>

## Your data and privacy

- **Your videos** are never changed, moved or deleted. JavVault only adds or replaces English subtitles, in
  the folders you allow.
- **JavVault's own data** stays in the folder you chose. You can move it in Settings; everything is copied and
  checked before the old folder is deleted. Choosing the data folder of an earlier JavVault uses that data again.
- **Your folders** are saved in `jav-vr.config.json`, which stays out of git. Without that file, JavVault asks
  again. The port for other devices is set there too, with `headsetPort`.
- **Subtitles:** the video never leaves your PC. Only if you choose an online translator does the Japanese text go to
  that service, without the name of the video. API keys are saved unencrypted in `settings.json` in the data folder.
- **Details and covers** come from r18.dev, then JavCodex, JAVLibrary and JavDB. JavVault sends them the IDs it
  looks up.

Those sites only answer a real browser, so JavVault runs [FlareSolverr](installing.md#flaresolverr) for that.
