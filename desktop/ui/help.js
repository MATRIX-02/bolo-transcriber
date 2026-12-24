"use strict";
// Help topics for every "?" button: a title, numbered steps, and tips. Shown in the side panel.
const HELP = {
  transcribe: { title: "Transcribe files", steps: [
    "Drop videos or audio anywhere on this window, or click <b>Browse files…</b>. You can add many at once.",
    "<b>Model</b>: large-v3 is the most accurate (best for Hindi/Hinglish). turbo is almost as good and ~4x faster. Models you haven't downloaded yet download on first use.",
    "<b>Language</b>: leave on Auto-detect unless the recording mixes languages - then pick the main one.",
    "<b>Identify speakers</b> labels lines as Speaker 1, Speaker 2… You can rename them later in the Library. It needs a Hugging Face token (Settings → General).",
    "<b>Fast mode</b> processes several chunks at once on a GPU. It's turned off automatically when identifying speakers.",
    "Click <b>Transcribe</b>. Progress and the text appear under Jobs. Files are saved next to the original: <code>name.txt</code>, <code>name.srt</code>.",
    "When it's done, click <b>Open in viewer</b> to read, fix, rename speakers or ask AI about it."],
    tips: ["Close other GPU-heavy apps (games, video export) for the fastest results.", "You can keep adding files while one is running - they queue up."] },
  urlimport: { title: "Transcribe from a link", steps: [
    "Copy a link from YouTube, Vimeo, X, Instagram, a podcast page, or most video sites.",
    "Paste it in the link box. Tick <b>Keep video</b> to save the video too (otherwise only the audio is downloaded - smaller and faster).",
    "Tick <b>Whole playlist</b> if the link is a playlist and you want every item.",
    "Click <b>Transcribe</b>. The download shows as a job, then transcription starts automatically.",
    "Downloads are saved in the Transcriber folder in your Videos (change it in Settings → Modules → URL import)."],
    tips: ["Only download content you have the right to use.", "If a site stops working, update the downloader: <code>pip install -U yt-dlp</code>."] },
  library: { title: "Library", steps: [
    "Every transcript you've made is listed here, newest first.",
    "Type in the search box to filter by title or speaker. Words that were <b>said</b> in any recording show as results above the list - click one to jump straight to that moment.",
    "Click a transcript to open the viewer."] },
  viewer: { title: "The transcript viewer", steps: [
    "Click a timestamp to play the video from that line. <b>Follow video</b> keeps the current line in view.",
    "Click any line's text to fix a mistake. Edited lines get an orange mark.",
    "Under <b>Speakers</b>, type real names (e.g. Speaker 1 → Rahul) - every line updates.",
    "Click a speaker name on a line to move that line to the next speaker if it's wrong.",
    "Press <b>Save</b> (Ctrl+S). The .txt and .srt files are rewritten with your changes.",
    "<b>Ask AI</b> tab: ask anything about this recording or run a saved action. <b>Save</b> on an answer stores it as <code>name - title.md</code> (shown in the Notes tab).",
    "<b>Export</b> buttons make a Markdown, Word or PDF document of the transcript and its notes."] },
  ai: { title: "AI with any provider", steps: [
    "Open the <b>AI</b> page.",
    "Pick a provider and paste its key (see \"Getting a key\" below). Keys are saved only on this computer, in <code>ai_keys.json</code>.",
    "Click <b>Test</b>. It checks the key and loads every model your key can use.",
    "Choose a model, then set it as the <b>Default</b> at the top.",
    "In the Library viewer's <b>Ask AI</b> tab, type any request about the transcript, or click a saved action.",
    "Long recordings are handled automatically: if a transcript is longer than the model can read at once, it's read in parts and combined."],
    tips: ["Anthropic: get a key at console.anthropic.com → Settings → API keys.", "OpenAI: platform.openai.com → API keys.", "Gemini: aistudio.google.com → Get API key (has a free tier).",
      "OpenRouter: one key for hundreds of models (openrouter.ai/keys).", "Free & offline: install Ollama, run <code>ollama pull llama3.1</code>, then use the OpenAI-compatible provider with URL <code>http://localhost:11434/v1</code> (no key)."] },
  "ai-tokens": { title: "Max answer length", steps: [
    "This caps how long one AI answer can be, in tokens (about ¾ of a word each).",
    "16000 is plenty for long notes. Lower it to save cost; raise it if answers end with \"cut off\".",
    "It doesn't limit how much transcript the AI can read - that depends on the model."] },
  "ai-actions": { title: "Saved actions", steps: [
    "Click <b>+ Add action</b>, give it a short name (the button label) and write the instruction.",
    "Write it like you'd ask a person: \"Make study notes with a section per topic and a homework list at the end.\"",
    "Use variables: <code>{speakers}</code> (names in the recording), <code>{my_name}</code> (Settings → General), <code>{title}</code>, <code>{language}</code>.",
    "Click <b>Save</b>. The action appears as a button in the viewer's Ask AI tab.",
    "Nothing is built in - make exactly the actions you want (summary, minutes, homework list, translation…)."] },
  capture: { title: "Recording the screen without OBS", steps: [
    "Under <b>Record the screen with</b>, choose <b>Bolo itself</b>. Bolo then uses OBS's recording engine directly; OBS doesn't need to be installed or open.",
    "Click <b>Choose for me</b>. Bolo tests this computer for a few seconds and picks the encoder, size and frame rate it can keep up with. You can change anything afterwards.",
    "Start a session. The first time, your desktop asks which screen or window to share. Bolo remembers the choice where the desktop allows it; <b>Choose…</b> asks again.",
    "Check the preview, then press <b>Record</b>. <b>Pause</b> leaves a part out. <b>Stop</b> saves the video and starts the transcript.",
    "The webcam can be added, moved or removed while you record."],
    tips: ["MP4 files are written in complete pieces: after a crash or power cut the video still plays, except for the last few seconds.", "Each video has three sound tracks: everything, only you, only the others.",
      "This recorder is new (beta). For a recording you can't repeat, use OBS until you have tried it a few times."] },
  discord: { title: "Meetings · Discord", steps: [
    "One-time: create a bot and paste its token, your Discord user ID and the OBS WebSocket password in <b>Setup</b> below (each has its own ?).",
    "Click <b>Start session</b>. The app connects to OBS and logs the bot in. Nothing connects before you do this.",
    "Join a voice channel in Discord. The bot follows you in (muted) and records <b>each person on their own track</b>.",
    "Start recording in OBS. Your video is exactly what OBS records - the bot only adds separate per-person audio files next to it.",
    "Watch the live transcript here while you talk.",
    "Stop recording in OBS. The recording is transcribed automatically with exact names - even when people talk over each other.",
    "Click <b>End session</b> when you're done. The bot leaves and OBS is disconnected."],
    tips: ["<b>Leave voice</b> (on the Discord card) keeps the session but stops the bot following you - handy for private calls.", "If the bot doesn't join, check it has View Channel + Connect permission on that channel."] },
  "discord-bot": { title: "Getting a bot token", steps: [
    "Open <b>discord.com/developers/applications</b> and click <b>New Application</b> (or use an existing bot - it can do this alongside its other jobs).",
    "Go to <b>Bot</b> → <b>Reset Token</b> → copy it and paste it here. Treat it like a password.",
    "On the same page, no privileged intents are needed.",
    "Go to <b>OAuth2 → URL Generator</b>: tick <b>bot</b>, then permissions <b>View Channels</b> and <b>Connect</b>.",
    "Open the generated link and add the bot to your server."] },
  "discord-id": { title: "Your Discord user ID", steps: [
    "In Discord: <b>User Settings → Advanced → Developer Mode</b> on.",
    "Right-click your own name → <b>Copy User ID</b>.",
    "Paste it here. Add more IDs separated by commas if the bot should follow other accounts too (e.g. your PTB account)."] },
  obs: { title: "Connecting OBS", steps: [
    "In OBS: <b>Tools → WebSocket Server Settings</b>.",
    "Tick <b>Enable WebSocket server</b>. Port is usually 4455.",
    "Click <b>Show Connect Info</b> and copy the <b>Server Password</b>.",
    "Paste it here and click <b>Save setup</b>."] },
  recorder: { title: "Meetings · Any app", steps: [
    "Put on headphones and join your call in any app (Zoom, Meet, Teams, a browser…).",
    "Click <b>Start session</b>. Bolo connects to OBS and starts listening to your microphone (<b>You</b>) and everything your computer plays (<b>Others</b>). The live transcript starts right away.",
    "Start recording in OBS. OBS records the screen as usual; Bolo saves both sides as separate tracks on the same timeline.",
    "Stop recording in OBS. The tracks are put next to the video as <code>&lt;video&gt;.tracks</code> and the video is transcribed automatically, with your lines under your name.",
    "Click <b>End session</b> when you are done. With <b>Identify speakers</b> on (Transcribe page), the other side is split into Speaker 1, Speaker 2… once it has 30 seconds of speech; rename them in the Library."],
    tips: ["No OBS? Untick <b>Record the screen with OBS</b> in Setup: Start/Stop then records audio only and saves <code>Meeting …wav</code> in your folder.",
      "OBS needs its WebSocket server on (OBS → Tools → WebSocket Server Settings). The connection settings are the same as the Discord module's.",
      "Without headphones your mic hears the others too, so some of their words can be labelled as yours.",
      "The other side is your current default speakers or headphones (your system's sound settings). Notification sounds and music are recorded too."] },
  watch: { title: "Watch folders", steps: [
    "Pick model, language and speaker settings for the folder, then click <b>Choose folder…</b>.",
    "Tick <b>Also transcribe files already in it</b> to process everything there now; otherwise only new files are.",
    "The big switch turns watching on or off for all folders. <b>Pause</b> stops a single folder.",
    "A new file is transcribed once it has stopped growing for ~20 seconds (so half-copied files are skipped).",
    "<b>Transcribe missing now</b> queues every file in the folder that has no transcript yet."],
    tips: ["Point it at your OBS or phone-sync folder to get transcripts without doing anything."] },
  ask: { title: "Ask your library", steps: [
    "Type a question about anything you've recorded. Use words that were actually said (names, topics).",
    "The app searches every transcript, picks the matching moments, and the AI answers only from them.",
    "Numbers like <b>[2 @ 0:14:05]</b> are sources - click them to open that recording at that moment.",
    "If nothing matches, try other words. It can't answer about recordings that aren't transcribed yet."],
    tips: ["Needs an AI provider (AI page)."] },
  study: { title: "Study tools", steps: [
    "Pick a transcript and (optionally) the language to write in.",
    "<b>Flashcards</b>: flip through them here, then save as CSV and import into Anki (File → Import).",
    "<b>Quiz</b>: answer each question; you'll see the right answer and why.",
    "<b>Translate</b>: creates <code>name.Hindi.srt</code> etc. - load it as subtitles in any player.",
    "<b>Export</b>: a document with the transcript and every AI note you saved for it."],
    tips: ["Flashcards, quiz and translate need an AI provider (AI page). Export doesn't."] },
  speakers: { title: "Identify speakers (Hugging Face token)", steps: [
    "Create a free account at <b>huggingface.co</b>.",
    "Open <b>huggingface.co/pyannote/speaker-diarization-community-1</b> and accept the terms.",
    "Go to <b>Settings → Access Tokens</b>, create a token (Read is enough), copy it.",
    "Paste it in Settings → General → Hugging Face token and Save."] },
  transcription: { title: "Transcription settings", steps: [
    "<b>Model</b> and <b>Language</b> are the defaults on the Transcribe page.",
    "<b>Device</b>: Auto uses your NVIDIA GPU if there is one, otherwise the CPU.",
    "Turn on <b>Advanced</b> for every setting Whisper has - beam size, voice detection, a vocabulary prompt, speaker counts and more. Each row explains itself and has ↺ to reset."],
    tips: ["Biggest accuracy win: put names and jargon in <b>Vocabulary prompt</b>.", "Wrong speaker count? Set Min/Max speakers when you know how many people talked."] },
  models: { title: "Models", steps: [
    "Click <b>Download</b> on any model. Progress shows on the row; you can keep working.",
    "<b>Use</b> makes it the default for new transcriptions. <b>Live</b> makes it the model for live meeting lines (pick a small, fast one).",
    "<b>Delete</b> frees disk space; it downloads again if you use it later.",
    "To use a model not listed, paste its Hugging Face name (owner/model) under <b>Add any model</b>, or point to a folder with a converted model."],
    tips: ["Only CTranslate2 (faster-whisper) models work. Search Hugging Face for \"faster-whisper\" or \"ct2\".", "large-v3 needs ~3 GB of disk and ~5 GB of GPU memory."] },
  engine: { title: "The engine", steps: [
    "Transcription runs in a Python engine the app starts in the background.",
    "If something is stuck, click <b>Restart engine</b>. Jobs in progress are lost; finished files are safe.",
    "<b>Open logs folder</b> shows engine.log and app.log - send those when reporting a problem."] },
  modules: { title: "Modules", steps: [
    "The core (Transcribe, Library, AI, Settings, About) is always on.",
    "Each module adds a page to the sidebar. Off modules are hidden and use no resources.",
    "Discord meetings never connect by themselves - you start a session (or tick \"start when the app opens\")."] },
};

function helpHtml(id) {
  const h = HELP[id]; if (!h) return null;
  return `<ol>${h.steps.map(s => `<li>${s}</li>`).join("")}</ol>` + (h.tips ? `<div class="tips"><b>Tips</b><ul>${h.tips.map(t => `<li>${t}</li>`).join("")}</ul></div>` : "");
}
function openHelp(id) {
  const h = HELP[id]; if (!h) return;
  document.getElementById("helpTitle").textContent = h.title;
  document.getElementById("helpBody").innerHTML = helpHtml(id);
  document.getElementById("helpPanel").hidden = false;
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-help]");
  if (b) { e.preventDefault(); e.stopPropagation(); openHelp(b.dataset.help); }
}, true);
document.getElementById("helpClose").onclick = () => document.getElementById("helpPanel").hidden = true;
document.addEventListener("keydown", e => { if (e.key === "Escape") document.getElementById("helpPanel").hidden = true; });
