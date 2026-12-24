"use strict";
// Settings → Watch folders: on or off for all, pause or remove one, transcribe what is already there, add.
async function loadWatch() {
  let st; try { st = await api("/watch/state"); } catch { return; }
  $("#wActive").checked = st.active;
  const box = $("#watchList"); box.innerHTML = "";
  if (!st.folders.length) return box.append(el("div", "meta", "None yet. Add one below, for example where your phone or another recorder saves its files."));
  st.folders.forEach(w => {
    const r = el("div", "folder" + (w.paused || !st.active ? " paused" : "")), info = el("div", "info"), n = el("div", "name", baseName(w.folder) || w.folder), s = w.settings || {}; n.title = w.folder;
    info.append(n, el("div", "meta", !w.exists ? "This folder is missing" : [LANGS.find(l => l[0] === (s.language || ""))?.[1] || s.language, s.model || "default model", w.untranscribed ? `${w.untranscribed} not transcribed` : "all transcribed"].join(" · ")));
    r.append(info);
    if (w.exists && w.untranscribed) { const b = el("button", "small", "Transcribe them"); b.onclick = async () => { busy(b, true, "Adding…"); try { await api("/watch/scan", { folder: w.folder }); show("library"); } catch (e) { toast(e.message); } busy(b, false); }; r.append(b); }
    const rm = el("button", "iconbtn"); rm.append(icon("trash")); rm.setAttribute("aria-label", "Stop watching " + baseName(w.folder));
    rm.onclick = async () => { if (!await confirmBox("Stop watching this folder?", "The files and transcripts in it stay.", "Stop watching")) return; await api("/watch/remove", { folder: w.folder }).catch(e => toast(e.message)); loadWatch(); };
    const sw = el("label", "switch"), i = el("input"); i.type = "checkbox"; i.setAttribute("role", "switch"); i.setAttribute("aria-label", "Watch " + baseName(w.folder)); i.checked = !w.paused; sw.append(i, el("i"));
    i.onchange = async () => { await api("/watch/pause", { folder: w.folder, paused: !i.checked }).catch(e => toast(e.message)); loadWatch(); };
    r.append(rm, sw); box.append(r);
  });
}
async function setWatching(on_) { if (on_) await setModule("watch", { enabled: true }); try { await api("/watch/active", { on: on_ }); saved(); } catch (e) { saved(e); } }
$("#wActive").onchange = async () => { await setWatching($("#wActive").checked); loadWatch(); };
$("#addWatch").onclick = async () => {
  const folder = await T.dialog.open({ directory: true }); if (!folder) return;
  try { await api("/watch/add", { folder, existing: $("#w_existing").checked, model: $("#w_model").value, language: $("#w_lang").value, speakers: $("#w_speakers").checked, batched: !$("#w_speakers").checked, formats: "both" });
    await setWatching(true); loadWatch(); } catch (e) { toast(e.message, 3500); }
};
on("stab:watch", async () => { await loadModels(); fillModels($("#w_model"), $("#w_model").value || MODELS.default); loadWatch(); });
setInterval(() => { if (page === "settings" && !$("#st-watch").hidden && !document.hidden) loadWatch(); }, 15000);
