"use strict";
// Settings → About: updates, the transcription engine (Install only when parts are missing), what works, and guides.
let PARTS = null, installing = false;
/// Asks the engine what it is missing. One that cannot start is asked for by the app (engine.missing).
async function checkParts() {
  if (status.engine?.state === "running") { try { PARTS = (await api("/about/parts")).missing; } catch {} }
  renderParts();
}
const lacking = () => (status.engine?.state === "error" ? status.engine.missing : PARTS) || [], needsInstall = () => lacking().length > 0;
function renderParts() {
  const e = status.engine || {}, need = needsInstall(), broken = e.state === "error";
  $("#setupBanner").hidden = !(need && page !== "settings"); $("#engInstall").hidden = !need;
  label($("#engText"), installing ? "Installing. This takes 10 minutes or more, and you can keep recording" : need ? `Not complete. Missing: ${lacking().join(", ")}` : broken ? e.error || "It does not start" : e.state === "running" ? "Installed and running" : "Starting…");
}
async function install() {
  if (!await confirmBox("Install the transcription engine?", "This downloads a few GB and takes 10 minutes or more. You can keep recording meanwhile.", "Install")) return;
  installing = true; busy($("#engInstall"), true, "Installing…"); busy($("#setupGo"), true, "Installing…"); renderParts();
  try { toast(await invoke("install_engine_deps"), 5000); PARTS = null; } catch (e) { toast(String(e), 8000); }
  installing = false; busy($("#engInstall"), false); busy($("#setupGo"), false); setTimeout(checkParts, 6000); renderParts();
}
$("#engInstall").onclick = $("#setupGo").onclick = install;
on("status", renderParts); on("page", renderParts);
$("#openLogs").onclick = () => run("open_logs");
$("#restartEngine").onclick = async () => {
  const n = Object.values(JOBS).filter(j => !["done", "error"].includes(j.status)).length;
  if (n && !await confirmBox("Restart the engine?", `${n === 1 ? "A transcription is" : n + " transcriptions are"} still running or waiting. They would have to start again.`, "Restart", true)) return;
  await run("restart_engine"); toast("Restarting the engine…");
};

async function loadAbout() {
  checkParts();
  const box = $("#aboutChecks"); let r = null; try { r = await api("/about/checks"); } catch {}
  const rows = r ? [...r.checks] : [{ title: "Transcription engine", status: "error", detail: status.engine?.error || "It does not answer yet", fix: "Press Restart above. If that does not help, look in the logs" }];
  if (recCfg().names === "discord") rows.push(discordReady() ? { title: "Names from Discord", status: "ok", detail: "The bot is set up" } : { title: "Names from Discord", status: "error", detail: "The bot token or your user ID is missing", fix: "Settings → Discord names", help: "discord-bot" });
  const bad = rows.filter(c => ["error", "warn"].includes(c.status)).length;
  $("#checksTitle").textContent = "What works on this computer" + (bad ? ` (${bad} to look at)` : ""); box.innerHTML = "";
  rows.forEach(c => {
    const row = el("div", "chk s-" + c.status), t = el("div"); row.append(icon(c.status === "ok" ? "check" : "warn"));
    t.append(el("div", "name", c.title), el("div", "meta", c.detail || "")); if (c.fix) t.append(el("div", "fix", c.fix)); row.append(t);
    if (c.help && HELP[c.help]) { const h = el("button", "help", "How to"); h.dataset.help = c.help; row.append(h); }
    box.append(row);
  });
}
Object.entries(HELP).forEach(([id, h]) => { const a = el("button", "help", h.title); a.dataset.help = id; $("#aboutGuides").append(a); });
on("stab:about", () => { loadAbout(); checkUpdate(); });

// ---------------- updates (GitHub releases) ----------------
let UPDATE = null, updating = false;
async function checkUpdate() {
  if (updating) return;
  $("#updCheck").disabled = true; $("#updMsg").textContent = "Checking for updates…";
  try {
    UPDATE = await invoke("check_update");
    const v = UPDATE.version;
    $("#updTitle").textContent = v ? `Version ${v} is available` : `Bolo ${UPDATE.current}`;
    $("#updMsg").textContent = v ? `You have ${UPDATE.current}.` + (UPDATE.installable ? "" : " This copy was not installed from a release, so download the new version yourself.") : "This is the latest version";
  } catch (e) { UPDATE = null; $("#updTitle").textContent = "Bolo"; $("#updMsg").textContent = String(e); }
  const has = !!UPDATE?.version;
  $("#updDot").hidden = $("#updDot2").hidden = !has; $("#updGo").hidden = !(has && UPDATE.installable); $("#updCheck").hidden = has; $("#updPage").hidden = !!UPDATE && (!has || UPDATE.installable);
  $("#updNotesRow").hidden = !(has && UPDATE.notes); $("#updNotes").innerHTML = has ? md(UPDATE.notes || "") : "";
  $("#updCheck").disabled = false;
}
$("#updCheck").onclick = checkUpdate;
$("#updPage").onclick = () => openUrl("https://github.com/MATRIX-02/bolo-transcriber/releases/latest");
$("#updGo").onclick = async () => {
  const jobs = await api("/jobs").catch(() => []);
  const n = jobs.filter(j => !["done", "error", "cancelled"].includes(j.status)).length;
  if (n && !await confirmBox("Update now?", `${n === 1 ? "A transcription is" : n + " transcriptions are"} still running or waiting. Bolo restarts, and they are lost.`, "Update", true)) return;
  const b = $("#updGo"), bar = $("#updBar"); updating = true; busy(b, true, "Updating…");
  bar.hidden = false; bar.firstElementChild.style.transform = "scaleX(0)"; $("#updMsg").textContent = "Downloading…";
  try { await invoke("install_update"); }   // on success the app restarts
  catch (e) { $("#updMsg").textContent = String(e); $("#updPage").hidden = false; }
  updating = false; bar.hidden = true; busy(b, false);
};
T.event.listen("update_progress", ({ payload: p }) => {
  const f = p.total ? p.done / p.total : 0;
  $("#updBar").firstElementChild.style.transform = `scaleX(${f})`;
  $("#updMsg").textContent = p.total && p.done >= p.total ? "Installing…" : `Downloading… ${Math.round(p.done / 1e6)}${p.total ? " of " + Math.round(p.total / 1e6) : ""} MB`;
});
on("boot", checkUpdate);   // marks Settings when there is a new version
