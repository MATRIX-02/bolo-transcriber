"use strict";
// Meetings · Any app: mic ("You") + computer sound ("Others"). With OBS (default) it works like the Discord
// module: Start session -> live transcript; recording follows OBS; tracks are saved next to the OBS video.
const R = id => $("#r_" + id);
let recState = "off";
const useObs = () => MODULES.recorder?.use_obs !== false;

on("status", s => {
  const r = s.recorder || {}, o = s.obs || {}, cfg = MODULES.recorder || {};
  recState = r.state || "off";
  const on_ = recState !== "off", writing = recState === "recording" || recState === "paused", saving = recState === "saving";
  const obsMode = on_ ? r.session : useObs(), own = obsMode && (on_ ? o.state === "builtin" : builtin());   // own: Bolo records the screen, not OBS
  const btn = $("#rBtn");
  label(btn, !on_ ? (obsMode ? "Start session" : "Start recording") : obsMode ? "End session" : "Stop recording");
  btn.className = on_ ? "big danger" : "primary big";
  $("#rTitle").textContent = writing ? `● Recording ${clock(r.elapsed)}${recState === "paused" ? " (paused)" : ""}`
    : saving ? "Saving the recording…" : on_ ? "Session running" : obsMode ? "No session" : "Not recording";
  const sub = $("#rSub");
  sub.textContent = writing ? (own ? "The screen, your mic and the computer sound are being saved. Press Stop below to finish and transcribe."
    : obsMode ? "OBS is recording the screen; your mic and the computer sound are saved next to its video. Stop recording in OBS to transcribe."
                                       : "Recording your mic and the computer sound. Stop when the call ends; the transcript starts on its own.")
    : saving ? "Writing the tracks and queuing the transcript."
    : on_ ? own ? "Live transcript is on. Press Record below to save the screen, your mic and the others." : (o.state === "connected" ? "Live transcript is on. Start recording in OBS to save the screen, your mic and the others."
                                     : "Live transcript is on. Waiting for OBS - " + (o.error || "start OBS and turn on its WebSocket server") + ".")
    : r.error ? r.error
    : obsMode ? "Start a session, then record in OBS like with the Discord module. Your mic and your computer's sound are saved as separate tracks next to the video, so the transcript knows which lines are yours. Works with Zoom, Meet, Teams, a browser call - any app."
    : "Records your microphone and everything your computer plays as two tracks, without video. Works with any call app.";
  sub.classList.toggle("bad", !on_ && !!r.error);

  $("#rYouName").textContent = cfg.you_name || SETTINGS.my_name || "You";
  $("#rOthersName").textContent = cfg.others_name || "Others";
  $("#rMic").textContent = on_ ? r.mic : cfg.mic || "Default microphone";
  $("#rSpk").textContent = on_ ? r.speaker : "Default speakers / headphones";
  $("#rYouLvl").style.transform = `scaleX(${on_ ? r.you : 0})`;
  $("#rOthersLvl").style.transform = `scaleX(${on_ ? r.others : 0})`;
  $("#rYou").classList.toggle("talking", on_ && r.you_talking);
  $("#rOthers").classList.toggle("talking", on_ && r.others_talking);

  $("#rObsCard").hidden = !obsMode || own; $("#rFileCard").hidden = obsMode && !own;
  if (obsMode && !own) {
    const v = $("#rObs");
    v.textContent = !on_ ? "Connects on Start session" : o.recording ? (o.paused ? "Paused" : "● Recording") : o.state === "connected" ? "Connected" : o.state === "connecting" ? "Connecting…" : "Not connected";
    v.className = "v " + (!on_ ? "" : o.recording ? "rec" : o.state === "connected" ? "ok" : "bad");
    $("#rObsSub").textContent = !on_ ? "Setup → OBS connection" : o.recording ? clock(r.elapsed) : o.state === "connected" ? "Waiting for you to start recording" : (o.error || "Start OBS and turn on its WebSocket server");
  } else {
    const f = r.file || cfg.folder || DEVICES.default_folder || "Videos/Bolo";
    $("#rFile").textContent = f.split(/[\\/]/).pop(); $("#rFile").title = f;
  }
  $("#rLiveMeta").textContent = writing ? clock(r.elapsed) : on_ ? "live" : "";
});

$("#rBtn").onclick = async () => {
  const b = $("#rBtn"); b.disabled = true;
  try {
    if (recState !== "off") { await invoke("recorder_stop"); if (recState === "recording" || recState === "paused") toast("Saving the recording…"); }
    else { rLineCount = 0; $("#rLines").innerHTML = '<div class="empty">Listening… lines appear a second or two after someone finishes a sentence.</div>'; await invoke("recorder_start"); }
  } catch (e) { toast(String(e), 5000); }
  finally { b.disabled = false; }
};

$("#rOpen").onclick = e => {
  e.preventDefault();
  invoke("open_folder", { path: status.recorder?.file || MODULES.recorder?.folder || DEVICES.default_folder || "" }).catch(err => toast(String(err)));
};

// ---------------- live lines ----------------
let rLineCount = 0;
on("live", ev => {
  if (ev.source !== "recorder") return;
  const box = $("#rLines"); if (!rLineCount) box.innerHTML = ""; rLineCount++;
  const scroller = box.parentElement, stick = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8;
  const last = box.lastElementChild, cont = last && last._spk === ev.speaker;
  const r = el("div", "lline" + (cont ? " cont" : "")); r._spk = ev.speaker;
  r.append(el("span", "t", clock(ev.start)), chip(ev.speaker), el("span", null, ev.text)); box.append(r);
  if (stick) scroller.scrollTop = scroller.scrollHeight;
});

// ---------------- setup ----------------
let DEVICES = {};
async function fillRecorderSetup() {
  const cfg = MODULES.recorder || {}, a = SETTINGS.agent || {};
  try { DEVICES = await invoke("recorder_devices"); } catch { DEVICES = {}; }
  const sel = R("mic"); sel.innerHTML = "";
  const def = el("option", null, "System default" + (DEVICES.default_mic ? ` (${DEVICES.default_mic})` : "")); def.value = ""; sel.append(def);
  [...new Set([...(DEVICES.mics || []), ...(cfg.mic ? [cfg.mic] : [])])].forEach(m => { const o = el("option", null, m); o.value = m; sel.append(o); });
  sel.value = cfg.mic || "";
  R("folder").value = cfg.folder || ""; R("folder").placeholder = DEVICES.default_folder || "";
  R("you").value = cfg.you_name || ""; R("others").value = cfg.others_name || "";
  R("auto").checked = cfg.auto_transcribe !== false;
  R("obs").checked = cfg.use_obs !== false;
  R("obs_host").value = a.obs_host || "localhost"; R("obs_port").value = a.obs_port || 4455; R("obs_password").value = SETTINGS.obs_password || "";
  showObsFields();
  $("#rSetMsg").textContent = "";
  emit("status", status);
}
function showObsFields() { $("#rObsFields").hidden = !R("obs").checked || builtin(); }
R("obs").onchange = showObsFields;
R("pick").onclick = async e => { e.preventDefault(); const d = await T.dialog.open({ directory: true }); if (d) R("folder").value = d; };
$("#rSetSave").onclick = async () => {
  try {
    const a = SETTINGS.agent || {};
    const out = { ...SETTINGS, obs_password: R("obs_password").value,
      agent: { ...a, obs_host: R("obs_host").value.trim() || "localhost", obs_port: +R("obs_port").value || 4455 } };
    await invoke("save_settings", { settings: out }); SETTINGS = out;
    await setModule("recorder", { mic: R("mic").value, folder: R("folder").value.trim(), you_name: R("you").value.trim(),
                                  others_name: R("others").value.trim(), auto_transcribe: R("auto").checked, use_obs: R("obs").checked });
    $("#rSetMsg").textContent = recState !== "off" ? "Saved - the microphone, names and mode apply to the next session" : "Saved ✓";
    emit("status", status);
  } catch (e) { $("#rSetMsg").textContent = "Save failed: " + e; }
};
on("page:recorder", fillRecorderSetup);
on("modules", () => emit("status", status));
