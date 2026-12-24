# Bolo

*Formerly Transcriber.* 
Record any call, lesson or video on your computer and get an accurate transcript that shows who said what. Free, open source, for Windows, Linux and macOS.
Everything is transcribed on your own computer with Whisper. It works with every app that makes sound: Zoom, Meet, Teams, Discord, a browser, a video player.

## Install

### Windows

1. Install **Python 3.12** from python.org (tick "Add python.exe to PATH").
2. Download `Bolo_x.y.z_x64-setup.exe` from the [latest release](../../releases/latest) and run it. No admin rights are needed; it installs to `%LOCALAPPDATA%\Bolo`.
3. Open Bolo and click **Install** in the bar at the top. That installs Whisper, speaker ID and the GPU libraries from `requirements.txt` (a few GB, one time only).
4. NVIDIA GPU: install a recent driver. Without one, everything runs on the CPU (slower).

### Linux

1. Download the package for your system from the [latest release](../../releases/latest) and install it. It adds Bolo to the app menu and brings what it needs along.
   - **Ubuntu, Debian, Mint:** `sudo apt install ./Bolo_x.y.z_amd64.deb`
   - **Fedora:** `sudo dnf install ./Bolo-x.y.z-1.x86_64.rpm`
   - **Arch, CachyOS, Manjaro:** `sudo pacman -U bolo-transcriber-x.y.z-1-x86_64.pkg.tar.zst`
   - **Any other** (from Ubuntu 22.04's age on), or without installing: make `Bolo_x.y.z_amd64.AppImage` executable and run it. Install **ffmpeg** yourself.
2. The engine needs **Python 3.10-3.12**. If your system's `python3` is newer, install one of these next to it (on Arch: `python312` from the AUR).
3. Open Bolo and click **Install** in the bar at the top. The packages go into Bolo's own environment (`~/.local/share/Transcriber/venv`), not the system Python.
4. NVIDIA GPU: the proprietary driver is enough; the CUDA libraries come with step 3.

Recording the computer's sound needs PipeWire (with `pipewire-pulse`) or PulseAudio, which nearly every desktop has. On GNOME the tray icon needs the AppIndicator extension; without it, open Bolo again to bring a hidden window back.

**Updates:** the Windows installer, all Linux packages and the AppImage update from **Settings → About** in the app. Versions up to 2.2.0 have no updater: install the next one by hand once.

### macOS (14.2 or later, Apple silicon)

1. Install **Python 3.12** from python.org or `brew install python@3.12`, and `brew install ffmpeg`.
2. There is no download for the Mac yet: build the `.dmg` on a Mac ([For developers](#for-developers)), open it and drag Bolo to Applications. Bolo is not notarized by Apple: the first time, macOS blocks it; allow it in **System Settings → Privacy & Security → Open Anyway**.
3. Open Bolo and click **Install** in the bar at the top.

Transcription runs on the CPU on a Mac. macOS asks for microphone and system audio access the first time you record.

## What's in it

**Record** is the first page. It shows the screen or window that will be recorded, a meter for your microphone and one for the computer's sound, and one Record button. While you record, a draft transcript appears next to it. When you stop, the accurate one is written and saved in the Library.

- **On Linux, Bolo records the screen itself.** The recorder is built on OBS's own engine: MP4 that survives a crash, NVIDIA / AMD / Intel or processor encoding, a whole screen or one window, a webcam in the corner, and pause. A test picks the settings that suit your computer.
- **On Windows and macOS** it records the sound for now, or the screen through OBS.
- **Who said what:** you are always a track of your own. The other people are told apart by voice, or kept as one speaker. For Discord calls a bot of your own can add everyone's real name.
- OBS can record the screen instead of Bolo: **Settings → Recording → Use OBS for the screen instead**.

**Library** has every transcript, and a search over the words said in all of them.

- **Import** transcribes files you already have, or a link (YouTube and 1000+ sites).
- **Ask AI** answers questions across all recordings, with links to the exact moments.
- Open a transcript to correct lines, name speakers, jump in the video, ask the AI, save notes, make flashcards (Anki), quizzes or translated subtitles, and export to Markdown, Word or PDF.

**Settings** saves as you change it. It covers recording, transcription (with every Whisper, voice-detection and speaker parameter under Advanced), models, AI providers (Anthropic, OpenAI, Gemini, OpenRouter, or any OpenAI-compatible server such as Ollama), Discord names, and folders whose new files are transcribed by themselves. The step-by-step guides are under **About**.

## Files

```
D:\Recordings\2026-12-11 19-00-02.mkv               <- your recording (never changed)
D:\Recordings\2026-12-11 19-00-02.tracks\           <- one WAV per side, or per person with Discord names
D:\Recordings\2026-12-11 19-00-02.txt / .srt        <- "Rahul: ...", "Mayank: ..."
D:\Recordings\2026-12-11 19-00-02.transcript.json   <- used by the viewer, search and AI
D:\Recordings\2026-12-11 19-00-02 - Study notes.md  <- AI answers you saved
```

Your data lives in `%APPDATA%\Transcriber` (Linux: `~/.local/share/Transcriber`, macOS: `~/Library/Application Support/Transcriber`):
- Settings: `config.json`.
- Secrets: `discord_bot_token.txt`, `obs_password.txt`, `hf_token.txt` and `ai_keys.json`. None of them are ever committed.
- Search index: `library.db`. It rebuilds itself if you delete it.
- Logs: `logs\`.

Uninstalling leaves this folder in place.

## For developers

- Engine: the `engine/` package (one module per feature, routes registered in `engine/server.py`). `app.py` only
  launches it. Port 8765. Requests from other web origins are refused.
- Desktop: `desktop/src-tauri` (Rust/Tauri: window, tray, recording, OBS, Discord voice) and `desktop/ui` (one JS file per page;
  guides are in `help.js`, the select lists and dialogs in `controls.js`).
- Dev run: `cd desktop\src-tauri && cargo build`, then `target\debug\transcriber.exe`. In development the checkout folder is both the code and the data folder. CMake from the VS Build Tools must be on PATH (for libopus).
- What differs per system is in `desktop/src-tauri/src/platform.rs`, `engine/osutil.py` and `desktop/src-tauri/tauri.<system>.conf.json`.
- Installers: `cd desktop && npm ci && npx tauri build` builds the ones for the system you are on, in `desktop/src-tauri/target/release/bundle/`: NSIS on Windows; AppImage, deb and rpm on Linux (`desktop/scripts/arch-package.sh <the .deb>` then makes the Arch package); app and dmg on macOS (only buildable on a Mac).
- Bolo's screen recorder (Linux): `recorder/bolo-recorder.c`, a small program on libobs that Bolo runs and talks to in JSON lines. `recorder/build.sh` builds it in Docker (about 5 minutes the first time); development builds use `recorder/dist` directly. To put it in the packages, add `--config src-tauri/tauri.recorder.conf.json` to the build command. Without it, the packages record sound, or the screen through OBS.
- Linux build libraries: see `.github/actions/desktop-setup/action.yml`. Build release AppImages on the oldest distribution you want to support, as CI does (Ubuntu 22.04): they don't run on systems older than the one they were built on.

## Releasing

Versions follow [SemVer](https://semver.org/). Notes go in [CHANGELOG.md](CHANGELOG.md).

1. Move the `[Unreleased]` notes into a new `## [x.y.z] - date` section.
2. Set the same version in `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/Cargo.toml`, `desktop/package.json` and `engine/about.py`.
3. Commit (`chore(release): vx.y.z`), then tag and push: `git tag -a vx.y.z -m "vx.y.z" && git push --follow-tags`.
4. The **Release** workflow builds the Windows and Linux packages on GitHub, signs them for the in-app updater and publishes the release with the changelog notes. The macOS build is off; build it by hand on a Mac. **CI** runs on every push and pull request, on Windows only.

Updates are signed. The workflow needs the private key as the repository secret `TAURI_SIGNING_PRIVATE_KEY`; its public half is in `tauri.conf.json`. Without that secret the workflow stops right away, and you build, sign and upload the packages by hand, then run `node desktop/scripts/latest-json.mjs vx.y.z`. Keep a backup of the key and never commit it: if it is lost, installed copies can no longer update themselves.

## License

[GPL-3.0-or-later](LICENSE). Bolo's screen recorder contains [OBS Studio](https://obsproject.com)'s libobs (GPL-2.0-or-later), FFmpeg and x264. The Hinglish model is downloaded, not included: [Whisper-Hindi2Hinglish-Apex](https://huggingface.co/Oriserve/Whisper-Hindi2Hinglish-Apex) by Oriserve (Apache-2.0). The fonts Courier Prime and IBM Plex are under the [SIL Open Font License 1.1](desktop/ui/fonts/OFL.txt).
