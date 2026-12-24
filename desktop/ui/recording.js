"use strict";
// Settings → Recording: files, picture, the settings that suit this computer, and OBS as the alternative.
const C = id => $("#c_" + id);
const PRESETS = { nvenc: [["", "Automatic"], ["p2", "Fast"], ["p5", "Balanced"], ["p7", "Best quality, slowest"]], x264: [["", "Automatic"], ["ultrafast", "Lightest on the processor"], ["veryfast", "Balanced"], ["fast", "Better quality, heavier"]] };
let testing = false;
on("stab:recording", async () => {
  await loadInfo(); try { DEVICES = await invoke("recorder_devices"); } catch {}
  fillRecording(); if (INFO.available && cap().via !== "obs") run("capture_prepare");   // asks the graphics card what it can do
});
on("page", p => { if (p !== "settings") invoke("capture_release").catch(() => {}); });
on("stab", id => { if (id !== "recording" && !testing) invoke("capture_release").catch(() => {}); });

function fillRecording() {
  if (page !== "settings" || $("#st-recording").hidden) return;
  const c = cap(), r = recCfg(), h = HELLO || {}, cam = c.camera || {}, a = SETTINGS.agent || {}, obs = c.via === "obs";
  const set = (e, v) => { if (e !== document.activeElement) e.value = v; };   // don't overwrite typing
  set($("#r_folder"), r.folder || DEVICES.default_folder || ""); set(C("name"), c.name || "Meeting {date} {time}"); set($("#r_others"), r.others_name || "");
  $("#r_auto").checked = r.auto_transcribe !== false; $("#s_keep_tracks").checked = a.keep_tracks !== false;
  $("#videoSet").hidden = $("#recBox").hidden = obs || !INFO.available; C("obs").checked = obs; $$(".obsf").forEach(x => x.hidden = !obs); if (obs) $("#obsBox").open = true;
  set($("#s_obs_host"), a.obs_host || "localhost"); set($("#s_obs_port"), a.obs_port || 4455); set($("#s_obs_password"), SETTINGS.obs_password || "");
  C("quality").value = c.quality || "high"; C("fps").value = c.fps || 30; C("height").value = c.height || 0; C("format").value = c.format || "mp4"; C("cursor").checked = c.cursor !== false;
  C("corner").value = cam.corner || "br"; C("camsize").value = cam.size || 20;
  const x11 = h.platform === "x11"; C("x11").hidden = !x11;
  if (x11) { const w = c.source === "window"; opt(C("x11pick"), (w ? h.windows : h.screens) || [], w ? c.x11_window : c.x11_screen); }
  const enc = h.encoders || [], codecs = [["h264", "H.264", "Plays everywhere"], ["hevc", "HEVC", "Smaller files"], ["av1", "AV1", "Smallest files"]].filter(([k]) => k === "h264" || !h.encoders || enc.some(e => e.codec === k));
  opt(C("codec"), codecs, c.codec || "h264");
  opt(C("encoder"), [["auto", "Automatic"], ...enc.filter(e => e.codec === (c.codec || "h264")).map(e => [e.family, e.label])], c.encoder || "auto");
  opt(C("preset"), PRESETS[c.encoder] || [["", "Automatic"]], c.preset || "");
  set(C("bitrate"), c.bitrate || ""); set(C("level"), c.level || ""); set(C("keyint"), c.keyint || 2); C("audio_kbps").value = c.audio_kbps || 192;
  renderRecommended();
}

// ---------------- recommended settings: the button is there only when it would change something ----------------
const FIT = ["codec", "format", "encoder", "fps", "height", "quality", "bitrate", "level", "preset", "keyint", "audio_kbps"];
function recommendedSet() {
  const r = cap().recommended; if (!r) return null; if (r.set) return r.set;
  // tested with 2.3, which kept only the sentence
  const fps = +(/(\d+) frames per/.exec(r.text)?.[1] || 30), h = +(/, (\d+)p,/.exec(r.text)?.[1] || 0);
  return { codec: "h264", format: "mp4", fps, height: h, bitrate: 0, level: 0 };
}
async function renderRecommended() {
  if (testing) return;
  const c = cap(), set = recommendedSet(), same = set && FIT.every(k => set[k] === undefined || (c[k] ?? "") === set[k]);
  const s = await invoke("capture_space", { height: +c.height || c.recommended?.screen || 1080, fps: +c.fps || 30, quality: c.quality || "high" }).catch(() => null);
  const room = s ? `About ${s.gb_per_hour.toFixed(1)} GB an hour, room for ${Math.floor(s.hours)} hours.` : "";
  C("rectitle").textContent = !set ? "Find the best settings for this computer" : same ? "These settings suit this computer" : "Your settings differ from the recommended ones";
  C("recmsg").textContent = !set ? "A test of up to half a minute. Nothing on your screen is recorded." : same ? room : `Recommended: ${[set.height ? set.height + "p" : "full size", set.fps + " fps", (set.format || "mp4").toUpperCase()].join(", ")}. ${room}`;
  C("recommend").hidden = !!same; C("recommend").textContent = set ? "Use recommended" : "Run the test"; C("recommend").className = set ? "" : "primary"; $("#retestRow").hidden = !set;
}
async function testComputer() {
  if (testing) return; if (recording()) return toast("Stop the recording first");
  testing = true; C("rectitle").textContent = "Testing this computer…"; C("recmsg").textContent = "Up to half a minute. Nothing on your screen is recorded."; C("recommend").hidden = true; C("retest").disabled = true;
  $("main").scrollTop = 0;
  try { await invoke("capture_recommend", { motion: false }); } catch (e) { endTest(); toast(String(e), 5000); }
}
function endTest() { testing = false; C("retest").disabled = false; renderRecommended(); }
C("recommend").onclick = () => { const s = recommendedSet(); s ? saveCapture(s) : testComputer(); };
C("retest").onclick = testComputer;
T.event.listen("capture_recommended", async ({ payload: r }) => {
  const screen = Math.max(...(r.tests || []).map(t => t.height), 720), size = r.height || screen; let quality = "high";
  const s = await invoke("capture_space", { height: size, fps: r.fps, quality }).catch(() => null); if (s && s.hours < 3) quality = "small";
  const set = { codec: "h264", format: "mp4", encoder: r.encoder, fps: r.fps, height: r.height, quality, bitrate: 0, level: 0, preset: "", keyint: 2, audio_kbps: 192 };
  testing = false; C("retest").disabled = false; await saveCapture({ ...set, recommended: { set, screen } });
  if (!r.ok) toast("This computer had trouble in the test, so the lightest settings are used", 5000);
});
on("status", s => { if (testing && (s.capture?.state === "off" || s.capture?.error)) { endTest(); toast(s.capture.error || "The test could not run. Details are in the logs", 5000); } });

// ---------------- saving ----------------
async function saveCapture(patch) { await setModule("capture", patch); fillRecording(); }
const num = (id, lo, hi, empty) => { const v = +C(id).value; return !C(id).value ? empty : Math.min(hi, Math.max(lo, Math.round(v))); };
[["quality", String], ["fps", Number], ["height", Number], ["format", String], ["encoder", String], ["preset", String], ["audio_kbps", Number]].forEach(([k, f]) => C(k).onchange = () => saveCapture({ [k]: f(C(k).value), ...(k === "encoder" ? { preset: "" } : {}) }));
C("codec").onchange = () => saveCapture({ codec: C("codec").value, encoder: "auto", preset: "" });
C("cursor").onchange = () => saveCapture({ cursor: C("cursor").checked });
C("x11pick").onchange = () => saveCapture({ [cap().source === "window" ? "x11_window" : "x11_screen"]: C("x11pick").value });
C("bitrate").onchange = () => saveCapture({ bitrate: num("bitrate", 500, 200000, 0) });
C("level").onchange = () => saveCapture({ level: num("level", 1, 51, 0) });
C("keyint").onchange = () => saveCapture({ keyint: num("keyint", 1, 10, 2) });
C("name").onchange = () => saveCapture({ name: C("name").value.trim() });
["corner", "camsize"].forEach(id => C(id).onchange = async () => {   // also while recording
  const camera = { device: "", ...(cap().camera || {}), corner: C("corner").value, size: +C("camsize").value };
  await run("capture_camera", { camera }); MODULES.capture = { ...cap(), camera }; saved();
});
C("obs").onchange = () => saveCapture({ via: C("obs").checked ? "obs" : "bolo", ...(C("obs").checked && cap().source === "none" ? { source: "screen" } : {}) });
const saveFolder = v => setModule("recorder", { folder: v === DEVICES.default_folder ? "" : v }).then(fillRecording);
$("#r_folder").onchange = () => saveFolder($("#r_folder").value.trim());
$("#r_pick").onclick = async () => { const d = await T.dialog.open({ directory: true }); if (d) { $("#r_folder").value = d; saveFolder(d); } };
$("#r_auto").onchange = () => setModule("recorder", { auto_transcribe: $("#r_auto").checked });
$("#r_others").onchange = () => setModule("recorder", { others_name: $("#r_others").value.trim() });
const saveAgent = patch => saveSettings({ agent: { ...(SETTINGS.agent || {}), ...patch } });
$("#s_keep_tracks").onchange = () => saveAgent({ keep_tracks: $("#s_keep_tracks").checked });
$("#s_obs_host").onchange = () => saveAgent({ obs_host: $("#s_obs_host").value.trim() || "localhost" });
$("#s_obs_port").onchange = () => saveAgent({ obs_port: +$("#s_obs_port").value || 4455 });
$("#s_obs_password").onchange = () => saveSettings({ obs_password: $("#s_obs_password").value });
on("modules", fillRecording);
