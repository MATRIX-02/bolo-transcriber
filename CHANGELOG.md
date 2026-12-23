# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Linux**: AppImage, `.deb` and `.rpm`. Meetings · Any app records the computer's sound through PipeWire or PulseAudio, and NVIDIA GPUs are used like on Windows.
- **macOS** (14.2+, Apple silicon): `.dmg`, not notarized. Transcription runs on the CPU.
- On Linux and macOS, "Install engine requirements" installs into Bolo's own Python environment instead of the system Python.

### Fixed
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

[Unreleased]: ../../compare/v2.2.0...HEAD
[2.2.0]: ../../releases/tag/v2.2.0
[2.1.0]: ../../releases/tag/v2.1.0
[2.0.0]: ../../releases/tag/v2.0.0
