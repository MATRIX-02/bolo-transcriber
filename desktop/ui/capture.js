"use strict";
// Screen recording for both Meetings pages: who records (OBS or Bolo itself), the preview with Record / Pause /
// Stop, and the recorder's settings. There is one copy of each block; it moves to the page that is open.
const C = id => $("#c_" + id);
const cap = () => MODULES.capture || {};
const builtin = () => cap().with === "bolo";
let CAP = { available: false }, HELLO = null, capState = "off", testing = false;

async function loadCapture() {
  try { CAP = await invoke("capture_info"); HELLO = CAP.hello || HELLO; } catch { CAP = { available: false }; }
  fillCapture();
}
function placeCapture(p) {
  const slot = $(`#${p} .capslot`), setup = $(`#${p} .capsetupslot`);
  if (slot) slot.append($("#capCard"));
  if (setup) setup.append($("#capSetup"));
}
on("page:discord", () => { placeCapture("discord"); loadCapture(); });
on("page:recorder", () => { placeCapture("recorder"); loadCapture(); });
["transcribe", "library", "ai", "settings", "about", "watch", "ask", "study"].forEach(p => on("page:" + p, () => {
  $("#capSetup").open = false; preview(false); invoke("capture_release").catch(() => {});
}));
T.event.listen("capture_hello", e => { HELLO = e.payload; fillCapture(); });

// ---------------- while a session runs ----------------
let previewing = false;
function preview(want) {
  if (want === previewing) return;
  previewing = want; invoke("capture_preview", { on: want }).catch(() => {});
  if (!want) $("#capPic").hidden = true;
}
T.event.listen("capture_preview", e => { if (!previewing) return; const i = $("#capPic"); i.src = "data:image/jpeg;base64," + e.payload; i.hidden = false; });

on("status", s => {
  const c = s.capture || {}, o = s.obs || {}, session = s.session || (s.recorder?.session && s.recorder.state !== "off");
  const was = capState; capState = c.state || "off";
  const rec = capState === "recording" || capState === "paused";
  $("#capCard").hidden = !(session && o.state === "builtin");
  if (was === "off" && capState !== "off") previewing = false;   // a new recorder process
  preview(!$("#capCard").hidden && !document.hidden && (capState === "ready" || rec));
  if (capState !== "ready" && !rec) $("#capPic").hidden = true;
  $("#capTitle").textContent = rec ? `● Recording ${clock(o.elapsed)}${capState === "paused" ? " (paused)" : ""}`
    : capState === "ready" ? "Ready to record" : capState === "waiting" ? "Choose what to record" : capState === "saving" ? "Saving…"
    : capState === "idle" ? "Nothing chosen yet" : capState === "starting" ? "Starting…" : "The recorder is off";
  $("#capTitle").classList.toggle("rec", rec);
  const bits = [];
  if (c.width && (rec || capState === "ready")) bits.push(`${c.width} × ${c.height}`);
  if (rec) { bits.push(c.encoder, c.mb >= 1000 ? (c.mb / 1000).toFixed(1) + " GB" : c.mb + " MB"); if (c.free_gb != null) bits.push(`${c.free_gb} GB free`); if (c.dropped > 0.005) bits.push(`${(c.dropped * 100).toFixed(1)}% of frames lost`); }
  $("#capSub").textContent = bits.filter(Boolean).join(" · ") || (capState === "waiting" ? "Your desktop is asking which screen or window to share with Bolo." : capState === "idle" ? "Press Choose, then pick a screen or window." : "");
  const msg = c.error || c.warning; $("#capMsg").hidden = !msg; $("#capMsg").textContent = msg || "";
  $("#capRec").hidden = rec || capState === "saving"; $("#capRec").disabled = !["ready", "idle"].includes(capState);
  $("#capPause").hidden = $("#capStop").hidden = !rec;
  label($("#capPause"), capState === "paused" ? "Resume" : "Pause");
  $("#capPick").hidden = $("#capKind").hidden = rec || capState === "saving"; $("#capPick").disabled = ["starting", "off"].includes(capState);
  $("#capOff").hidden = !(session && capState === "off");
});
document.addEventListener("visibilitychange", () => emit("status", status));
const run = (cmd, args) => invoke(cmd, args).catch(e => toast(String(e), 5000));
$("#capRec").onclick = () => run("capture_record");
$("#capStop").onclick = () => run("capture_control", { action: "stop" });
$("#capPause").onclick = () => run("capture_control", { action: capState === "paused" ? "resume" : "pause" });
$("#capPick").onclick = () => run("capture_open", { again: true });
$("#capKind").onchange = async () => { await setModule("capture", { source: $("#capKind").value }); await run("capture_open", { again: false }); };

// ---------------- settings ----------------
const opt = (sel, list, value) => { sel.innerHTML = ""; list.forEach(([v, n]) => sel.append(new Option(n, v))); if (value && !list.some(x => x[0] === String(value))) sel.append(new Option(value, value)); sel.value = String(value ?? ""); };
const PRESETS = { nvenc: [["", "Automatic"], ["p2", "Fast"], ["p5", "Balanced"], ["p7", "Best quality, slowest"]], x264: [["", "Automatic"], ["ultrafast", "Lightest on the processor"], ["veryfast", "Balanced"], ["fast", "Better quality, heavier"]] };
function fillCapture() {
  const c = cap(), h = HELLO || {}, cam = c.camera || {};
  $("#capSetup").hidden = !CAP.available && !builtin();
  if ($("#capSetup").contains(document.activeElement) && document.activeElement.matches("input")) return;   // don't overwrite typing
  C("with").value = c.with || "obs"; $("#capKind").value = c.source || "screen"; C("source").value = c.source || "screen";
  $("#capFields").hidden = !builtin();
  C("quality").value = c.quality || "high"; C("fps").value = c.fps || 30; C("height").value = c.height || 0; C("format").value = c.format || "mp4";
  C("cursor").checked = c.cursor !== false;
  opt(C("camera"), [["", "No webcam"], ...(h.cameras || []).map(x => [x.id, x.name.replace(/:.*/, "")])], cam.device || "");
  C("corner").value = cam.corner || "br"; C("camsize").value = cam.size || 20; C("corner").disabled = C("camsize").disabled = !cam.device;
  const x11 = h.platform === "x11"; C("x11").hidden = !x11;
  if (x11) { const w = c.source === "window"; opt(C("x11pick"), (w ? h.windows : h.screens) || [], w ? c.x11_window : c.x11_screen); }
  const enc = h.encoders || [], codecs = [["h264", "H.264 - plays everywhere"], ["hevc", "HEVC - smaller files"], ["av1", "AV1 - smallest files"]].filter(([k]) => k === "h264" || !h.encoders || enc.some(e => e.codec === k));
  opt(C("codec"), codecs, c.codec || "h264");
  opt(C("encoder"), [["auto", "Automatic"], ...enc.filter(e => e.codec === (c.codec || "h264")).map(e => [e.family, e.label])], c.encoder || "auto");
  opt(C("preset"), PRESETS[c.encoder] || [["", "Automatic"]], c.preset || "");
  C("bitrate").value = c.bitrate || ""; C("level").value = c.level || ""; C("keyint").value = c.keyint || 2; C("audio_kbps").value = c.audio_kbps || 192;
  C("name").value = c.name || "Meeting {date} {time}";
  showRecommended();
}
async function showRecommended() {
  const r = cap().recommended, c = cap();
  if (testing) return;
  const s = await invoke("capture_space", { height: +c.height || r?.screen || 1080, fps: +c.fps || 30, quality: c.quality || "high" }).catch(() => null);
  const room = s ? ` About ${s.gb_per_hour.toFixed(1)} GB per hour; ${Math.floor(s.hours)} hours fit on this disk.` : "";
  C("recmsg").textContent = (r ? r.text : "Tests this computer for a few seconds and picks the encoder, size and frame rate it can keep up with.") + room;
}
async function saveCapture(patch) { await setModule("capture", patch); fillCapture(); emit("status", status);
  if (!["off", "recording", "paused", "saving"].includes(capState) && status.obs?.state === "builtin") run("capture_open", { again: false }); }   // use it right away
const num = (id, lo, hi, empty) => { const v = +C(id).value; return !C(id).value ? empty : Math.min(hi, Math.max(lo, Math.round(v))); };
C("with").onchange = async () => {
  const mine = C("with").value === "bolo";
  await setModule("capture", { with: C("with").value }); if (mine) await setModule("recorder", { use_obs: true });
  await loadCapture(); emit("status", status);
  if (mine) { await run("capture_prepare"); if (!cap().recommended) recommend(); } else invoke("capture_release").catch(() => {});
};
[["quality", v => v], ["fps", Number], ["height", Number], ["format", v => v], ["source", v => v], ["encoder", v => v], ["preset", v => v]].forEach(([k, f]) => C(k).onchange = () => saveCapture({ [k]: f(C(k).value), ...(k === "encoder" ? { preset: "" } : {}) }));
C("codec").onchange = () => saveCapture({ codec: C("codec").value, encoder: "auto", preset: "" });
C("cursor").onchange = () => saveCapture({ cursor: C("cursor").checked });
C("x11pick").onchange = () => saveCapture({ [cap().source === "window" ? "x11_window" : "x11_screen"]: C("x11pick").value });
C("bitrate").onchange = () => saveCapture({ bitrate: num("bitrate", 500, 200000, 0) });
C("level").onchange = () => saveCapture({ level: num("level", 1, 51, 0) });
C("keyint").onchange = () => saveCapture({ keyint: num("keyint", 1, 10, 2) });
C("audio_kbps").onchange = () => saveCapture({ audio_kbps: Number(C("audio_kbps").value) });
C("name").onchange = () => saveCapture({ name: C("name").value.trim() });
["camera", "corner", "camsize"].forEach(id => C(id).onchange = async () => {   // also while recording
  const camera = { device: C("camera").value, corner: C("corner").value, size: +C("camsize").value };
  await run("capture_camera", { camera }); MODULES.capture = { ...cap(), camera }; fillCapture();
});
$("#capSetup").addEventListener("toggle", () => { if ($("#capSetup").open && builtin()) run("capture_prepare"); });

// ---------------- recommended settings ----------------
async function recommend() {
  if (testing) return;
  testing = true; busy(C("recommend"), true, "Testing…"); C("recmsg").textContent = "Testing this computer: this takes up to half a minute. Nothing on your screen is recorded.";
  try { await invoke("capture_recommend", { motion: C("motion").value === "motion" }); }
  catch (e) { testing = false; busy(C("recommend"), false); toast(String(e), 5000); showRecommended(); }
}
C("recommend").onclick = recommend;
T.event.listen("capture_recommended", async ({ payload: r }) => {
  const screen = Math.max(...(r.tests || []).map(t => t.height), 720), size = r.height || screen;
  let quality = "high";
  const s = await invoke("capture_space", { height: size, fps: r.fps, quality }).catch(() => null);
  if (s && s.hours < 3) quality = "small";
  const text = r.ok ? `Chosen for this computer: ${r.encoder_label} encoder, ${r.height ? size + "p" : "full resolution"}, ${r.fps} frames per second${quality === "small" ? ", small files because the disk is nearly full" : ""}. ${r.late ? (r.late * 100).toFixed(1) + "%" : "No"} frames were lost in the test.`
                    : "This computer had trouble in the test, so the lightest settings are used: 720p at 30 frames per second.";
  testing = false; busy(C("recommend"), false);
  await saveCapture({ codec: "h264", format: "mp4", encoder: r.encoder, fps: r.fps, height: r.height, quality, bitrate: 0, level: 0, preset: "", keyint: 2, audio_kbps: 192, recommended: { text, screen } });
  toast("Recommended settings applied");
});
on("status", s => { if (testing && (s.capture?.state === "off" || s.capture?.error)) { testing = false; busy(C("recommend"), false); C("recmsg").textContent = s.capture.error || "The test could not run. Details are in logs/recorder.log."; } });
on("modules", () => fillCapture());
