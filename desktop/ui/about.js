"use strict";
// About: version and a live "what works" checklist (engine checks + app-side checks).
async function loadAbout() {
  const box = $("#aboutChecks"); box.innerHTML = ""; box.append(el("div", "meta", "Checking…"));
  let r = null; try { r = await api("/about/checks"); } catch {}
  box.innerHTML = "";
  const rows = r ? [...r.checks] : [{ title: "Engine", status: "error", detail: "Not reachable", fix: "Settings → General → Restart engine, then open the logs" }];
  // app-side checks
  rows.push({ title: "Engine connection", status: status.engine?.state === "running" ? "ok" : "error", detail: status.engine?.state === "running" ? ENGINE : status.engine?.error || "starting", help: "engine" });
  if (MODULES.discord?.enabled) {
    const tok = !!SETTINGS.bot_token, ids = (SETTINGS.owner_ids || []).length;
    rows.push({ title: "Discord bot setup", status: tok && ids ? "ok" : "error", detail: tok && ids ? `token set · ${ids} user ID(s)` : "missing " + [!tok && "bot token", !ids && "your user ID"].filter(Boolean).join(" and "),
      fix: tok && ids ? null : "Meetings · Discord → Setup", help: "discord-bot" });
    rows.push({ title: "Discord session", status: status.session ? (status.discord?.state === "online" ? "ok" : "warn") : "idle",
      detail: status.session ? (status.discord?.error || status.discord?.detail || (status.discord?.state === "online" ? `${status.discord.bot || "bot"} online` : "connecting")) : "not started (Start session on the Discord page)" });
    rows.push({ title: "OBS", status: status.session ? (status.obs?.state === "connected" ? "ok" : "warn") : "idle",
      detail: status.session ? (status.obs?.state === "connected" ? "connected" : status.obs?.error || "connecting") : "connects when a session starts", help: "obs" });
  }
  $("#aboutVer").textContent = r ? "v" + r.version : "";
  const ICON = { ok: "✓", warn: "!", error: "✕", idle: "–" };
  rows.forEach(c => {
    const row = el("div", "chk s-" + c.status);
    row.append(el("span", "ic", ICON[c.status] || "?"));
    const t = el("div", "info"); t.append(el("div", "name", c.title), el("div", "meta", c.detail || ""));
    if (c.fix) t.append(el("div", "fix", "Fix: " + c.fix));
    row.append(t);
    if (c.help && HELP[c.help]) { const h = el("button", "help", "?"); h.dataset.help = c.help; row.append(h); }
    box.append(row);
  });
  const g = $("#aboutGuides"); g.innerHTML = "";
  Object.entries(HELP).forEach(([id, h]) => { const a = el("button", "guide", h.title); a.dataset.help = id; g.append(a); });
}
$("#aboutRun").onclick = loadAbout;
$("#aboutDeps").onclick = async () => {
  if (!confirm("Install or update the engine's Python packages (Whisper, speaker ID, GPU libraries)? This downloads a few GB and can take 10+ minutes.")) return;
  const b = $("#aboutDeps"); busy(b, true, "Installing… (this takes a while)");
  try { toast(await invoke("install_engine_deps"), 5000); } catch (e) { toast(String(e), 8000); }
  busy(b, false); setTimeout(loadAbout, 8000);
};
on("page:about", loadAbout);

// ---------------- updates (GitHub releases) ----------------
let UPDATE = null, updating = false;
async function checkUpdate() {
  if (updating) return;
  $("#updCheck").disabled = true; $("#updMsg").textContent = "Checking…";
  try {
    UPDATE = await invoke("check_update");
    const v = UPDATE.version;
    $("#updTitle").textContent = v ? `Version ${v} is available` : "You have the latest version";
    $("#updMsg").textContent = v ? `You have ${UPDATE.current}.` + (UPDATE.installable ? "" : " This copy was not installed from a release, so download the new version yourself.") : `Version ${UPDATE.current}`;
  } catch (e) { UPDATE = null; $("#updTitle").textContent = "Updates"; $("#updMsg").textContent = String(e); }
  const has = !!UPDATE?.version;
  $("#updDot").hidden = !has; $("#updGo").hidden = !(has && UPDATE.installable); $("#updPage").hidden = !!UPDATE && (!has || UPDATE.installable);
  $("#updNotes").hidden = !(has && UPDATE.notes); $("#updNotes").innerHTML = has ? md(UPDATE.notes || "") : "";
  $("#updCheck").disabled = false;
}
$("#updCheck").onclick = checkUpdate;
$("#updPage").onclick = () => invoke("open_url", { url: "https://github.com/MATRIX-02/bolo-transcriber/releases/latest" }).catch(e => toast(String(e)));
$("#updGo").onclick = async () => {
  const jobs = await api("/jobs").catch(() => []);
  const busyJobs = jobs.filter(j => !["done", "error", "cancelled"].includes(j.status)).length;
  if (busyJobs && !confirm(`${busyJobs} transcription(s) are still running or waiting. Updating restarts Bolo and they are lost. Update anyway?`)) return;
  const b = $("#updGo"), bar = $("#updBar"); updating = true; busy(b, true, "Updating…"); $("#updCheck").disabled = true;
  bar.hidden = false; bar.firstElementChild.style.transform = "scaleX(0)"; $("#updMsg").textContent = "Downloading…";
  try { await invoke("install_update"); }   // on success the app restarts
  catch (e) { $("#updMsg").textContent = String(e); $("#updPage").hidden = false; }
  updating = false; bar.hidden = true; busy(b, false); $("#updCheck").disabled = false;
};
T.event.listen("update_progress", ({ payload: p }) => {
  const f = p.total ? p.done / p.total : 0;
  $("#updBar").firstElementChild.style.transform = `scaleX(${f})`;
  $("#updMsg").textContent = p.total && p.done >= p.total ? "Installing…" : `Downloading… ${Math.round(p.done / 1e6)}${p.total ? " of " + Math.round(p.total / 1e6) : ""} MB`;
});
on("page:about", checkUpdate);
on("boot", checkUpdate);   // marks the About tab when there is a new version
