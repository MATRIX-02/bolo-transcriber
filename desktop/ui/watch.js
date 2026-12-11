"use strict";
// Watch folders: global on/off, per-folder pause, add/scan/remove.
async function loadWatch() {
  let st; try { st = await api("/watch/state"); } catch { return; }
  $("#wActive").checked = st.active;
  const n = st.folders.length, live = st.folders.filter(f => !f.paused && f.exists).length;
  $("#wTitle").textContent = st.active ? `Watching ${live} folder${live === 1 ? "" : "s"}` : "Watching is off";
  $("#wSub").textContent = st.active ? "New videos and audio in these folders are transcribed automatically." : "Turn it on to transcribe new files in these folders automatically.";
  $("#wCount").textContent = n ? `${n} folder${n === 1 ? "" : "s"}` : "";
  $("#watchPip").hidden = !(st.active && live);
  const box = $("#watchList"); box.innerHTML = "";
  if (!n) { box.append(el("div", "empty", "No folders yet - add one below.")); return; }
  st.folders.forEach(w => {
    const r = el("div", "card folder" + (w.paused || !st.active ? " paused" : ""));
    const info = el("div", "info"); info.append(el("div", "path", w.folder));
    const s = w.settings || {}, tags = el("div", "tags");
    [s.model || "default model", (LANGS.find(l => l[0] === (s.language || ""))?.[1]) || s.language, s.speakers ? "speakers" : null,
     !w.exists ? "⚠ folder missing" : w.untranscribed ? `${w.untranscribed} without transcript` : "all transcribed"]
      .filter(Boolean).forEach(t => tags.append(el("span", "tag", t)));
    info.append(tags);
    const pz = el("label", "switch small"); pz.title = w.paused ? "Paused - click to resume" : "Watching - click to pause";
    const pi = el("input"); pi.type = "checkbox"; pi.checked = !w.paused; pz.append(pi, el("i"));
    pi.onchange = async () => { await api("/watch/pause", { folder: w.folder, paused: !pi.checked }).catch(e => toast(e.message)); loadWatch(); };
    const sc = el("button", null, "Transcribe missing now"); sc.disabled = !w.exists || !w.untranscribed;
    sc.onclick = async () => { const x = await api("/watch/scan", { folder: w.folder }).catch(e => ({ error: e.message }));
      toast(x.error || (x.queued ? `Queued ${x.queued} file(s) - see Transcribe` : "Everything already has a transcript")); loadWatch(); };
    const op = el("button", null, "Open"); op.onclick = () => api("/open", { path: w.folder });
    const rm = el("button", "ghost", "Remove"); rm.onclick = async () => { if (!confirm(`Stop watching ${w.folder}? Files are not deleted.`)) return;
      await api("/watch/remove", { folder: w.folder }); loadWatch(); };
    r.append(pz, info, sc, op, rm); box.append(r);
  });
}
$("#wActive").onchange = async () => { await api("/watch/active", { on: $("#wActive").checked }).catch(e => toast(e.message)); loadWatch(); };
$("#addWatch").onclick = async () => {
  const folder = await T.dialog.open({ directory: true }); if (!folder) return;
  try { await api("/watch/add", { folder, existing: $("#w_existing").checked, model: $("#w_model").value, language: $("#w_lang").value,
      speakers: $("#w_speakers").checked, batched: !$("#w_speakers").checked, formats: "both" });
    if (!$("#wActive").checked) { await api("/watch/active", { on: true }); toast("Folder added - watching turned on"); }
    loadWatch(); } catch (e) { toast(e.message, 3500); }
};
on("page:watch", async () => { await loadModels(); fillModels($("#w_model"), $("#w_model").value || MODELS.default); loadWatch(); });
on("engine-open", loadWatch);
setInterval(() => { if (page === "watch") loadWatch(); }, 15000);
