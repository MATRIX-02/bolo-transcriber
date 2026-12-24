"use strict";
// Record: the picture that will be recorded, one button, where the sound and names come from, and the live transcript.
let INFO = { available: true, video: "bolo", asks: false }, HELLO = null, DEVICES = {};
const cap = () => MODULES.capture || {}, recCfg = () => MODULES.recorder || {};
const opt = (sel, list, value) => { sel.innerHTML = ""; list.forEach(([v, n, hint]) => { const o = new Option(n, v); if (hint) o.dataset.hint = hint; sel.append(o); });
  if (value && !list.some(x => String(x[0]) === String(value))) sel.append(new Option(value, value)); sel.value = String(value ?? ""); };
const run = (cmd, args) => invoke(cmd, args).catch(e => toast(String(e), 5000));
const baseName = p => (p || "").split(/[\\/]/).pop();

async function loadInfo() { try { INFO = await invoke("capture_info"); HELLO = INFO.hello || HELLO; } catch {} }
T.event.listen("capture_hello", e => { HELLO = e.payload; fillSources(); fillRecording(); });

// ---------------- the page opens and closes the devices ----------------
let opening = false, hideTimer = null;
async function openInputs(ask) {
  if (opening) return; opening = true; emit("status", status);
  try { await invoke("record_open", { ask }); } catch (e) { toast(String(e), 6000); }
  opening = false; await loadInfo(); emit("status", status);
}
on("page:record", async () => {
  await loadInfo(); fillSources(); emit("status", status);
  if (recCfg().preview) openInputs(false);
  invoke("recorder_devices").then(d => { DEVICES = d; fillSources(); emit("status", status); }).catch(() => {});
});
on("page", p => { if (p !== "record") { preview(false); invoke("record_release").catch(() => {}); } });
document.addEventListener("visibilitychange", () => {   // a hidden window doesn't keep the microphone open
  clearTimeout(hideTimer);
  if (page !== "record") return;
  if (document.hidden) { preview(false); hideTimer = setTimeout(() => invoke("record_release").catch(() => {}), 3000); }
  else if (recCfg().preview) openInputs(false); else emit("status", status);
});

let previewing = "";
function preview(want) {
  const key = want ? (recording() ? "rec" : "idle") : "";
  if (key === previewing) return;
  previewing = key;
  // smooth enough to frame the shot; calmer while recording, when the computer has better things to do
  invoke("capture_preview", { on: want, width: Math.round(($("#stage").clientWidth || 800) * Math.min(devicePixelRatio, 1.5)), fps: key === "rec" ? 3 : 10 }).catch(() => {});
  if (!want) $("#capPic").hidden = true;
}
T.event.listen("capture_preview", e => { if (!previewing) return; const i = $("#capPic"); i.src = "data:image/jpeg;base64," + e.payload; if (i.hidden) { i.hidden = false; emit("status", status); } });

// ---------------- stage ----------------
function stageView(s) {
  const r = s.recorder || {}, c = s.capture || {}, o = s.obs || {}, on_ = r.state && r.state !== "off";
  if (INFO.video === "none") return { duo: on_, icon: "sound", title: on_ ? "" : "Sound only", text: on_ ? "" : INFO.available || cap().source === "none" ? "Your microphone and everything the computer plays. Nothing is saved until you press Record." : "Bolo cannot record the screen on this system by itself yet. It records the sound, or the screen through OBS.",
    btn: on_ ? null : ["Check the sound", () => allowPreview()], alt: !INFO.available };
  if (INFO.video === "obs") return o.state === "connected" ? { icon: "screen", title: recording(s) ? "OBS is recording the screen" : "Connected to OBS", text: recording(s) ? "Bolo records the sound next to it." : "Record here or in OBS: both start and stop together." }
    : { icon: "screen", title: on_ ? "Waiting for OBS" : "OBS records the screen", text: on_ ? (o.error || "Looking for OBS…") : "Bolo connects to OBS when you are ready to record.", btn: on_ ? (INFO.available ? ["Use Bolo's own recorder", () => setModule("capture", { via: "bolo" }).then(reopen)] : ["Record sound only", () => setModule("capture", { source: "none" }).then(reopen)]) : ["Connect", () => allowPreview()] };
  if (["ready", "recording", "paused", "saving"].includes(c.state)) return { pic: true, title: $("#capPic").hidden ? "Getting the picture…" : "" , icon: "screen" };
  if (c.state === "waiting") return { icon: "screen", title: "Pick what to share", text: "Your desktop is asking which screen or window Bolo may record." };
  if (c.error && !opening) return { icon: "warn", title: "No picture", text: c.error, btn: ["Try again", () => allowPreview()] };
  if (opening || c.state === "starting") return { icon: "screen", title: "Getting ready…" };
  return { icon: "screen", title: cap().source === "window" ? "Choose the window to record" : "Choose the screen to record", text: "You see it here first. Nothing is saved until you press Record.", btn: [recCfg().preview || INFO.asks ? "Choose…" : "Show preview", () => allowPreview()] };
}
async function allowPreview() { if (!recCfg().preview) await setModule("recorder", { preview: true }); await openInputs(true); if (INFO.video === "bolo" && status.capture?.state === "idle") run("capture_open", { again: false }); }
async function reopen() { await loadInfo(); fillSources(); if (recCfg().preview) await openInputs(false); else emit("status", status); }
let stageAct = null;
$("#stageBtn").onclick = () => stageAct?.();
$("#capPick").onclick = () => run("capture_open", { again: true });
$("#capHide").onclick = async () => { await setModule("recorder", { preview: false }); preview(false); await run("record_release"); };

const levels = { you: Array(48).fill(0), others: Array(48).fill(0) };
["waveYou", "waveOthers"].forEach(id => { for (let i = 0; i < 48; i++) $("#" + id).append(el("i")); });
function pushLevel(k, box, v) { const a = levels[k]; a.push(v); a.shift(); [...box.children].forEach((b, i) => b.style.transform = `scaleY(${Math.max(.04, a[i])})`); }

// ---------------- everything that follows the status ----------------
let wasRecording = false;
on("status", s => {
  const r = s.recorder || {}, c = s.capture || {}, o = s.obs || {}, rec = r.state === "recording" || r.state === "paused", on_ = r.state && r.state !== "off";
  if (rec && !wasRecording) { clearLive(); if (page !== "record") renderPill(); }
  wasRecording = rec || r.state === "saving";
  if (page !== "record") return;
  const v = stageView(s);
  preview(!!v.pic && !document.hidden);
  $("#duo").hidden = !v.duo; $("#stageMsg").hidden = !v.title; $("#stage").classList.toggle("on-air", r.state === "recording");
  if (v.title) { $("#stageIcon").setAttribute("href", "#i-" + v.icon); label($("#stageTitle"), v.title); label($("#stageText"), v.text || ""); $("#stageText").hidden = !v.text;
    $("#stageBtn").hidden = !v.btn; if (v.btn) { label($("#stageBtn"), v.btn[0]); stageAct = v.btn[1]; } }
  if (v.duo) {
    [["#duoYou", recCfg().you_name || SETTINGS.my_name || "You"], ["#duoOthers", recCfg().others_name || "Others"]].forEach(([id, n]) => { label($(id), n); $(id).parentElement.style.setProperty("--c", color(n)); });
    pushLevel("you", $("#waveYou"), r.you); pushLevel("others", $("#waveOthers"), r.others); }
  $("#stageTools").hidden = !(v.pic && !wasRecording); $("#capPick").hidden = HELLO?.platform === "x11";

  const b = $("#recBtn"); b.classList.toggle("stop", rec);
  label($("#recBtnText"), rec ? "Stop" : r.state === "saving" || c.state === "saving" ? "Saving…" : "Record");
  b.disabled = starting || r.state === "saving" || c.state === "saving" || (!rec && INFO.video === "obs" && on_ && o.state !== "connected") || (!rec && INFO.video === "bolo" && c.state === "waiting");
  $("#pauseBtn").hidden = !rec; label($("#pauseBtn"), r.state === "paused" ? "Resume" : "Pause");
  label($("#recTimer"), clock(r.elapsed)); $("#recTimer").classList.toggle("on", rec);
  renderFacts(s);
  const bad = r.error || (rec || !v.pic ? null : c.error), msg = bad || c.warning;
  $("#recMsg").hidden = !msg; label($("#recMsg"), msg || ""); $("#recMsg").classList.toggle("bad", !!bad);

  ["q_source", "q_names"].forEach(id => { if ($("#" + id).disabled !== wasRecording) $("#" + id).disabled = wasRecording; });
  $("#lvlYou").style.transform = `scaleX(${on_ ? r.you : 0})`; $("#lvlOthers").style.transform = `scaleX(${on_ ? r.others : 0})`;
  label(spkText, (on_ && r.speaker) || DEVICES.speaker || "Speakers or headphones"); $("#spkName").title = spkText.textContent;
  label($("#footScreen"), INFO.video === "bolo" && c.width ? `${c.width} × ${c.height}` : "");
  renderNamesFoot(s); renderPeople(s); renderLast(s);
  const live = r.state === "live"; $("#listenBtn").hidden = wasRecording; label($("#listenBtn"), live ? "Stop" : "Try it without recording");
  if (!liveCount) liveEmpty();
});
const spkText = el("span"); $("#spkName").append(spkText);
function renderFacts(s) {
  const r = s.recorder || {}, c = s.capture || {}, f = $("#recFacts"), rec = r.state === "recording" || r.state === "paused";
  const mb = c.mb >= 1000 ? (c.mb / 1000).toFixed(1) + " GB" : (c.mb || 0) + " MB";
  const t = INFO.video === "none" ? "Saves a sound file" : INFO.video === "obs" ? "Quality is set in OBS"
    : rec ? [mb, c.free_gb != null && `${c.free_gb} GB free`, c.dropped > .005 && `${(c.dropped * 100).toFixed(1)}% of frames lost`].filter(Boolean).join(" · ")
    : [cap().height ? cap().height + "p" : c.height ? c.height + "p" : "Full size", `${cap().fps || 30} fps`, (cap().format || "mp4").toUpperCase()].join(" · ");
  if (f._t === t && f._rec === rec) return; f._t = t; f._rec = rec;
  f.textContent = ""; if (rec || INFO.video === "none") f.append(t); else f.append(linkTo(t, "settings/recording"));
}

let starting = false;
$("#recBtn").onclick = async () => {
  if (["recording", "paused"].includes(status.recorder?.state)) return run("record_control", { action: "stop" });
  starting = true; emit("status", status);
  if (!recCfg().preview) await setModule("recorder", { preview: true });   // pressing Record is a yes to the preview too
  try { await invoke("record_start"); } catch (e) { toast(String(e), 6000); }
  starting = false; await loadInfo(); emit("status", status);
};
$("#pauseBtn").onclick = () => run("record_control", { action: status.recorder?.state === "paused" ? "resume" : "pause" });
$("#listenBtn").onclick = async () => { const go = status.recorder?.state !== "live"; if (go) clearLive(); await run("record_listen", { on: go }); };

// ---------------- sources ----------------
function fillSources() {
  const c = cap(), r = recCfg(), h = HELLO || {}, cam = c.camera || {}, obs = c.via === "obs";
  opt($("#q_source"), obs ? [["screen", "What OBS records"], ["none", "No picture, sound only"]] : INFO.available ? [["screen", "Whole screen"], ["window", "One window"], ["none", "No picture, sound only"]] : [["none", "No picture, sound only"]],
    c.source === "none" || (!INFO.available && !obs) ? "none" : obs ? "screen" : c.source || "screen");
  opt($("#r_mic"), [["", "System default", DEVICES.default_mic || ""], ...(DEVICES.mics || []).map(m => [m, m])], r.mic || "");
  const camOff = INFO.video !== "bolo";
  opt($("#q_camera"), [["", camOff ? "Not used" : "No webcam"], ...(camOff ? [] : (h.cameras || []).map(x => [x.id, x.name.replace(/:.*/, "")]))], camOff ? "" : cam.device || "");
  $("#q_camera").disabled = camOff;
  const foot = $("#footCam"); foot.textContent = ""; if (!camOff && cam.device) foot.append(linkTo({ br: "Bottom right", bl: "Bottom left", tr: "Top right", tl: "Top left" }[cam.corner || "br"], "settings/recording"));
  $("#q_names").value = r.names || "voice";
}
$("#q_source").onchange = async () => { await setModule("capture", { source: $("#q_source").value }); await loadInfo(); fillSources();
  if (!recCfg().preview) return emit("status", status);
  if (INFO.video === "bolo" && ["ready", "idle", "waiting"].includes(status.capture?.state)) run("capture_open", { again: false }); else openInputs(true); };
$("#r_mic").onchange = () => setModule("recorder", { mic: $("#r_mic").value });
$("#q_camera").onchange = async () => { const camera = { corner: "br", size: 20, ...(cap().camera || {}), device: $("#q_camera").value }; await run("capture_camera", { camera }); MODULES.capture = { ...cap(), camera }; fillSources(); };
$("#q_names").onchange = async () => {
  const names = $("#q_names").value;
  await setModule("recorder", { names }); if (names !== "discord") await saveDefaults({ speakers: names !== "one" });
  if (names === "discord" && !discordReady()) { show("settings", "discord"); toast("Set up your bot first: a token and your user ID", 4000); }
};
$("#q_lang").onchange = () => setEngine({ language: $("#q_lang").value });
on("modules", () => { if (page === "record") { fillSources(); emit("status", status); } });
function renderLangFoot() {
  const f = $("#footLang"), h = ENG?.values.language === "hinglish" ? HINGLISH() : null, d = h && !h.installed ? h.download : null; f.textContent = "";
  if (d?.status === "downloading") f.append(`Downloading its model, ${Math.round((d.progress || 0) * 100)}%`);
  else if (d?.status === "error") f.append(el("span", "err", "Its model could not be downloaded. "), linkTo("Try again", needHinglish));
  else if (MODELS?.default) f.append(linkTo("Model " + (h ? "hinglish" : MODELS.default), h ? "settings/models" : "settings/transcription"));
}
on("models", renderLangFoot);
on("model", ev => { const h = HINGLISH(); if (!h || ev.id !== h.id) return; h.download = ev; if (ev.status === "done") h.installed = true; if (page === "record") renderLangFoot(); });

// ---------------- names ----------------
const discordReady = () => !!SETTINGS.bot_token && !!(SETTINGS.owner_ids || []).length;
function renderNamesFoot(s) {
  const f = $("#footNames"), d = s.discord || {}, names = recCfg().names || "voice"; let t = "", link = null;
  if (names === "voice") { if (!SETTINGS.hf_token) { t = "Needs a free key. "; link = ["Set it up", "settings/transcription"]; } }
  else if (names === "one") t = `Shown as ${recCfg().others_name || "Others"}`;
  else if (!discordReady()) { t = "The bot is not set up. "; link = ["Set it up", "settings/discord"]; }
  else if (!s.discord_on) { t = "Joins when you record. "; link = ["Connect now", () => run("discord_set", { on: true })]; }
  else { t = (d.error || (d.channel ? `In ${d.channel}` : d.state === "online" ? "Join a voice channel" : d.detail || "Connecting…")) + ". "; link = recording(s) ? null : ["Disconnect", () => run("discord_set", { on: false })]; }
  const bad = !!s.discord_on && !!d.error && names === "discord", key = t + bad + (link?.[0] || ""); if (f._k === key) return; f._k = key;
  f.textContent = ""; f.append(el("span", bad ? "err" : "", t)); if (link) f.append(linkTo(...link));
}
function renderPeople(s) {
  const box = $("#people"), d = s.discord || {}, ps = d.channel ? d.people || [] : [], key = JSON.stringify([ps, d.speaking]);
  if (box._k === key) return; box._k = key; box.hidden = !ps.length; box.innerHTML = "";
  ps.forEach(p => { const c = chip(p.name); c.classList.add("person"); c.classList.toggle("talking", (d.speaking || []).includes(p.id)); box.append(c); });
}

// ---------------- live lines ----------------
let liveCount = 0;
function clearLive() { liveCount = 0; $("#liveLines").innerHTML = ""; liveEmpty(); }
function liveEmpty() {
  const st = status.recorder?.state, off = MODELS?.live === "off", key = off ? "off" : ["recording", "live"].includes(st) ? (status.engine?.state === "running" ? "on" : "wait") : "idle", box = $("#liveLines");
  if (box._k === key && box.firstChild) return; box._k = key; box.innerHTML = "";
  const e = el("div", "empty");
  if (key === "off") { e.append("The live transcript is switched off. ", linkTo("Choose a model for it", "settings/transcription")); }
  else if (key === "wait") e.append(el("b", null, "The live transcript is not ready yet"), "The recording is not affected. The transcript is written once the transcription engine runs.");
  else if (key === "on") e.append(el("b", null, "Listening"), "A line appears a second or two after someone finishes a sentence.");
  else e.append(el("b", null, "What people say appears here"), "It is a quick draft while you record. When you stop, Bolo writes the accurate transcript and saves it in your Library.");
  box.append(e);
}
on("live", ev => {
  const box = $("#liveLines"); if (!liveCount) box.innerHTML = ""; liveCount++;
  const sc = $("#liveBox"), stick = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 12;
  const last = box.lastElementChild, cont = last && last._spk === ev.speaker;
  const r = el("div", "lline" + (cont ? " cont" : "")); r._spk = ev.speaker; r.append(el("span", "t", clock(ev.start)), chip(ev.speaker), el("span", null, ev.text)); box.append(r);
  if (stick) sc.scrollTop = sc.scrollHeight;
});

// ---------------- the recording that was just saved ----------------
let lastSeen = null;
function renderLast(s) {
  const box = $("#lastRec"), file = s.recorder?.saved; box.hidden = !file || wasRecording; if (box.hidden) { box._k = null; return; }
  const j = Object.values(JOBS).filter(j => j.path === file).pop(), key = file + (j ? j.status + Math.round((j.progress || 0) * 100) : s.last);
  if (box._k === key) return; box._k = key; box.innerHTML = "";
  box.append(el("b", null, baseName(file)));
  const row = el("div", "row"), btn = (t, f, cls) => { const b = el("button", cls || "small", t); b.onclick = f; row.append(b); };
  if (j && !["done", "error"].includes(j.status)) {
    const bar = el("div", "bar"), i = el("i"); i.style.transform = `scaleX(${j.progress || 0})`; bar.append(i);
    box.append(el("span", "meta", `${STATUS_LABEL[j.status] || j.status}${j.status === "transcribing" ? ` ${Math.round(j.progress * 100)}%` : ""}`), bar); return;
  }
  if (j?.status === "done") { box.append(el("span", "meta", "The transcript is ready")); btn("Open transcript", () => openViewer(transcriptOf(j)), "small primary"); }
  else { box.append(el("span", j ? "meta err" : "meta", j ? j.msg : /no speech/.test(s.last || "") ? "Saved. Nobody was heard speaking, so there is no transcript" : /engine/.test(s.last || "") ? "Saved, but not transcribed: the transcription engine was not running" : "Saved")); btn(j ? "Try again" : "Transcribe", () => addFiles([file]), "small primary"); }
  btn("Show in folder", () => run("open_folder", { path: file })); box.append(row);
}
on("jobs", () => {   // after JOBS has the new state
  if (page === "record") renderLast(status); });
