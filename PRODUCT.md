# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A Tauri 2 desktop app for Windows, Linux and macOS: the UI is plain HTML/CSS/JS in a web view, `desktop/ui/`.)

## Users

- **The owner and people they share it with.** That includes friends and teammates who are less technical, so every screen must be usable without reading docs.
- **Jobs, all confirmed as primary:**
  - Meetings and calls in any app, where *exactly who said what* matters.
  - Transcribing videos and content: YouTube, reels, podcasts, downloaded media.
  - Classes and studying: recorded lectures, often in Hindi or Hinglish, then read, searched, and turned into flashcards and quizzes.

## Product Purpose

Record anything that happens on the computer, or take a recording that already exists, and turn it into an accurate, searchable, speaker-labelled transcript on your own computer, then do useful work with it (ask, study, export). Success: you drop in a file or start a meeting, and come back to a transcript you can trust and act on without fixing it.

## Positioning

- **Local and private:** Whisper runs on the user's own computer. Nothing leaves the machine except AI requests the user explicitly makes with their own key.
- **Works with every app:** one Record button takes the screen, the microphone and the computer's sound, whatever the call runs in. Nothing else has to be installed or open.
- **Exact speaker names, as an add-on for Discord:** a bot of the user's own records each person on their own track. This is an option of recording, never the main path.
- **Any AI provider:** the user brings any key (Anthropic, OpenAI, Gemini, OpenRouter, local Ollama). There is no built-in summary; the user writes their own actions.

## Operating Context

- **A desktop or laptop**, often with an NVIDIA GPU, running next to the call or video that is recorded.
- **Recordings stay where they are:** files live in the user's own folders. Outputs (`.txt`, `.srt`, `.transcript.json`, notes `.md`) are written next to the original.
- **Typical sessions:**
  - Check the preview, record a call with live lines, stop, open the transcript.
  - Import files or a link.
  - Open a transcript and read, edit or rename speakers.
  - Search the library.
  - Make study material.

## Capabilities and Constraints

- **Record (home):** live preview, one Record button, sources, live transcript.
- **Library:** transcripts, search, Ask AI across all of them, Import (files, links), work in progress. The viewer has Transcript, Ask AI, Study and Notes.
- **Settings:** General, Recording, Transcription, Models, AI, Discord names, Watch folders, About. Everything saves as it is changed.
- **Options, not features of their own:** OBS as the screen recorder, Discord names, watch folders.
- **Constraints:**
  - Step-by-step guides open from links where they are needed, and from About.
  - Microphone and screen are only used on the Record page or while recording. Discord and OBS connect only when chosen.
  - A button is shown only when it would do something (Install, Use recommended).
  - Bolo's own screen recorder is Linux only so far. Elsewhere it is sound, or the screen through OBS.
  - The UI is vanilla JS: one file per page, classic scripts sharing a global scope. There is no framework or bundler.
  - It is offline-capable: no web fonts or CDN assets at runtime.
- **Name:** Bolo.

## Brand Commitments

The name Bolo, its script-page logo and the "screenplay" look (see DESIGN.md).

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
