# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A Tauri 2 desktop app for Windows: the UI is plain HTML/CSS/JS in a WebView2 window, `desktop/ui/`.)

## Users

- **The owner and people they share it with.** That includes friends and teammates who are less technical, so every screen must be usable without reading docs.
- **Jobs, all confirmed as primary:**
  - Meetings and calls (Discord + OBS sessions), where *exactly who said what* matters.
  - Transcribing videos and content: YouTube, reels, podcasts, downloaded media.
  - Classes and studying: recorded lectures, often in Hindi or Hinglish, then read, searched, and turned into flashcards and quizzes.

## Product Purpose

Turn any recording into an accurate, searchable, speaker-labelled transcript on your own computer, then do useful work with it (ask, study, export). Success: you drop in a file or start a meeting, and come back to a transcript you can trust and act on without fixing it.

## Positioning

- **Local and private:** Whisper runs on the user's own GPU. Nothing leaves the machine except AI requests the user explicitly makes with their own key.
- **Exact speaker names in Discord meetings:** each person is recorded on their own track, so names stay correct even when people talk over each other. Guessed speaker labels can't do this.
- **Any AI provider:** the user brings any key (Anthropic, OpenAI, Gemini, OpenRouter, local Ollama). There is no built-in summary; the user writes their own actions.

## Operating Context

- **Windows desktop with an NVIDIA GPU**, running alongside OBS and Discord.
- **Recordings stay where they are:** files live in the user's own folders. Outputs (`.txt`, `.srt`, `.transcript.json`, notes `.md`) are written next to the original.
- **Typical sessions:**
  - Drop files, wait for the jobs.
  - Open a transcript and read, edit or rename speakers.
  - Run a meeting session with live lines.
  - Search the library.
  - Make study material.

## Capabilities and Constraints

- **Core:** Transcribe (files, links) and Library (search, viewer with Ask AI, Notes and exports).
- **Optional modules, switchable on or off:** Meetings · Discord, Watch folders, Ask library, Study, Meetings · Any app (not built yet).
- **App pages:** AI providers, Settings (General / Modules / Transcription / Models), and About (live checks).
- **Constraints:**
  - Every page has "?" step-by-step help.
  - Discord/OBS connect only during a session.
  - The UI is vanilla JS: one file per page, classic scripts sharing a global scope. There is no framework or bundler.
  - It is offline-capable: no web fonts or CDN assets at runtime.
- **Name:** open. The user approved proposing a new name with the new logo.

## Brand Commitments

None binding. The current name "Transcriber" and the blue waveform logo may be replaced.

## Evidence on Hand

The real UI and features in `desktop/ui/`. There are no testimonials, metrics or press; do not invent any.

## Product Principles

1. **Trustworthy text first:** the transcript and who said it are the product; everything else serves reading and correcting it.
2. **Nothing happens behind your back:** no connections, uploads or background work unless the user turned it on.
3. **Simple by default, everything configurable one level deeper.**
4. **Explain in plain steps:** a non-technical friend should succeed on the first try.

## Accessibility & Inclusion

- Keyboard focus must be visible.
- The app respects reduced-motion, reduced-transparency and contrast settings.
- Transcripts mix Latin and Devanagari scripts, so fonts must render both.
