---
world: screenplay
mode: operate
source: desktop/ui/style.css (the "SCREENPLAY" layer and the token block at the top)
---

# Bolo design system: Screenplay

A transcript is dialogue, so Bolo sets it like a script. The speaker's name is a capitalised cue above what they said, and the timecode sits in the margin. Everything else stays a calm, standard desktop tool.

## Palette

Light mode is "script paper" and dark mode is "graphite". The app follows the Windows setting.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | #f1f1ef | #17181b | page ground |
| `--nav` | #e9e9e6 | #131417 | top bar |
| `--card` | #ffffff | #1f2024 | panels |
| `--soft` | #f5f5f3 | #26272c | inputs, quiet fills |
| `--line` | #dcdcd7 | #33353b | 1px rules and borders |
| `--fg` | #1d1c1a | #e9e4d8 | text, primary button fill |
| `--mute` | #69655d | #9a958b | secondary text |
| `--acc` | #6e5400 | #e8d36a | selection, active tab, links, focus |

**Speakers** use screenplay revision-page colours, assigned by name hash (`--s0`…`--s7`):
- **Dark:** blue #7fa7d9, pink #e59ab8, yellow #e8d36a, green #8cc79a, goldenrod #d9a848, salmon #ee9a80, cherry #e07a8f, tan #c8ad8a.
- **Light:** darker inks of the same colours, for contrast.

**States** use `--ok`, `--warn` and `--err` and their `-soft` fills, and only where they carry meaning.

**Primary action:** the ivory (dark mode) or ink (light mode) button. It is the only filled button on a screen.

## Type

| Font | Used for |
|---|---|
| **Courier Prime** (self-hosted in `desktop/ui/fonts/`) | Page titles, speaker cues, timecodes and section labels only |
| **Segoe UI Variable Text** | Every control, label and body line |
| Nirmala UI (the Windows fallback) | Devanagari text |

- **Sizes:** titles 26px; transcript lines 15.5px at 1.6 line height, capped at 72 characters per line; UI text 13.5–14px.
- **Numbers:** changing values use tabular numerals.

## Signature: script dialogue

- **Line layout:** `.seg` (viewer) and `.lline` (live) are a 2-column grid. The timecode sits in a right-aligned 82px margin, with the cue above the line.
- **Cue:** the speaker name in Courier Prime capitals, with a 9px square in the speaker's revision colour.
- **Continuing speech:** if the same person keeps talking (`.cont`), the cue is dropped, as in a script. Hovering over the line reveals it again.
- **Edited lines:** they get a revision asterisk `*` after the timecode.

## Shell and components

- **Top bar** (56px) with the logo, page tabs (the active tab is underlined in `--acc`), and on the right the AI, Settings and About tabs and the engine status.
- **Transcribe page:** the input column (sticky, at most 460px wide) sits beside the jobs column. Below 1000px wide, they stack.
- **Shapes:** cards have a 10px radius and 1px border, with no shadow in dark mode. Pills and chips use the standard controls.
- **Motion:**
  - Presses scale to 0.96.
  - Colour fades take 150ms.
  - Pages fade in over 220ms, and the help panel slides in over 320ms with `--settle` easing.
  - Reduced-motion, reduced-transparency and high-contrast settings are respected.

## Logo

A script-page glyph: a graphite tile (#17181b, edge #3a3c43) with a short pink cue line above an ivory dialogue line, then a short blue cue above a shorter ivory line. The same SVG is inline in `index.html` (top bar and About). The app icons in `desktop/src-tauri/icons/` were generated from `desktop/icon-src.png`, which was drawn from that SVG geometry with PIL and then run through `npx tauri icon`.
