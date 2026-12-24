"use strict";
// Shared helpers, engine API, event bus, navigation, saving settings, shared selects.
const T = window.__TAURI__;
const invoke = (c, a) => T.core.invoke(c, a);
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmtDur = s => s == null ? "—" : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`;
const clock = t => { t = Math.max(0, t || 0); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = Math.floor(t % 60);
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0"); };
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function toast(msg, ms = 2400) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("out"); t.hidden = false; clearTimeout(t._h); clearTimeout(t._o);
  t._h = setTimeout(() => { t.classList.add("out"); t._o = setTimeout(() => t.hidden = true, 180); }, ms);
}
const colorCache = {};
function color(name) {
  if (!name) return "var(--mute)";
  if (!(name in colorCache)) { let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0; colorCache[name] = `var(--s${h % 8})`; }
  return colorCache[name];
}
function chip(name) { const s = el("span", "spk", name || "—"); s.style.setProperty("--c", color(name)); return s; }
// For buttons updated on every status event: rewriting the text between press and release makes the browser drop the click
function label(e, text) { if (e.textContent !== text) e.textContent = text; }
function busy(btn, on, text) { if (on) { btn._t = btn.textContent; btn.disabled = true; btn.textContent = text || "Working…"; } else { btn.disabled = false; btn.textContent = btn._t || btn.textContent; } }
// Small, safe Markdown -> HTML for AI answers (headings, bold, italics, lists, quotes, code).
function md(src) {
  const lines = esc(src).split("\n"); let out = "", list = null;
  const inline = s => s.replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|\W)\*(?!\s)(.+?)\*(?=\W|$)/g, "$1<i>$2</i>");
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const l of lines) {
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { close(); out += `<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`; }
    else if ((m = l.match(/^\s*[-*•]\s+(.*)/))) { if (list !== "ul") { close(); out += "<ul>"; list = "ul"; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out += "<ol>"; list = "ol"; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^&gt;\s?(.*)/))) { close(); out += `<blockquote>${inline(m[1])}</blockquote>`; }
    else if (/^\s*-{3,}\s*$/.test(l)) { close(); out += "<hr>"; }
    else if (!l.trim()) { close(); }
    else { close(); out += `<p>${inline(l)}</p>`; }
  }
  close(); return out;
}

// ---------------- engine (Python) ----------------
let ENGINE = "http://127.0.0.1:8765";
const api = (path, body) => fetch(ENGINE + path, body === undefined ? {} :
  { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.statusText); return j; });

// Event bus: engine SSE events + app status are fanned out to the pages.
const bus = {};
const on = (type, fn) => (bus[type] = bus[type] || []).push(fn);
const emit = (type, ev) => (bus[type] || []).forEach(f => { try { f(ev); } catch (e) { console.error(e); } });
let es = null;
function connectEvents() {
  if (es) es.close();
  es = new EventSource(ENGINE + "/events");
  es.onmessage = e => { const ev = JSON.parse(e.data); emit(ev.type, ev); };
  es.onopen = () => emit("engine-open");
}

// ---------------- navigation ----------------
let page = "";
const PAGES = ["record", "library", "settings"];
function show(p, section) {
  if (p === "home" || !PAGES.includes(p)) p = "record";
  const same = p === page; page = p;
  $$("[data-page]").forEach(b => { const on = b.dataset.page === p; b.classList.toggle("active", on); on ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"); });
  $$(".page").forEach(s => s.hidden = s.id !== p);
  if (!same) { $("main").scrollTop = 0; emit("page", p); }
  if (section) stab(section); else if (!same) emit("page:" + p);
}
$$("[data-page]").forEach(b => b.onclick = () => show(b.dataset.page));
document.addEventListener("click", e => { const a = e.target.closest("[data-go]"); if (a) { e.preventDefault(); const [p, s] = a.dataset.go.split("/"); show(p, s); } });
/// A link-like button inside a sentence: linkTo("Set up", "settings/discord")
const linkTo = (text, go) => { const b = el("button", "link", text); if (typeof go === "function") b.onclick = go; else b.dataset.go = go; return b; };

// ---------------- saving: everything saves as you change it ----------------
let MODULES = {}, SETTINGS = {}, savedTimer = null;
function saved(error) {
  const m = $("#savedMsg"); m.textContent = error ? "Not saved" : "Saved"; m.classList.toggle("err", !!error);
  clearTimeout(savedTimer); savedTimer = setTimeout(() => m.textContent = "", error ? 8000 : 1600);
  if (error) toast("Not saved: " + (error.message || error), 5000);
}
function applyModules(m) { MODULES = m || {}; emit("modules", MODULES); }
async function setModule(name, patch) {
  try { applyModules(await invoke("set_module", { module: name, patch })); saved(); return true; } catch (e) { saved(e); return false; }
}
async function saveSettings(patch) {
  const out = { ...SETTINGS, ...patch };
  try { await invoke("save_settings", { settings: out }); SETTINGS = out; saved(); emit("settings", out); } catch (e) { saved(e); }
}
async function saveDefaults(patch) {
  const d = { ...(SETTINGS.defaults || {}), ...patch };
  try { await invoke("save_defaults", { defaults: d }); SETTINGS.defaults = d; saved(); } catch (e) { saved(e); }
}

// ---------------- app status (Rust) ----------------
let status = {};
const recording = (s = status) => ["recording", "paused", "saving"].includes(s.recorder?.state);
function renderStatus(s) {
  status = s;
  const e = s.engine || {}, r = s.recorder || {};
  if (e.port && `http://127.0.0.1:${e.port}` !== ENGINE) ENGINE = `http://127.0.0.1:${e.port}`;
  if (e.state === "running" && (!es || es.readyState === 2)) connectEvents();
  const st = $("#engState"); st.hidden = e.state === "running"; st.classList.toggle("bad", e.state === "error"); st.title = e.error || "";
  label(st, e.state === "error" ? "The transcription engine has a problem" : "Getting ready…");
  renderPill(); emit("status", s);
}
function renderPill() {
  const r = status.recorder || {}, on = recording() || r.state === "live";
  $("#recPill").hidden = !on || page === "record"; $("#recPill").classList.toggle("still", r.state !== "recording");
  label($("#recPillText"), r.state === "live" ? "Live transcript" : r.state === "saving" ? "Saving…" : (r.state === "paused" ? "Paused " : "") + clock(r.elapsed));
}
on("page", renderPill);

// ---------------- shared selects: models & languages ----------------
const LANGS = [["", "Auto-detect"], ["en", "English"], ["hi", "Hindi"], ["hinglish", "Hinglish (Hindi + English)"], ["ur", "Urdu"], ["bn", "Bengali"], ["ta", "Tamil"], ["te", "Telugu"],
  ["mr", "Marathi"], ["gu", "Gujarati"], ["pa", "Punjabi"], ["kn", "Kannada"], ["ml", "Malayalam"], ["ne", "Nepali"], ["es", "Spanish"], ["fr", "French"],
  ["de", "German"], ["it", "Italian"], ["pt", "Portuguese"], ["ru", "Russian"], ["ar", "Arabic"], ["tr", "Turkish"], ["fa", "Persian"], ["zh", "Chinese"],
  ["ja", "Japanese"], ["ko", "Korean"], ["id", "Indonesian"], ["vi", "Vietnamese"], ["th", "Thai"], ["nl", "Dutch"], ["pl", "Polish"], ["uk", "Ukrainian"], ["sv", "Swedish"]];
function fillLangs(sel, value) {
  sel.innerHTML = ""; LANGS.forEach(([v, n]) => sel.append(new Option(n, v)));
  sel.value = value ?? "";
}
let MODELS = null;
const HINGLISH = () => MODELS?.models?.find(m => m.name === "hinglish");
/// Hinglish has a model of its own: fetch it when the language is chosen, not in the middle of the first transcript.
async function needHinglish() {
  await loadModels(true); const m = HINGLISH();
  if (!m || m.installed || m.download?.status === "downloading") return;
  try { await api("/models/download", { name: "hinglish" }); toast("Downloading the Hinglish model (0.8 GB). You can keep using Bolo", 5000); await loadModels(true); emit("models", MODELS); } catch (e) { toast(e.message, 5000); }
}
async function loadModels(force) {
  if (!MODELS || force) { try { MODELS = await api("/models"); } catch { MODELS = MODELS || { models: [], default: "large-v3", live: "small" }; } }
  return MODELS;
}
function fillModels(sel, value, { live } = {}) {
  const ms = MODELS?.models || [];
  sel.innerHTML = "";
  if (live) sel.append(new Option("No live transcript", "off"));
  const inst = ms.filter(m => m.installed), rest = ms.filter(m => !m.installed);
  const add = (grp, list, suffix) => { if (!list.length) return; const g = document.createElement("optgroup"); g.label = grp;
    list.forEach(m => g.append(new Option(m.name + suffix, m.name))); sel.append(g); };
  add("Downloaded", inst, "");
  add("Downloads on first use", rest, "");
  if (value && ![...sel.options].some(o => o.value === value)) sel.append(new Option(value, value));
  sel.value = value || MODELS?.default || "large-v3";
}
async function refreshModelSelects() {
  await loadModels(true);
  $$("select.modelsel").forEach(s => fillModels(s, s.value || MODELS.default));
  emit("models", MODELS);
}

// ---------------- notifications ----------------
let notifyOn = true;
async function notify(title, body) {
  if (!notifyOn || document.hasFocus()) return;
  try { const n = T.notification; if (!(await n.isPermissionGranted()) && (await n.requestPermission()) !== "granted") return;
    n.sendNotification({ title, body }); } catch {}
}

// ---------------- boot ----------------
document.addEventListener("DOMContentLoaded", async () => {   // the other files have registered by then
  $$("select.langsel, #lang, #q_lang").forEach(s => fillLangs(s, ""));
  try { SETTINGS = await invoke("get_settings"); notifyOn = SETTINGS.notify !== false; } catch (e) { console.error(e); }
  try { applyModules(await invoke("get_modules")); } catch (e) { console.error(e); }
  try { renderStatus(await invoke("get_status")); } catch (e) { console.error(e); }
  T.event.listen("status", e => renderStatus(e.payload));
  T.event.listen("modules", e => applyModules(e.payload));
  T.event.listen("navigate", e => show(e.payload));
  emit("boot", SETTINGS); fillSettings();
  if (!page) show("record");
});
on("engine-open", async () => { await refreshModelSelects(); });
on("model", ev => { if (ev.status === "done" || ev.status === "error") refreshModelSelects(); });
