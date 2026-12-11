"use strict";
// Meetings · Any app: record mic ("You") + computer sound ("Others"), live transcript, setup.
const R = id => $("#r_" + id);
let recState = "off";

on("status", s => {
  const r = s.recorder || {}, rec = r.state === "recording", saving = r.state === "saving";
  recState = r.state;
  const btn = $("#rBtn");
  btn.textContent = rec ? "Stop recording" : saving ? "Saving…" : "Start recording";
  btn.className = rec ? "big danger" : "primary big";
  btn.disabled = saving;
  $("#rTitle").textContent = rec ? `● Recording ${clock(r.elapsed)}` : saving ? "Saving the recording…" : "Not recording";
  $("#rSub").textContent = rec ? "Recording your microphone and your computer's sound. Stop when the call ends; the transcript starts on its own."
    : saving ? "Writing the tracks and queuing the transcript."
    : r.error ? r.error
    : "Records your microphone and everything your computer plays, as two tracks. Works with Zoom, Meet, Teams, Discord, a browser call - any app.";
  $("#rSub").classList.toggle("bad", !rec && !saving && !!r.error);
  const cfg = MODULES.recorder || {};
  $("#rYouName").textContent = cfg.you_name || SETTINGS.my_name || "You";
  $("#rOthersName").textContent = cfg.others_name || "Others";
  $("#rMic").textContent = rec ? r.mic : cfg.mic || "Default microphone";
  $("#rSpk").textContent = rec ? r.speaker : "Default speakers / headphones";
  $("#rYouLvl").style.transform = `scaleX(${rec ? r.you : 0})`;
  $("#rOthersLvl").style.transform = `scaleX(${rec ? r.others : 0})`;
  $("#rYou").classList.toggle("talking", rec && r.you_talking);
  $("#rOthers").classList.toggle("talking", rec && r.others_talking);
  $("#rFile").textContent = r.file ? r.file.split(/[\\/]/).pop() : (cfg.folder || "Videos\\Bolo").split(/[\\/]/).slice(-2).join("\\");
  $("#rFile").title = r.file || cfg.folder || "";
  $("#rLiveMeta").textContent = rec ? clock(r.elapsed) : "";
});

$("#rBtn").onclick = async () => {
  const b = $("#rBtn"); b.disabled = true;
  try {
    if (recState === "recording") { await invoke("recorder_stop"); toast("Saving the recording…"); }
    else { rLineCount = 0; $("#rLines").innerHTML = '<div class="empty">Listening… lines appear a second or two after someone finishes a sentence.</div>'; await invoke("recorder_start"); }
  } catch (e) { toast(String(e), 5000); }
  finally { b.disabled = recState === "saving"; }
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
  const cfg = MODULES.recorder || {};
  try { DEVICES = await invoke("recorder_devices"); } catch { DEVICES = {}; }
  const sel = R("mic"); sel.innerHTML = "";
  const def = el("option", null, "Windows default" + (DEVICES.default_mic ? ` (${DEVICES.default_mic})` : "")); def.value = ""; sel.append(def);
  const mics = [...new Set([...(DEVICES.mics || []), ...(cfg.mic ? [cfg.mic] : [])])];
  mics.forEach(m => { const o = el("option", null, m); o.value = m; sel.append(o); });
  sel.value = cfg.mic || "";
  R("folder").value = cfg.folder || ""; R("folder").placeholder = DEVICES.default_folder || "";
  R("you").value = cfg.you_name || ""; R("others").value = cfg.others_name || "";
  R("auto").checked = cfg.auto_transcribe !== false;
  $("#rSetMsg").textContent = "";
}
R("pick").onclick = async e => { e.preventDefault(); const d = await T.dialog.open({ directory: true }); if (d) R("folder").value = d; };
$("#rSetSave").onclick = async () => {
  try {
    await setModule("recorder", { mic: R("mic").value, folder: R("folder").value.trim(), you_name: R("you").value.trim(),
                                  others_name: R("others").value.trim(), auto_transcribe: R("auto").checked });
    $("#rSetMsg").textContent = recState === "recording" ? "Saved - the microphone and folder apply to the next recording" : "Saved";
    emit("status", status);
  } catch (e) { $("#rSetMsg").textContent = String(e); }
};
on("page:recorder", fillRecorderSetup);
