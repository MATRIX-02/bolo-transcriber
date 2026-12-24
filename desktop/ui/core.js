"use strict";
// Shared helpers, engine API, event bus, navigation, module switches, shared selects.
const T = window.__TAURI__;
const invoke = (c, a) => T.core.invoke(c, a);
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmtDur = s => s == null ? "—" : (s >= 3600 ? Math.floor(s / 3600) + "h " : "") + Math.floor(s % 3600 / 60) + "m " + Math.floor(s % 60) + "s";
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
let page = "transcribe";
function show(p) {
  if (p === "home") p = "transcribe";
  if (p === "live") p = "discord";
  const tab = $(`.tab[data-page="${p}"]`);
  if (!tab || tab.hidden) p = "transcribe";
  page = p;
  $$(".tab").forEach(b => b.classList.toggle("active", b.dataset.page === p));
  $$(".page").forEach(s => s.hidden = s.id !== p);
  emit("page:" + p);
}
$$(".tab").forEach(b => b.onclick = () => show(b.dataset.page));
document.addEventListener("click", e => { const a = e.target.closest("[data-go]"); if (a) { e.preventDefault(); show(a.dataset.go); } });

// ---------------- modules ----------------
let MODULES = {};
function applyModules(m) {
  MODULES = m || {};
  $$(".tab[data-module]").forEach(b => b.hidden = !MODULES[b.dataset.module]?.enabled);
  $("#urlRow").hidden = MODULES.urlimport?.enabled === false;
  if ($(`.tab[data-page="${page}"]`)?.hidden) show("transcribe");
  emit("modules", MODULES);
}
async function setModule(name, patch) {
  try { applyModules(await invoke("set_module", { module: name, patch })); }
  catch (e) { toast("Could not save: " + e, 4000); }
}

// ---------------- app status (Rust) ----------------
let status = {};
function renderStatus(s) {
  status = s;
  const e = s.engine || {}, o = s.obs || {}, d = s.discord || {};
  if (e.port && `http://127.0.0.1:${e.port}` !== ENGINE) ENGINE = `http://127.0.0.1:${e.port}`;
  if (e.state === "running" && (!es || es.readyState === 2)) connectEvents();
  $("#dEngine").className = "dot " + (e.state === "running" ? "on" : "bad");
  label($("#sEngine"), e.state === "running" ? "Engine ready" : e.state === "error" ? "Engine error" : "Engine starting…");
  $("#stSession").hidden = !s.session;
  if (s.session) {
    $("#dSession").className = "dot " + (o.recording ? "rec" : d.channel && o.state === "connected" ? "on" : "bad");
    label($("#sSession"), o.recording ? `Recording ${clock(o.elapsed)}` : d.channel ? `Session · #${d.channel}` : "Session · waiting");
  }
  emit("status", s);
}

// ---------------- shared selects: models & languages ----------------
const LANGS = [["", "Auto-detect"], ["en", "English"], ["hi", "Hindi"], ["ur", "Urdu"], ["bn", "Bengali"], ["ta", "Tamil"], ["te", "Telugu"],
  ["mr", "Marathi"], ["gu", "Gujarati"], ["pa", "Punjabi"], ["kn", "Kannada"], ["ml", "Malayalam"], ["ne", "Nepali"], ["es", "Spanish"], ["fr", "French"],
  ["de", "German"], ["it", "Italian"], ["pt", "Portuguese"], ["ru", "Russian"], ["ar", "Arabic"], ["tr", "Turkish"], ["fa", "Persian"], ["zh", "Chinese"],
  ["ja", "Japanese"], ["ko", "Korean"], ["id", "Indonesian"], ["vi", "Vietnamese"], ["th", "Thai"], ["nl", "Dutch"], ["pl", "Polish"], ["uk", "Ukrainian"], ["sv", "Swedish"]];
function fillLangs(sel, value) {
  sel.innerHTML = ""; LANGS.forEach(([v, n]) => sel.append(new Option(n, v)));
  sel.value = value ?? "";
}
let MODELS = null;
async function loadModels(force) {
  if (!MODELS || force) { try { MODELS = await api("/models"); } catch { MODELS = MODELS || { models: [], default: "large-v3", live: "small" }; } }
  return MODELS;
}
function fillModels(sel, value, { live } = {}) {
  const ms = MODELS?.models || [];
  sel.innerHTML = "";
  if (live) sel.append(new Option("Off (no live transcript)", "off"));
  const inst = ms.filter(m => m.installed), rest = ms.filter(m => !m.installed);
  const add = (grp, list, suffix) => { if (!list.length) return; const g = document.createElement("optgroup"); g.label = grp;
    list.forEach(m => g.append(new Option(m.name + suffix, m.name))); sel.append(g); };
  add("Downloaded", inst, "");
  add("Not downloaded yet (downloads on first use)", rest, "");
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
let SETTINGS = {};
(async function boot() {
  $$("select.langsel").forEach(s => fillLangs(s, ""));
  try { SETTINGS = await invoke("get_settings"); notifyOn = SETTINGS.notify !== false; } catch (e) { console.error(e); }
  try { applyModules(await invoke("get_modules")); } catch (e) { console.error(e); }
  try { renderStatus(await invoke("get_status")); } catch (e) { console.error(e); }
  T.event.listen("status", e => renderStatus(e.payload));
  T.event.listen("modules", e => applyModules(e.payload));
  T.event.listen("navigate", e => show(e.payload));
  emit("boot", SETTINGS);
  show("transcribe");
})();
on("engine-open", async () => { await refreshModelSelects(); });
on("model", ev => { if (ev.status === "done" || ev.status === "error") refreshModelSelects(); });
