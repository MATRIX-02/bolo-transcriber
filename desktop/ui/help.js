"use strict";
// Guides, shown in the side panel: a title, numbered steps, and tips. Opened by any [data-help] button.
const HELP = {
  record: { title: "Recording a call or a lesson", steps: [
    "On <b>Record</b>, press <b>Show preview</b> and pick the screen or window. You see exactly what will be recorded. Nothing is saved yet.",
    "Check that both sound meters move: <b>Your microphone</b> when you speak, <b>Computer sound</b> when the others do.",
    "Press <b>Record</b>. A draft transcript appears on the right while people talk. <b>Pause</b> leaves a part out.",
    "Press <b>Stop</b>. The video is saved and the accurate transcript is written. Open it from the panel on the right or from the Library."],
    tips: ["It works with every app: Zoom, Meet, Teams, Discord, a browser, a video player.", "Wear headphones. Otherwise your microphone hears the others too, and some of their words are marked as yours.",
      "Notification sounds and music are recorded as well.", "MP4 files are written in complete pieces: after a crash or a power cut the video still plays, except for the last few seconds.",
      "Each video has three sound tracks: everything, only you, only the others."] },
  import: { title: "Transcribing files and links", steps: [
    "Press <b>Import</b>, or drop files anywhere on the window. You can add many at once.",
    "Or paste a link from YouTube, Vimeo, X, Instagram, a podcast page and most video sites. Only the sound is downloaded unless you tick <b>Keep the video</b>.",
    "Choose the language that is spoken. For Hindi mixed with English choose <b>Hinglish</b>. <b>Auto-detect</b> is fine when there is only one.",
    "Press <b>Transcribe</b>. Progress shows at the top of the Library. The text and subtitles are saved next to the original."],
    tips: ["You can keep adding files. They wait their turn.", "Only download what you have the right to use."] },
  viewer: { title: "Correcting a transcript", steps: [
    "Click a time to play the recording from that line.",
    "Click the text of a line to correct it.",
    "Under <b>Speakers</b>, type real names, for example Speaker 1 becomes Rahul. Every line follows.",
    "Click the name on one line to give that line to the next speaker.",
    "Press <b>Save</b> or Ctrl+S. The text and subtitle files are updated too.",
    "<b>Export</b> makes a Markdown, Word or PDF document of the transcript and its notes."] },
  ask: { title: "Asking about your recordings", steps: [
    "In the Library, switch the search field to <b>Ask AI</b> and type a question. Use words that were really said, such as names and topics.",
    "The AI answers only from the matching moments in your transcripts.",
    "Times in the answer are links. Click one to open that recording at that moment.",
    "To ask about one recording only, open it and use its <b>Ask AI</b> tab."] },
  study: { title: "Flashcards, quizzes and translation", steps: [
    "Open a transcript in the Library and choose <b>Study</b>.",
    "<b>Flashcards</b>: click a card to turn it. <b>Save for Anki</b> makes a file for Anki's File → Import.",
    "<b>Quiz</b>: pick an answer to see whether it is right, and why.",
    "<b>Translate</b> writes subtitles in the new language with the same timings. Load them in any player."] },
  speakers: { title: "Telling speakers apart", steps: [
    "Create a free account at <b>huggingface.co</b>.",
    "Open <b>huggingface.co/pyannote/speaker-diarization-community-1</b> and accept the terms.",
    "Go to <b>Settings → Access Tokens</b> there, create a token with Read access and copy it.",
    "Paste it in Settings → Transcription, under Telling speakers apart."],
    tips: ["Voices are compared on this computer. The token is only used to download the model."] },
  ai: { title: "Setting up an AI", steps: [
    "Open <b>Settings → AI</b> and click a provider.",
    "Paste its key. Bolo tests it at once and loads the models your key can use. Keys stay on this computer.",
    "Pick a model, then press <b>Use as default</b>."],
    tips: ["Anthropic: console.anthropic.com → Settings → API keys.", "OpenAI: platform.openai.com → API keys.", "Gemini: aistudio.google.com → Get API key. It has a free tier.",
      "OpenRouter: one key for hundreds of models, at openrouter.ai/keys.", "Free and offline: install Ollama, run <code>ollama pull llama3.1</code>, then use the OpenAI-compatible provider with the address <code>http://localhost:11434/v1</code> and no key."] },
  "ai-actions": { title: "One-click prompts", steps: [
    "Press <b>Add a prompt</b>. The name becomes a button in every transcript's Ask AI tab.",
    "Write it the way you would ask a person: \"Make study notes with a section per topic and a homework list at the end.\"",
    "These are filled in for you: <code>{speakers}</code>, <code>{my_name}</code>, <code>{title}</code> and <code>{language}</code>."] },
  discord: { title: "Names from Discord", steps: [
    "Make a bot and paste its token and your user ID in Settings → Discord names. This is needed once.",
    "On Record, set <b>Other people</b> to <b>Names from Discord</b>.",
    "Join a voice channel, then press <b>Record</b>. The bot joins you, muted, and records each person on their own track.",
    "When you stop, the bot leaves. The transcript has everyone's real name, even where people talk over each other."],
    tips: ["If the bot does not join, check that it may see and connect to that channel.", "If the bot hears nobody, the ordinary recording of your computer's sound is used instead."] },
  "discord-bot": { title: "Making a Discord bot", steps: [
    "Open <b>discord.com/developers/applications</b> and press <b>New Application</b>, or open a bot you already have.",
    "Go to <b>Bot</b>, press <b>Reset Token</b>, copy the token and paste it in Bolo. Treat it like a password.",
    "Go to <b>OAuth2 → URL Generator</b>. Tick <b>bot</b>, then the permissions <b>View Channels</b> and <b>Connect</b>.",
    "Open the link it makes and add the bot to your server."] },
  "discord-id": { title: "Finding your Discord user ID", steps: [
    "In Discord, open <b>User Settings → Advanced</b> and turn on <b>Developer Mode</b>.",
    "Right-click your own name and choose <b>Copy User ID</b>.",
    "Paste it in Bolo. Separate several accounts with commas."] },
  models: { title: "Choosing a model", steps: [
    "<b>large-v3</b> is the most accurate, and the best for Hindi and mixed speech. It needs about 3 GB of disk space.",
    "<b>turbo</b> is almost as good and about four times faster.",
    "Without an NVIDIA graphics card, <b>small</b> or <b>medium</b> are more comfortable.",
    "The live transcript uses its own model, set in Settings → Transcription. Pick a small one, so it keeps up."],
    tips: ["Put names and jargon in <b>Vocabulary prompt</b> under Transcription → Advanced. It helps more than anything else."] },
  obs: { title: "Using OBS for the screen", steps: [
    "In OBS, open <b>Tools → WebSocket Server Settings</b> and tick <b>Enable WebSocket server</b>.",
    "Press <b>Show Connect Info</b> and copy the password.",
    "In Bolo, open Settings → Recording → Use OBS for the screen instead. Switch it on and paste the password.",
    "The Record button in Bolo now starts and stops OBS too. Starting in OBS works as well."] },
};

function openHelp(id) {
  const h = HELP[id]; if (!h) return;
  document.getElementById("helpTitle").textContent = h.title;
  document.getElementById("helpBody").innerHTML = `<ol>${h.steps.map(s => `<li>${s}</li>`).join("")}</ol>` + (h.tips ? `<div class="tips"><b>Good to know</b><ul>${h.tips.map(t => `<li>${t}</li>`).join("")}</ul></div>` : "");
  document.getElementById("helpPanel").hidden = false; document.getElementById("helpClose").focus();
}
const closeHelp = () => document.getElementById("helpPanel").hidden = true;
document.addEventListener("click", e => {
  const b = e.target.closest("[data-help]");
  if (b) { e.preventDefault(); e.stopPropagation(); openHelp(b.dataset.help); }
}, true);
document.getElementById("helpClose").onclick = closeHelp;
document.addEventListener("keydown", e => { if (e.key === "Escape") closeHelp(); });
