# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.4.1] - 2026-12-24

### Added
- **Hinglish** as a spoken language: Hindi and English mixed, written in English letters. Whisper itself has no Hinglish, so Bolo uses a model made for it (Oriserve's Whisper-Hindi2Hinglish-Apex, 0.8 GB). It downloads when you choose the language.

### Fixed
- A transcription no longer fails when the graphics card runs out of memory. Cards with less than 6 GB use a smaller form of the model, and if memory still runs out Bolo tries again with less, then on the processor. The live transcript recovers too.
- On Linux, if the chosen video encoder fails as a recording starts, Bolo starts again with another encoder and says so. Before, it looked as if it was recording, saved no picture, and Stop did nothing.
- Long messages no longer push their button out of view: "Disconnect" and "Connect now" under Other people, and "Try again" in the preview in a small window.
- Names from Discord no longer keep showing that the bot could not join after it has joined. A bot that was disconnected went on retrying in the background.
- Microphones and headphones of every sound format work. 24-bit ones, such as many USB headsets, were refused with "Unsupported audio format I24".

## [2.4.0] - 2026-12-24

### Changed
- **New structure.** Bolo now has two pages: **Record** and **Library**. Everything else is in Settings.
- **Record** works for every app. It shows a large live preview of what will be recorded, one Record button, sound meters, and the live transcript next to it. It replaces the pages Meetings · Discord and Meetings · Any app, and there are no sessions to start.
- On Linux, Bolo's own recorder is the default. OBS is an option under Settings → Recording.
- Names from Discord are an option for any recording ("Other people" on Record) instead of a page of their own. The bot joins when you record and leaves when you stop. A bot you already set up is kept, but choose the option once to use it.
- **Library** now includes importing files and links, what is being transcribed, and Ask AI across all recordings. Flashcards, quizzes and translation are in each transcript under Study.
- Settings save as you change them. The Modules page is gone.
- New select lists with search and keyboard control, consistent fields, spacing and icons, and IBM Plex Sans as the text font in Latin and Devanagari.
- "Install" appears only when a part of the transcription engine is missing, and "Use recommended" only when your recording settings differ from the recommended ones.

### Fixed
- A transcription engine that fails for another reason is no longer reported as not installed.

## [2.3.0] - 2026-12-24

### Added
- **Linux**: installers for Ubuntu and Debian (`.deb`), Fedora (`.rpm`) and Arch (`.pkg.tar.zst`), and an AppImage that runs without installing. Meetings · Any app records the computer's sound through PipeWire or PulseAudio, and NVIDIA GPUs are used like on Windows.
- **macOS** (14.2+, Apple silicon): Bolo can be built on a Mac; there is no download yet. Transcription runs on the CPU.
- **Updates in the app**: About shows when a new version is out, then downloads, checks its signature, installs it and restarts. Never during a recording or a transcription.
- **Bolo's own screen recorder** (Linux, beta): Meetings can record without OBS. It uses OBS's engine: MP4 that stays playable after a crash, NVIDIA / AMD / Intel or processor encoding, a screen or a single window, an optional webcam in the corner, a preview, pause, and separate sound tracks for you and the others. OBS stays the default; choose Bolo on the Meetings page.
- **Choose for me**: tests this computer and picks the encoder, size and frame rate for the recorder.
- Bolo is now licensed under the GPL, version 3 or later.
- On Linux and macOS, "Install engine requirements" installs into Bolo's own Python environment instead of the system Python.

### Fixed
- Meetings · Any app follows along when the microphone or speakers change during a recording.
- Buttons whose text is kept up to date (Start session, End session) no longer miss some clicks.
- If Bolo is killed during a recording, the next start puts the sound tracks and names back together and offers to transcribe it.
- Linux: the engine is available right after a restart instead of up to a minute later, and the computer's sound is found on new systems and with a custom config folder.
- PDF export shows headings in Hindi, Chinese and other scripts.
- New installs no longer get a version of PyAV that breaks transcription.
- Quitting from the tray during a recording saves it first, and quitting with "keep running in the tray" off no longer risks hanging while a call recording is saved.

## [2.2.0] - 2026-12-11

### Added
- **Meetings · Any app**: record any call (Zoom, Meet, Teams, a browser call…) the same way as the Discord module. **Start session** connects to OBS and starts a live transcript of your microphone ("You") and everything your computer plays ("Others"). While OBS records the screen, both sides are saved as separate tracks on the video's timeline. When OBS stops, they go next to the video as `<video>.tracks` and the video is transcribed: your lines always carry your name, and with Identify speakers on, the other side is split by voice once it has 30 seconds of speech. Setup has an audio-only mode without OBS, a microphone picker and names. Start or stop it from the page or the tray.

### Fixed
- Pages no longer float in the middle of very wide or full-screen windows; they line up with the top bar.

## [2.1.0] - 2026-12-11

### Fixed
- Discord meetings: the live transcript now works as soon as the bot is in your voice channel. OBS no longer has to be connected or recording; OBS is only needed to save the recording and per-person tracks.

### Changed
- **New name and look: Bolo** (formerly Transcriber). New "Screenplay" design on every screen:
  - a top bar instead of the sidebar;
  - transcripts set like script dialogue, with speaker cues in revision-page colours, timecodes in the margin, and the cue dropped while the same person keeps talking;
  - a graphite dark mode and a script-paper light mode;
  - a new logo and app icon.
- The Transcribe page is now two columns (inputs beside jobs). Edited transcript lines are marked with a revision asterisk.
- The installer is now `Bolo_<version>_x64-setup.exe` and installs to `%LOCALAPPDATA%\Bolo`. Settings and library stay in `%APPDATA%\Transcriber`.
- UI polish: instant press feedback, smooth hover and focus states, page and toast transitions, translucent help panel, Windows 11 optical type (Segoe UI Variable), visible keyboard focus.
- Progress bars animate with `transform` instead of `width` (no layout work while transcribing).
- Respects the system's reduced-motion, reduced-transparency and high-contrast settings.

## [2.0.0] - 2026-12-11

The desktop app: modular, any-AI, installable.

### Added
- Windows installer (per-user, no admin). Engine code is bundled; data lives in `%APPDATA%\Transcriber`.
- Modules you can switch on or off (Settings → Modules): Meetings · Discord, Watch folders, URL import, Ask library, Study.
- **Meetings · Discord**: Start/End session. OBS and the bot connect only during a session (optional autostart).
- **URL import**: transcribe YouTube and 1000+ sites via yt-dlp, with optional video and playlist download.
- **AI with any provider**: Anthropic (official SDK), OpenAI, Gemini, OpenRouter, any OpenAI-compatible server (Ollama, LM Studio, Groq). Key test, model lists, saved one-click actions, long transcripts handled by map-reduce.
- Library viewer **Ask AI** tab and **Notes** (saved answers as `name - title.md`).
- Full-text search over every transcript (SQLite FTS5), with jump-to-moment.
- **Ask library**: answers across all transcripts with clickable `[source @ time]` citations.
- **Study**: flashcards (Anki CSV), quizzes, translated subtitles; export to Markdown, Word and PDF.
- **Settings → Transcription**: every Whisper, VAD and speaker parameter (simple view plus Advanced), each with help and a reset button.
- **Settings → Models**: download with progress, delete, set default and live model, any Hugging Face CTranslate2 repo or local folder.
- "?" step-by-step help on every page; **About** page with live checks and "Install engine requirements".
- Watch folders: master on/off switch and per-folder pause.

### Changed
- The engine is split into the `engine/` package; `app.py` is now a thin launcher.
- Multitrack recordings are read from `<name>.tracks/` as well as `<name>.discord/`.

### Removed
- Built-in Gemini summary (replaced by any-provider AI and your own actions).
- The browser UI, `agent.py` and the Node Discord bot (replaced by the desktop app).

## [1.0.0] - 2026-12-10

### Added
- Browser-based Whisper transcriber with pyannote speaker identification, watch folders and Gemini summaries.
- Discord + OBS agent recording each speaker on their own track for exact names.

[Unreleased]: ../../compare/v2.4.1...HEAD
[2.4.1]: ../../releases/tag/v2.4.1
[2.4.0]: ../../releases/tag/v2.4.0
[2.3.0]: ../../releases/tag/v2.3.0
[2.2.0]: ../../releases/tag/v2.2.0
[2.1.0]: ../../releases/tag/v2.1.0
[2.0.0]: ../../releases/tag/v2.0.0
