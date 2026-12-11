"use strict";
// Settings: General, Modules, Transcription (simple + Advanced), Models.
const stab = id => { $$(".stab").forEach(b => b.classList.toggle("active", b.dataset.st === id)); $$(".spane").forEach(p => p.hidden = p.id !== "st-" + id); emit("stab:" + id); };
$$(".stab").forEach(b => b.onclick = () => stab(b.dataset.st));

// ---------------- general ----------------
async function loadGeneral() {
  try { SETTINGS = await invoke("get_settings"); } catch { return; }
  S("my_name").value = SETTINGS.my_name || "";
  S("autostart").checked = !!SETTINGS.autostart; S("close_to_tray").checked = SETTINGS.close_to_tray !== false; S("notify").checked = SETTINGS.notify !== false;
  S("hf_token").value = SETTINGS.hf_token || ""; S("python").value = SETTINGS.python || "";
}
$("#setSave").onclick = async () => {
  const out = { ...SETTINGS, my_name: S("my_name").value.trim(), autostart: S("autostart").checked, close_to_tray: S("close_to_tray").checked,
    notify: S("notify").checked, hf_token: S("hf_token").value.trim(), python: S("python").value.trim() };
  try { await invoke("save_settings", { settings: out }); SETTINGS = out; notifyOn = out.notify;
    $("#setMsg").textContent = "Saved ✓"; setTimeout(() => $("#setMsg").textContent = "", 2000); }
  catch (e) { $("#setMsg").textContent = "Save failed: " + e; }
};
$("#openLogs").onclick = () => invoke("open_logs");
$("#restartEngine").onclick = () => { if (confirm("Restart the engine? Transcriptions in progress will stop.")) { invoke("restart_engine"); toast("Restarting engine…"); } };

// ---------------- modules ----------------
const MODINFO = {
  discord: ["Meetings · Discord", "Records each person in a Discord voice channel on their own track while OBS records, for exact names. Connects only when you start a session.", "discord"],
  recorder: ["Meetings · Any app", "Record any call (Zoom, Meet, Teams…): your mic and your computer's sound as separate tracks, with a live transcript.", "recorder"],
  watch: ["Watch folders", "Automatically transcribes new videos and audio that appear in chosen folders.", "watch"],
  urlimport: ["Transcribe from links", "Paste a YouTube (or 1000+ other sites) link on the Transcribe page.", "urlimport"],
  ask: ["Ask your library", "Ask questions across every transcript; answers link to the exact moment. Needs an AI provider.", "ask"],
  study: ["Study tools", "Flashcards, quizzes, translated subtitles. Needs an AI provider.", "study"],
};
function renderModules() {
  const box = $("#modList"); box.innerHTML = "";
  Object.entries(MODINFO).forEach(([id, [name, desc, help, soon]]) => {
    const c = el("div", "card modrow"), info = el("div", "info");
    const h = el("h2", null, name); if (soon) h.append(el("span", "tag", "coming soon"));
    const hb = el("button", "help", "?"); hb.dataset.help = help; h.append(hb);
    info.append(h, el("div", "meta", desc));
    const sw = el("label", "switch"), i = el("input"); i.type = "checkbox"; i.checked = !!MODULES[id]?.enabled; sw.append(i, el("i"));
    i.onchange = async () => {
      if (!i.checked && id === "recorder" && status.recorder?.state === "recording" && !confirm("A call is being recorded. Turning the module off stops and saves it. Continue?")) { i.checked = true; return; }
      if (!i.checked && id === "discord" && status.session && !confirm("A Discord session is running. Turning the module off ends it. Continue?")) { i.checked = true; return; }
      await setModule(id, { enabled: i.checked });
      if (id === "watch" && i.checked) toast("Watch folders is on - add folders on its page");
    };
    c.append(info, sw); box.append(c);
  });
}
on("modules", () => { if (!$("#st-modules").hidden) renderModules(); });

// ---------------- transcription (engine settings) ----------------
// [key, label, kind, help, extra]
const ENG_SIMPLE = [
  ["model", "Default model", "model", "Used for new transcriptions. Download more on the Models tab."],
  ["language", "Default language", "lang", "Auto-detect works for most recordings. For mixed Hindi/English pick the language spoken most."],
  ["device", "Run on", "select", "Auto uses an NVIDIA GPU when there is one.", [["auto", "Auto"], ["cuda", "GPU (CUDA)"], ["cpu", "CPU"]]],
];
const ENG_ADV = [
  ["Accuracy", [
    ["beam_size", "Beam size", "num", "How many alternatives Whisper weighs per word. 5 is standard; 1 is fastest; 8-10 is slightly more accurate and slower.", { min: 1, max: 20 }],
    ["temperature", "Temperature", "num", "0 = always the most likely words (recommended). Higher adds randomness, which can escape stuck loops.", { min: 0, max: 1, step: 0.1 }],
    ["initial_prompt", "Vocabulary prompt", "text", "Names, places and jargon that appear in your recordings, e.g. \"SSB, OIR test, Lecturette, Rahul Sharma\". Helps Whisper spell them right."],
    ["condition_on_previous_text", "Use previous text as context", "bool", "Helps consistency, but can make Whisper repeat itself after silence. Off is safer."],
    ["compute_type", "Precision", "select", "Auto = float16 on GPU, int8 on CPU. int8 uses less memory and is a bit faster; float32 is slowest.",
      [["auto", "Auto"], ["float16", "float16"], ["int8_float16", "int8_float16"], ["int8", "int8"], ["float32", "float32"]]],
  ]],
  ["Speed", [
    ["batched", "Fast mode on by default", "bool", "Transcribes several chunks at once. Much faster on a GPU."],
    ["batch_size", "Batch size", "num", "Chunks processed at once in fast mode. Lower it if you get GPU out-of-memory errors.", { min: 1, max: 64 }],
  ]],
  ["Voice detection (skips silence)", [
    ["vad_filter", "Skip silence", "bool", "Removes long silences before transcribing. Prevents made-up text in quiet parts."],
    ["vad_threshold", "Speech threshold", "num", "0-1. Higher ignores more quiet or distant speech; lower keeps whispers but may keep noise.", { min: 0.05, max: 0.95, step: 0.05 }],
    ["vad_min_silence_ms", "Minimum silence (ms)", "num", "A pause at least this long splits speech.", { min: 100, max: 10000, step: 100 }],
  ]],
  ["Clean-up", [
    ["hallucinations", "Phrases to delete", "list", "One per line. Lines exactly matching these are removed (Whisper invents them in silence)."],
    ["collapse_repeats", "Collapse repeats", "num", "Merge N or more identical lines in a row into one. 0 = off.", { min: 0, max: 20 }],
  ]],
  ["Speakers", [
    ["min_speakers", "Minimum speakers", "num", "0 = let the model decide. Set when you know at least how many people talk.", { min: 0, max: 30 }],
    ["max_speakers", "Maximum speakers", "num", "0 = no limit. Set it to stop one person being split into two.", { min: 0, max: 30 }],
    ["diarization_pipeline", "Speaker model", "text", "Hugging Face pipeline used for Identify speakers. Accept its terms on huggingface.co first."],
  ]],
  ["Live & storage", [
    ["live_model", "Live transcript model", "model+off", "Used for live lines during meetings. Small is fast and good enough; the final transcript uses the main model."],
    ["models_dir", "Models folder", "folder", "Where models are downloaded. Empty = the standard Hugging Face cache. Changing it means models download again."],
  ]],
];
let ENG = null;
function fieldFor([key, label, kind, help, extra], vals, defs) {
  const f = el("label", "field engf"); f.dataset.key = key;
  const top = el("div", "engtop"); top.append(el("span", null, label));
  const reset = el("button", "ghost reset", "↺"); reset.title = "Reset to default: " + JSON.stringify(defs[key]);
  top.append(reset); f.append(top);
  let inp;
  const v = vals[key];
  if (kind === "bool") { inp = el("label", "switch small"); const i = el("input"); i.type = "checkbox"; i.checked = !!v; inp.append(i, el("i")); inp.get = () => i.checked; inp.set = x => i.checked = !!x; }
  else if (kind === "select") { inp = el("select"); extra.forEach(([a, b]) => inp.append(new Option(b, a))); inp.value = v; inp.get = () => inp.value; inp.set = x => inp.value = x; }
  else if (kind === "lang") { inp = el("select"); fillLangs(inp, v); inp.get = () => inp.value; inp.set = x => inp.value = x; }
  else if (kind === "model" || kind === "model+off") { inp = el("select"); fillModels(inp, v, { live: kind === "model+off" }); inp.get = () => inp.value; inp.set = x => inp.value = x; }
  else if (kind === "num") { inp = el("input"); inp.type = "number"; Object.assign(inp, extra || {}); inp.value = v; inp.get = () => +inp.value; inp.set = x => inp.value = x; }
  else if (kind === "list") { inp = el("textarea"); inp.rows = 4; inp.value = (v || []).join("\n"); inp.get = () => inp.value.split("\n").map(s => s.trim()).filter(Boolean); inp.set = x => inp.value = (x || []).join("\n"); }
  else if (kind === "folder") { inp = el("div", "row nowrap"); const i = el("input", "grow"); i.value = v || ""; i.placeholder = "Hugging Face cache (default)";
    const b = el("button", null, "Choose…"); b.onclick = async e => { e.preventDefault(); const d = await T.dialog.open({ directory: true }); if (d) i.value = d; };
    inp.append(i, b); inp.get = () => i.value.trim(); inp.set = x => i.value = x || ""; }
  else { inp = el("input"); inp.value = v ?? ""; inp.get = () => inp.value; inp.set = x => inp.value = x ?? ""; }
  inp.classList.add("engin");
  reset.onclick = e => { e.preventDefault(); inp.set(defs[key]); };
  f.append(inp, el("span", "hint", help));
  f._get = inp.get;
  return f;
}
async function loadEngine() {
  try { ENG = await api("/engine/settings"); } catch { $("#engMsg").textContent = "Engine not reachable"; return; }
  await loadModels();
  const s = $("#engSimple"); s.innerHTML = ""; ENG_SIMPLE.forEach(d => s.append(fieldFor(d, ENG.values, ENG.defaults)));
  const a = $("#engAdvanced"); a.innerHTML = "";
  ENG_ADV.forEach(([grp, fields]) => { const g = el("div", "enggroup"); g.append(el("h3", null, grp)); const grid = el("div", "grid");
    fields.forEach(d => grid.append(fieldFor(d, ENG.values, ENG.defaults))); g.append(grid); a.append(g); });
}
$("#engAdv").onchange = () => { $("#engAdvanced").hidden = !$("#engAdv").checked; localStorage.engAdv = $("#engAdv").checked ? 1 : ""; };
$("#engSave").onclick = async () => {
  const values = {}; $$(".engf").forEach(f => values[f.dataset.key] = f._get());
  try { ENG = await api("/engine/settings", { values }); $("#engMsg").textContent = "Saved ✓ - applies to the next transcription";
    setTimeout(() => $("#engMsg").textContent = "", 3000); MODELS = null; refreshModelSelects(); }
  catch (e) { $("#engMsg").textContent = "✕ " + e.message; }
};
$("#engReset").onclick = async () => { if (!confirm("Reset every transcription setting to its default?")) return;
  await api("/engine/reset", {}).catch(e => toast(e.message)); loadEngine(); $("#engMsg").textContent = "Reset to defaults"; };

// ---------------- models ----------------
async function loadModelPage() {
  const m = await loadModels(true);
  $("#mCache").textContent = m.cache || "";
  const box = $("#modelRows"); box.innerHTML = "";
  m.models.forEach(x => {
    const r = el("div", "mrow" + (x.installed ? " inst" : ""));
    const info = el("div", "info"), n = el("div", "name", x.name);
    if (x.name === m.default) n.append(el("span", "tag on", "default"));
    if (x.name === m.live) n.append(el("span", "tag", "live"));
    info.append(n, el("div", "meta", `${x.size_mb ? (x.size_mb >= 1000 ? (x.size_mb / 1000).toFixed(1) + " GB" : x.size_mb + " MB") : ""} · ${x.note}`));
    const dl = x.download;
    if (dl?.status === "downloading") { const bar = el("div", "bar"); const i = el("i"); i.style.transform = `scaleX(${dl.progress || 0})`; bar.append(i);
      info.append(bar); info.append(el("div", "meta", `Downloading ${Math.round(dl.progress * 100)}%…`)); }
    if (dl?.status === "error") info.append(el("div", "err", "Download failed: " + dl.error));
    r.append(info);
    const btn = (t, f, cls) => { const b = el("button", cls, t); b.onclick = f; r.append(b); return b; };
    if (x.installed) {
      if (x.name !== m.default) btn("Use", () => setEng({ model: x.name }), "primary");
      if (x.name !== m.live) btn("Live", () => setEng({ live_model: x.name })).title = "Use for live meeting lines";
      btn("Delete", async () => { if (!confirm(`Delete ${x.name} (${x.size_mb} MB)? It downloads again if used.`)) return;
        await api("/models/delete", { name: x.id }).catch(e => toast(e.message)); refreshModelSelects(); loadModelPage(); }, "ghost");
    } else if (dl?.status !== "downloading") btn("Download", () => download(x.custom ? x.id : x.name), "primary");
    box.append(r);
  });
}
async function setEng(values) { await api("/engine/settings", { values }).catch(e => toast(e.message)); await refreshModelSelects(); loadModelPage(); }
async function download(name) {
  try { await api("/models/download", { name }); toast("Downloading " + name + " - you can keep working"); loadModelPage(); }
  catch (e) { toast(e.message, 4500); }
}
$("#mRepoGo").onclick = () => { const v = $("#mRepo").value.trim(); if (!v.includes("/")) return toast("Use the full name: owner/model"); download(v); $("#mRepo").value = ""; };
$("#mFolder").onclick = async () => {
  const d = await T.dialog.open({ directory: true }); if (!d) return;
  const r = await api("/models/check_folder", { path: d }).catch(e => ({ error: e.message }));
  if (!r.ok) return toast(r.error, 5000);
  await setEng({ model: d }); toast("Using the model in " + d);
};
on("model", ev => { if (page === "settings" && !$("#st-models").hidden) {
  if (ev.status === "downloading") { const m = MODELS?.models.find(x => x.id === ev.id); if (m) { m.download = ev; } loadModelPageThrottled(); }
  else loadModelPage(); } });
let mpT = 0; function loadModelPageThrottled() { if (Date.now() - mpT > 1500) { mpT = Date.now(); loadModelPage(); } }

on("page:settings", () => { loadGeneral(); stab($(".stab.active").dataset.st); });
on("stab:modules", renderModules);
on("stab:transcription", () => { $("#engAdv").checked = !!localStorage.engAdv; $("#engAdvanced").hidden = !$("#engAdv").checked; loadEngine(); });
on("stab:models", loadModelPage);
