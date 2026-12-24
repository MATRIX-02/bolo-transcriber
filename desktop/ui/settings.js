"use strict";
// Settings: the sections on the left, General, Discord names, Transcription and Models. The rest has its own file.
const S = id => $("#s_" + id);
function stab(id) {
  $$(".stab").forEach(b => { b.classList.toggle("active", b.dataset.st === id); b.dataset.st === id ? b.setAttribute("aria-current", "true") : b.removeAttribute("aria-current"); });
  $$(".spane").forEach(p => p.hidden = p.id !== "st-" + id); $("main").scrollTop = 0; emit("stab", id); emit("stab:" + id);
}
$$(".stab").forEach(b => b.onclick = () => stab(b.dataset.st));
on("page:settings", async () => { try { SETTINGS = await invoke("get_settings"); fillSettings(); } catch {} stab($(".stab.active").dataset.st); });

function fillSettings() {
  S("my_name").value = SETTINGS.my_name || ""; S("autostart").checked = !!SETTINGS.autostart; S("close_to_tray").checked = SETTINGS.close_to_tray !== false; S("notify").checked = SETTINGS.notify !== false;
  S("hf_token").value = SETTINGS.hf_token || ""; S("python").value = SETTINGS.python || ""; S("bot_token").value = SETTINGS.bot_token || ""; S("owner_ids").value = (SETTINGS.owner_ids || []).join(", "); fillDiscord();
}
["my_name", "hf_token", "python", "bot_token"].forEach(k => S(k).onchange = () => saveSettings({ [k]: S(k).value.trim() }));
["autostart", "close_to_tray", "notify"].forEach(k => S(k).onchange = () => { saveSettings({ [k]: S(k).checked }); if (k === "notify") notifyOn = S(k).checked; });
S("owner_ids").onchange = () => saveSettings({ owner_ids: S("owner_ids").value.split(/[\s,]+/).filter(Boolean) });

// ---------------- names from Discord ----------------
function fillDiscord() { $("#d_use").checked = recCfg().names === "discord"; $("#d_use").disabled = !discordReady() && recCfg().names !== "discord"; $("#d_auto").checked = !!MODULES.discord?.autostart; $("#d_auto").disabled = !$("#d_use").checked; }
$("#d_use").onchange = () => setModule("recorder", { names: $("#d_use").checked ? "discord" : "voice" });
$("#d_auto").onchange = () => setModule("discord", { autostart: $("#d_auto").checked });
on("modules", fillDiscord); on("settings", fillDiscord);

// ---------------- transcription (engine settings) ----------------
// [key, label, kind, help, extra]
const ENG_SIMPLE = [
  ["model", "Model", "model", "large-v3 is the most accurate, turbo is nearly as good and about four times faster"],
  ["language", "Spoken language", "lang", "Hinglish is Hindi and English mixed, written in English letters. It uses its own model"],
  ["live_model", "Live transcript", "model+off", "A small, fast model keeps up while you record"],
  ["device", "Run on", "select", "Automatic uses an NVIDIA graphics card when there is one", [["auto", "Automatic"], ["cuda", "Graphics card"], ["cpu", "Processor"]]],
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
    ["batched", "Fast mode", "bool", "Transcribes several chunks at once. Much faster on a GPU."],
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
    ["diarization_pipeline", "Speaker model", "text", "Hugging Face pipeline used to tell speakers apart. Accept its terms on huggingface.co first."],
  ]],
  ["Storage", [
    ["models_dir", "Models folder", "folder", "Where models are downloaded. Empty = the standard Hugging Face cache. Changing it means models download again."],
  ]],
];
let ENG = null;
/// One engine setting as a row. It saves when changed; the reset arrow is there only when it differs from the default.
function fieldFor([key, name, kind, help, extra]) {
  const f = el("div", "opt"), text = el("div"), head = el("div", "engname"), lab = el("label", null, name), reset = el("button", "iconbtn reset"); lab.htmlFor = "e_" + key;
  reset.append(icon("reset")); reset.title = "Back to default"; reset.setAttribute("aria-label", `Put ${name} back to default`); head.append(lab, reset); text.append(head, el("p", null, help)); f.append(text);
  const v = () => ENG.values[key], showReset = () => { reset.hidden = JSON.stringify(v()) === JSON.stringify(ENG.defaults[key]); $("#engReset").hidden = ENG_KEYS.every(k => JSON.stringify(ENG.values[k]) === JSON.stringify(ENG.defaults[k])); };
  let c, set, get;
  if (kind === "bool") { const w = el("label", "switch"); c = el("input"); c.type = "checkbox"; c.setAttribute("role", "switch"); w.append(c, el("i")); f.append(w); set = x => c.checked = !!x; get = () => c.checked; }
  else if (kind === "list") { c = el("textarea"); c.rows = 4; f.append(c); set = x => c.value = (x || []).join("\n"); get = () => c.value.split("\n").map(s => s.trim()).filter(Boolean); }
  else if (kind === "folder") { const w = el("div", "inline"), b = el("button", null, "Choose…"); c = el("input", "grow"); c.type = "text"; c.placeholder = "Standard folder"; w.append(c, b); f.append(w); b.onclick = async () => { const d = await T.dialog.open({ directory: true }); if (d) { c.value = d; c.onchange(); } }; set = x => c.value = x || ""; get = () => c.value.trim(); }
  else if (["select", "lang", "model", "model+off"].includes(kind)) { c = el("select"); f.append(c); set = x => { if (kind === "select") opt(c, extra, x); else if (kind === "lang") fillLangs(c, x); else fillModels(c, x, { live: kind === "model+off" }); }; get = () => c.value; }
  else { c = el("input"); c.type = kind === "num" ? "number" : "text"; if (kind === "num") Object.assign(c, extra || {}); f.append(c); set = x => c.value = x ?? ""; get = () => kind === "num" ? +c.value : c.value; }
  c.id = "e_" + key; set(v()); showReset();
  c.onchange = async () => { await setEngine({ [key]: get() }); showReset(); };
  reset.onclick = async () => { await setEngine({ [key]: ENG.defaults[key] }); set(v()); showReset(); };
  return f;
}
const ENG_KEYS = [...ENG_SIMPLE, ...ENG_ADV.flatMap(g => g[1])].map(d => d[0]);
async function loadEngine() {
  const s = $("#engSimple"), a = $("#engAdvanced");
  try { ENG = await api("/engine/settings"); } catch { s.innerHTML = ""; s.append(el("div", "empty", "The transcription engine is not running yet, so its settings can't be shown.")); $("#engMore").hidden = true; return; }
  await loadModels(); $("#engMore").hidden = false; s.innerHTML = ""; ENG_SIMPLE.forEach(d => s.append(fieldFor(d)));
  const f = el("div", "opt"), t = el("div"), lab = el("label", null, "Save as"), sel = el("select"); lab.htmlFor = sel.id = "formats"; t.append(lab, el("p", null, "Next to the recording")); f.append(t, sel); s.append(f);
  opt(sel, [["both", "Text and subtitles"], ["txt", "Text only"], ["srt", "Subtitles only"]], SETTINGS.defaults?.formats || "both"); sel.onchange = () => saveDefaults({ formats: sel.value });
  const lf = el("div", "opt"), lt = el("div"), ll = el("label", null, "Save downloads in"), lw = el("div", "inline"), li = el("input", "grow"), lb = el("button", null, "Choose…"); ll.htmlFor = li.id = "urlFolder"; li.type = "text";
  lt.append(ll, el("p", null, "When you transcribe from a link")); lw.append(li, lb); lf.append(lt, lw); s.append(lf);
  const saveUrl = v => api("/url/settings", { folder: v }).then(r => { li.value = r.folder; saved(); }, saved);
  api("/url/settings").then(r => li.value = r.folder).catch(() => {}); li.onchange = () => saveUrl(li.value.trim()); lb.onclick = async () => { const d = await T.dialog.open({ directory: true }); if (d) saveUrl(d); };
  a.innerHTML = ""; ENG_ADV.forEach(([g, fields]) => { const p = el("div", "panel opts"); fields.forEach(d => p.append(fieldFor(d))); a.append(el("h2", "sect", g), p); });
}
$("#engReset").onclick = async () => { if (!await confirmBox("Put everything back to default?", "Every transcription setting, including the model and language.", "Reset")) return;
  try { await api("/engine/reset", {}); saved(); } catch (e) { saved(e); } await loadEngine(); applyEngine(); refreshModelSelects(); };
on("stab:transcription", loadEngine);

// ---------------- models ----------------
const gb = mb => !mb ? "" : mb >= 1000 ? (mb / 1000).toFixed(1) + " GB" : mb + " MB";
async function loadModelPage() {
  const m = await loadModels(true), box = $("#modelRows"); $("#mCache").textContent = m.cache || ""; box.innerHTML = "";
  if (!m.models.length) return box.append(el("div", "empty", "The transcription engine is not running yet."));
  [...m.models].sort((a, b) => !!b.installed - !!a.installed).forEach(x => {
    const r = el("div", "mrow"), info = el("div", "info"), n = el("div", "name", x.name), dl = x.download; n.append(el("span", null, gb(x.size_mb))); info.append(n, el("div", "meta", x.note || ""));
    if (dl?.status === "downloading") { const bar = el("div", "bar"), i = el("i"); i.style.transform = `scaleX(${dl.progress || 0})`; bar.append(i); info.append(bar, el("div", "meta", `Downloading, ${Math.round(dl.progress * 100)}%`)); }
    if (dl?.status === "error") info.append(el("div", "err", "The download failed: " + dl.error));
    r.append(info); const btn = (t, f, cls) => { const b = el("button", cls || "small", t); b.onclick = f; r.append(b); return b; };
    if (x.installed) {
      if (x.name === m.default) r.append(el("span", "meta ok", x.name === m.live ? "In use, also live" : "In use")); else { if (x.name === m.live) r.append(el("span", "meta ok", "Used live")); btn("Use this", async () => { await setEngine({ model: x.name }); loadModelPage(); }); }
      const d = btn("", async () => { if (!await confirmBox(`Delete ${x.name}?`, `This frees ${gb(x.size_mb) || "some space"}. It downloads again if you use it.`, "Delete", true)) return; await api("/models/delete", { name: x.id }).catch(e => toast(e.message)); refreshModelSelects(); loadModelPage(); }, "iconbtn");
      d.append(icon("trash")); d.setAttribute("aria-label", "Delete " + x.name);
    } else if (dl?.status !== "downloading") btn("Download", () => download(x.custom ? x.id : x.name));
    box.append(r);
  });
}
async function download(name) { try { await api("/models/download", { name }); loadModelPage(); } catch (e) { toast(e.message, 4500); } }
$("#mRepoGo").onclick = () => { const v = $("#mRepo").value.trim(); if (!v.includes("/")) return toast("Use the full name: owner/name"); download(v); $("#mRepo").value = ""; };
$("#mFolder").onclick = async () => {
  const d = await T.dialog.open({ directory: true }); if (!d) return;
  const r = await api("/models/check_folder", { path: d }).catch(e => ({ error: e.message })); if (!r.ok) return toast(r.error, 5000);
  await setEngine({ model: d }); loadModelPage();
};
let mpT = 0;
on("model", ev => { if (page !== "settings" || $("#st-models").hidden) return;
  if (ev.status !== "downloading" || Date.now() - mpT > 1500) { mpT = Date.now(); loadModelPage(); } });
on("stab:models", loadModelPage);
