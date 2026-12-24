"use strict";
// Transcribe page: pick files or a link, options, and the jobs list.
let picked = [];
const MEDIA_EXT = ["mp4", "mkv", "mov", "avi", "webm", "mp3", "wav", "m4a", "flac", "ogg", "opus", "aac", "wma"];
function renderPicked() {
  const f = $("#files"); f.innerHTML = "";
  picked.forEach((p, i) => { const r = el("div", "file"); r.append(el("span", null, p));
    const x = el("button", null, "✕"); x.title = "Remove"; x.onclick = () => { picked.splice(i, 1); renderPicked(); }; r.append(x); f.append(r); });
  updateGo();
}
function updateGo() {
  const url = $("#url").value.trim();
  $("#go").disabled = !picked.length && !url;
  $("#goHint").textContent = picked.length && url ? `${picked.length} file(s) + 1 link` : picked.length ? `${picked.length} file(s)` : url ? "1 link" : "";
}
const addPicked = ps => { for (const p of ps) if (!picked.includes(p)) picked.push(p); renderPicked(); };
$("#browse").onclick = async () => {
  const r = await T.dialog.open({ multiple: true, filters: [{ name: "Video or audio", extensions: MEDIA_EXT }, { name: "All files", extensions: ["*"] }] });
  if (r) addPicked(Array.isArray(r) ? r : [r]);
};
$("#url").oninput = updateGo;
$("#url").onkeydown = e => { if (e.key === "Enter" && !$("#go").disabled) $("#go").click(); };
T.webview.getCurrentWebview().onDragDropEvent(e => {
  const d = $("#drop"), t = e.payload.type;
  if (t === "over" || t === "enter") d.classList.add("over");
  else { d.classList.remove("over");
    if (t === "drop" && e.payload.paths?.length) {
      const media = e.payload.paths.filter(p => MEDIA_EXT.includes(p.split(".").pop().toLowerCase()));
      if (!media.length) return toast("Those aren't video or audio files");
      show("transcribe"); addPicked(media);
    } }
});
const opts = () => ({ model: $("#model").value, language: $("#lang").value, formats: $("#formats").value,
  speakers: $("#speakers").checked, batched: $("#batched").checked && !$("#speakers").checked });
// model + language are the engine defaults (same as Settings → Transcription); the rest are page defaults
$("#model").onchange = $("#lang").onchange = () => api("/engine/settings", { values: { model: $("#model").value, language: $("#lang").value } }).catch(() => {});
["formats", "speakers", "batched"].forEach(id => $("#" + id).addEventListener("change", () => invoke("save_defaults", { defaults: opts() }).catch(() => {})));
$("#go").onclick = async () => {
  const b = $("#go"); busy(b, true, "Adding…");
  try {
    if (picked.length) {
      const r = await api("/add", { paths: picked, ...opts() });
      const bad = r.filter(x => x.error); if (bad.length) toast(bad.map(x => `${x.path.split(/[\\/]/).pop()}: ${x.error}`).join(" · "), 5000);
      picked = []; renderPicked();
    }
    const url = $("#url").value.trim();
    if (url) { await api("/url/import", { url, video: $("#urlVideo").checked, playlist: $("#urlPlaylist").checked, ...opts() }); $("#url").value = ""; }
  } catch (e) { toast(e.message.includes("fetch") ? "Engine not reachable - is it still starting?" : e.message, 5000); }
  busy(b, false); updateGo();
};

on("boot", async st => {
  const d = st.defaults || {};
  $("#formats").value = d.formats || "both"; $("#speakers").checked = d.speakers ?? true; $("#batched").checked = d.batched ?? true;
  renderPicked();
});
on("engine-open", async () => {
  let eng = {}; try { eng = (await api("/engine/settings")).values; } catch {}
  await loadModels();
  fillModels($("#model"), eng.model); fillLangs($("#lang"), eng.language);
  api("/jobs").then(js => js.forEach(jobCard)).catch(() => {});
});
on("models", () => fillModels($("#model"), $("#model").value));

// ---------------- jobs ----------------
const cards = {};
const notified = new Set();
const STATUS_LABEL = { queued: "Queued", downloading: "Downloading", reading: "Reading", diarizing: "Finding speakers", loading: "Loading model", transcribing: "Transcribing", done: "Done", error: "Failed" };
function jobCard(j) {
  let c = cards[j.id];
  if (!c) {
    $("#jobs .empty")?.remove();
    c = el("div", "card job");
    c.innerHTML = `<div class="top"><span class="name"></span><span class="pill"></span></div><div class="bar"><i></i></div>
      <div class="top"><span class="meta msg"></span><span class="meta"><span class="time"></span> <b class="pct"></b></span></div>
      <div class="row act"></div><div class="log" hidden></div>`;
    $("#jobs").prepend(c); cards[j.id] = c;
  }
  c.className = "card job " + j.status;
  $(".name", c).textContent = j.name; $(".pill", c).textContent = STATUS_LABEL[j.status] || j.status;
  const n = Object.keys(cards).length; $("#jobCount").textContent = n + " job" + (n > 1 ? "s" : "");
  $(".pct", c).textContent = j.status === "queued" ? "" : Math.round((j.progress || 0) * 100) + "%";
  $(".bar>i", c).style.transform = `scaleX(${j.progress || 0})`;
  $(".msg", c).textContent = j.msg || "";
  $(".time", c).textContent = j.status === "transcribing" ? `${fmtDur(j.elapsed)} elapsed · ~${fmtDur(j.eta)} left ·` : j.status === "done" && j.elapsed ? `took ${fmtDur(j.elapsed)} ·` : "";
  const act = $(".act", c); act.innerHTML = "";
  const btn = (t, f, cls) => { const b = el("button", cls, t); b.onclick = f; act.append(b); };
  if (j.status === "done" && j.out) {
    const tj = j.out.replace(/\.(txt|srt)$/i, ".transcript.json");
    btn("Open in viewer", () => openViewer(tj), "primary");
    btn("Open .txt", () => api("/open", { path: j.out }));
    btn("Show in folder", () => api("/reveal", { path: j.out }));
    if (!notified.has(j.id) && j.elapsed != null) { notified.add(j.id); notify("Transcript ready", j.name); }
  } else if (j.status !== "error" && j.status !== "done") btn("Cancel", () => api("/cancel", { id: j.id }));
}
function jobLine(ev) {
  const l = cards[ev.id] && $(".log", cards[ev.id]); if (!l) return; l.hidden = false;
  const stick = l.scrollTop + l.clientHeight >= l.scrollHeight - 4; l.textContent += ev.line + "\n"; if (stick) l.scrollTop = l.scrollHeight;
}
on("job", ev => jobCard(ev.job));
on("status", s => { $("#recov").hidden = !s.recovered; label($("#recovName"), s.recovered ? s.recovered.split(/[\\/]/).pop() : ""); });
$("#recovNo").onclick = () => invoke("recovered_seen");
$("#recovOpen").onclick = () => invoke("open_folder", { path: status.recovered }).catch(e => toast(String(e)));
$("#recovGo").onclick = async () => {
  try { const r = await api("/add", { paths: [status.recovered], ...opts() }); const bad = r.find(x => x.error); if (bad) return toast(bad.error, 5000); invoke("recovered_seen"); }
  catch (e) { toast("Not added: " + e.message, 5000); }
};
on("line", jobLine);
