"use strict";
// Import: files and links to transcribe (a panel on top of the Library), and what is being transcribed.
let picked = [];
const MEDIA_EXT = ["mp4", "mkv", "mov", "avi", "webm", "mp3", "wav", "m4a", "flac", "ogg", "opus", "aac", "wma"];
function openImporter(on_ = true) { if (on_) { show("library"); closeViewer(); setMode("search"); } $("#importer").hidden = !on_; $("#importBtn").hidden = on_; if (on_) $("main").scrollTop = 0; }
$("#openImport").onclick = $("#importBtn").onclick = () => openImporter();
$("#importClose").onclick = () => { picked = []; $("#url").value = ""; renderPicked(); openImporter(false); };
function renderPicked() {
  const f = $("#files"); f.innerHTML = ""; f.hidden = !picked.length;
  picked.forEach((p, i) => { const r = el("div", "file"), n = el("span", null, baseName(p)); n.title = p; const x = el("button", "iconbtn"); x.append(icon("close")); x.setAttribute("aria-label", "Remove " + baseName(p));
    x.onclick = () => { picked.splice(i, 1); renderPicked(); }; r.append(n, x); f.append(r); });
  updateGo();
}
function updateGo() {
  const url = $("#url").value.trim(), n = picked.length; $("#urlOpts").hidden = !url;
  $("#go").disabled = !n && !url; $("#goHint").textContent = [n && `${n} file${n > 1 ? "s" : ""}`, url && "1 link"].filter(Boolean).join(" and ");
}
const addPicked = ps => { for (const p of ps) if (!picked.includes(p)) picked.push(p); renderPicked(); };
$("#browse").onclick = async () => {
  const r = await T.dialog.open({ multiple: true, filters: [{ name: "Video or audio", extensions: MEDIA_EXT }, { name: "All files", extensions: ["*"] }] });
  if (r) addPicked(Array.isArray(r) ? r : [r]);
};
$("#url").oninput = updateGo;
$("#url").onkeydown = e => { if (e.key === "Enter" && !$("#go").disabled) $("#go").click(); };
T.webview.getCurrentWebview().onDragDropEvent(e => {
  const t = e.payload.type; $("#dropAll").hidden = !(t === "over" || t === "enter");
  if (t !== "drop" || !e.payload.paths?.length) return;
  const media = e.payload.paths.filter(p => MEDIA_EXT.includes(p.split(".").pop().toLowerCase()));
  if (!media.length) return toast("Those are not video or audio files");
  openImporter(); addPicked(media);
});

const opts = () => ({ formats: SETTINGS.defaults?.formats || "both", speakers: $("#speakers").checked });
$("#speakers").onchange = () => saveDefaults({ speakers: $("#speakers").checked });
$("#model").onchange = () => setEngine({ model: $("#model").value });
$("#lang").onchange = () => setEngine({ language: $("#lang").value });
/// Language and model are one choice for the whole app: here, on Record and in Settings.
async function setEngine(values) {
  try { ENG = await api("/engine/settings", { values }); saved(); applyEngine(); if ("model" in values || "live_model" in values || "models_dir" in values) await refreshModelSelects(); else if ("language" in values) emit("models", MODELS); if (values.language === "hinglish") needHinglish(); } catch (e) { saved(e); }
}
function applyEngine() { if (!ENG) return; $("#lang").value = ENG.values.language || ""; $("#q_lang").value = ENG.values.language || ""; if (MODELS) fillModels($("#model"), ENG.values.model); }
async function addFiles(paths) {
  try { const bad = (await api("/add", { paths, ...opts() })).filter(x => x.error); if (bad.length) toast(bad.map(x => `${baseName(x.path)}: ${x.error}`).join(" · "), 5000); return !bad.length; }
  catch (e) { toast(/fetch/i.test(e.message) ? "The transcription engine is still starting. Try again in a moment" : e.message, 5000); return false; }
}
$("#go").onclick = async () => {
  const b = $("#go"), url = $("#url").value.trim(); busy(b, true, "Adding…"); let ok = true;
  if (picked.length) ok = await addFiles(picked);
  if (ok && url) try { await api("/url/import", { url, video: $("#urlVideo").checked, playlist: $("#urlPlaylist").checked, ...opts() }); } catch (e) { ok = false; toast(e.message, 5000); }
  busy(b, false); if (ok) $("#importClose").onclick(); else updateGo();
};
on("boot", st => { $("#speakers").checked = st.defaults?.speakers ?? true; renderPicked(); });
on("engine-open", async () => {
  try { ENG = await api("/engine/settings"); } catch {} await loadModels(); applyEngine(); emit("models", MODELS);
  api("/jobs").then(js => { js.forEach(j => { JOBS[j.id] = j; if (j.status === "done") gone.add(j.id); jobRow(j); }); emit("jobs"); }).catch(() => {}); checkParts();
});
on("models", applyEngine);

// ---------------- in progress ----------------
const JOBS = {}, rows = {}, gone = new Set(), notified = new Set();
const STATUS_LABEL = { queued: "Waiting", downloading: "Downloading", reading: "Reading the sound", diarizing: "Telling speakers apart", loading: "Loading the model", transcribing: "Transcribing", done: "Done", error: "Failed" };
const transcriptOf = j => j.out.replace(/\.(txt|srt)$/i, ".transcript.json");
function jobRow(j) {
  let r = rows[j.id];
  if (gone.has(j.id)) { r?.remove(); delete rows[j.id]; $("#jobsBox").hidden = !Object.keys(rows).length; return; }
  if (!r) {
    r = rows[j.id] = el("div", "job"); r.innerHTML = '<div class="top1"><span class="name"></span><span class="meta"></span><button class="small ghost"></button></div><div class="bar"><i></i></div><div class="say"></div>';
    $("#jobs").append(r); $("#jobsBox").hidden = false;
  }
  const err = j.status === "error"; r.className = "job " + j.status;
  $(".name", r).textContent = $(".name", r).title = j.name;
  $(".meta", r).textContent = err ? "" : j.status === "transcribing" ? `${Math.round((j.progress || 0) * 100)}%${j.eta ? ` · about ${fmtDur(j.eta)} left` : ""}` : STATUS_LABEL[j.status] || j.status;
  $(".bar", r).hidden = err; $(".bar>i", r).style.transform = `scaleX(${j.progress || 0})`;
  if (err || !r._line) $(".say", r).textContent = err ? j.msg : ""; $(".say", r).hidden = !err && !r._line;
  const b = $("button", r); b.textContent = err ? "Dismiss" : "Cancel"; b.onclick = () => { if (err) { gone.add(j.id); jobRow(j); } else api("/cancel", { id: j.id }); };
}
on("job", ev => {
  const j = ev.job; JOBS[j.id] = j;
  if (j.status === "done") { gone.add(j.id); if (page === "library" && $("#viewer").hidden) loadLibrary();
    if (!notified.has(j.id) && j.elapsed != null) { notified.add(j.id); notify("Transcript ready", j.name); } }
  jobRow(j); emit("jobs");
});
on("line", ev => { const r = rows[ev.id]; if (!r) return; r._line = true; const s = $(".say", r); s.hidden = false; s.textContent = ev.line; });

// ---------------- a recording that a crash cut off ----------------
on("status", s => { $("#recov").hidden = !s.recovered || page === "settings"; label($("#recovName"), baseName(s.recovered)); });
$("#recovNo").onclick = () => invoke("recovered_seen");
$("#recovOpen").onclick = () => run("open_folder", { path: status.recovered });
$("#recovGo").onclick = async () => { if (await addFiles([status.recovered])) { invoke("recovered_seen"); show("library"); } };
