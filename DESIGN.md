---
world: screenplay
mode: operate
source: desktop/ui/style.css (the token block at the top)
---

# Bolo design system: Screenplay

A transcript is dialogue, so Bolo sets it like a script. The speaker's name is a capitalised cue above what they said, and the timecode sits in the margin. Everything else stays a calm, standard desktop tool.

## Colors

Light mode is "script paper" and dark mode is "graphite". The app follows the system setting.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | #f1f1ee | #17181b | page ground |
| `--panel` | #ffffff | #1f2024 | top bar, panels, buttons |
| `--field` | #ffffff | #191a1e | inputs, selects, tick boxes |
| `--tint` | 8% of `--fg` | 8% of `--fg` | selected section, pressed segment |
| `--line` | #dededa | #303238 | rules and panel borders |
| `--edge` | #c2c1ba | #484a53 | borders of controls |
| `--fg` | #1d1c1a | #e9e4d8 | text, primary button fill |
| `--mute` | #66625a | #a19c91 | secondary text |
| `--acc` | #6e5400 | #e8d36a | active tab, links, focus |
| `--rec` | #c22f45 | #e2566b | the Record button and the recording state only |

**Speakers** use screenplay revision-page colours, assigned by name hash (`--s0`…`--s7`):
- **Dark:** blue #7fa7d9, pink #e59ab8, yellow #e8d36a, green #8cc79a, goldenrod #d9a848, salmon #ee9a80, cherry #e07a8f, tan #c8ad8a.
- **Light:** darker inks of the same colours, for contrast.

**States** use `--ok`, `--warn` and `--err` and their `-soft` fills, and only where they carry meaning.

**Primary action:** the ivory (dark mode) or ink (light mode) button. One per task: on Record it is the red Record button, which turns into the ink Stop button in the same place and size.

## Typography

| Font | Used for |
|---|---|
| **Courier Prime** | Page titles, the timer, speaker cues and timecodes only |
| **IBM Plex Sans** ("Bolo Sans") | Every control, label and body line |
| **IBM Plex Sans Devanagari** | The same family name, for Devanagari text |

All are self-hosted in `desktop/ui/fonts/` (SIL OFL).

- **Sizes:** titles 26px; transcript lines 15.5px at 1.6 line height, capped at 72 characters per line; UI text 14px, hints 13px, section headings 15px semibold.
- **Numbers:** changing values use tabular numerals.

## Signature: script dialogue

- **Line layout:** `.seg` (viewer) and `.lline` (live) are a 2-column grid. The timecode sits in a right-aligned 72px margin (48px in the live panel), with the cue above the line.
- **Cue:** the speaker name in Courier Prime capitals, with a 9px square in the speaker's revision colour.
- **Continuing speech:** if the same person keeps talking (`.cont`), the cue is dropped, as in a script. Hovering over the line reveals it again.
- **Edited lines:** they get a revision asterisk `*` after the timecode.

## Layout: two edges

Everything hangs on the same left and right edge, `--gutter` (at least 28px, content at most 1360px wide), in the top bar and on every page. The bar and the page both reserve room for the scrollbar, so the edges match. Spacing is 4, 8, 12, 16, 20, 24, 28.

- **Top bar** (56px): logo, Record, Library; on the right the recording pill (only while recording and on another page), the engine's state (only when it is not ready), Import, Settings.
- **Record:** the stage (16:9, as high as the window allows), then the transport (Record, Pause, timer, facts), then a 3×2 grid of sources. Every source has the same three rows: label, control, foot. The live transcript is a 368px panel on the right, below the stage when the window is under 1020px wide.
- **Library:** day headings with one panel of rows each. The viewer is a 380px column (video, speakers, files) and a tabbed panel.
- **Settings:** a 196px section list and panels of `.opt` rows: what it is on the left, its control in a 300px column on the right.

## Components

- **Controls** are 36px high with an 8px radius: buttons, inputs, selects. Panels have 12px, lists that pop up 10px. Small buttons are 28px, the transport 44px.
- **Select** (`controls.js`): the native `<select>` stays in the page as the value; a button and our own list replace its look. Options may have a second line (`data-hint`); lists over 12 options get a search field. Arrows, Home, End, typing, Enter and Escape work.
- **Questions** use the one `<dialog>` (`confirmBox`, `textBox`), never the system's `confirm()`.
- **Icons:** one inline SVG sprite, 24px grid, 1.75 stroke.
- **Conditional buttons:** a button appears only when it would change something. A state that is fine is said in words.
- **Motion:** presses scale to 0.97, colour changes take 150ms, lists grow from their button in 140ms, the help panel slides in over 300ms. Only the recording dot repeats. Reduced motion and high contrast are respected.

## Logo

A script-page glyph: a graphite tile (#17181b, edge #3a3c43) with a short pink cue line above an ivory dialogue line, then a short blue cue above a shorter ivory line. The same SVG is inline in `index.html` (top bar). The app icons in `desktop/src-tauri/icons/` were generated from `desktop/icon-src.png`, which was drawn from that SVG geometry with PIL and then run through `npx tauri icon`.
