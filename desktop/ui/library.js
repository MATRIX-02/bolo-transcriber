"use strict";
// Library: every transcript, search in everything that was said, and the viewer (editor, Ask AI, study, notes, export).
let lib = null;
async function loadLibrary() { try { lib = await api("/history"); } catch { lib = lib || []; } renderLibrary(); }
const dayLabel = t => { const d = new Date(t * 1000), n = new Date(), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()), ago = Math.round((day(n) - day(d)) / 864e5);
  return ago <= 0 ? "Today" : ago === 1 ? "Yesterday" : ago < 7 ? "This week" : d.toLocaleDateString([], { month: "long", year: "numeric" }); };
function renderLibrary() {
  if (!lib) return;
  const q = mode === "search" ? $("#libSearch").value.trim().toLowerCase() : "", box = $("#libItems"); box.innerHTML = "";
  const items = lib.filter(x => !q || x.name.toLowerCase().includes(q) || x.speakers.join(" ").toLowerCase().includes(q));
  if (!lib.length) { const e = el("div", "empty"); e.append(el("b", null, "Your transcripts will be here"), "Record a call or a lesson, or import a video, a sound file or a link."); const r = el("button", null, "Go to Record"); r.dataset.go = "record"; e.append(el("br"), r); box.append(e); return; }
  if (!items.length) { if (!$("#libHits").firstChild) box.append(el("div", "empty", "Nothing found. Try another word that was said.")); return; }
  let group = null, list = null;
  items.forEach(x => {
    const g = q ? "Titles and people" : dayLabel(x.created);
    if (g !== group) { group = g; box.append(el("h2", "sect", g)); list = el("div", "panel list"); box.append(list); }
    const c = el("div", "lib"), info = el("div"), cues = el("div", "cues"), d = new Date(x.created * 1000); c.tabIndex = 0; c.setAttribute("role", "button"); info.style.minWidth = 0;
    const nm = el("div", "name", x.name); nm.title = x.name; info.append(nm); x.speakers.slice(0, 5).forEach(s => cues.append(chip(s))); if (x.speakers.length > 5) cues.append(el("span", "meta", `and ${x.speakers.length - 5} more`));
    if (!x.speakers.length) cues.append(el("span", "meta", `${x.lines} lines`)); info.append(cues);
    c.append(info, el("span", "meta", fmtDur(x.duration)), el("span", "meta", d.toLocaleString([], g === "Today" || g === "Yesterday" ? { timeStyle: "short" } : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })), icon("next"));
    c.onclick = () => openViewer(x.path); c.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openViewer(x.path); } }; list.append(c);
  });
}
// one field: search what was said, or ask the AI about all of it
let mode = "search";
function setMode(m) {
  mode = m; const ask_ = m === "ask"; $("#modeSearch").setAttribute("aria-checked", !ask_); $("#modeAsk").setAttribute("aria-checked", ask_);
  $("#libSearch").placeholder = ask_ ? "What did we decide about the launch date?" : "Titles, people, or words that were said"; $("#libSearch").setAttribute("aria-label", ask_ ? "Ask about all your transcripts" : "Search your transcripts");
  $("#askGo").hidden = !ask_; $("#askOut").hidden = !ask_; $("#libHits").innerHTML = ""; if (ask_) askHello(); renderLibrary(); if (!ask_) search();
}
$("#modeSearch").onclick = () => { setMode("search"); $("#libSearch").focus(); }; $("#modeAsk").onclick = () => { setMode("ask"); $("#libSearch").focus(); };
let hitTimer = null;
$("#libSearch").oninput = () => { if (mode === "ask") return; renderLibrary(); clearTimeout(hitTimer); hitTimer = setTimeout(search, 250); };
$("#libSearch").onkeydown = e => { if (e.key === "Enter" && mode === "ask") ask(); };
async function search() {
  const q = $("#libSearch").value.trim(), box = $("#libHits"); if (q.length < 2) { box.innerHTML = ""; renderLibrary(); return; }
  let hits = []; try { hits = await api("/search?q=" + encodeURIComponent(q) + "&limit=60"); } catch {}
  if (q !== $("#libSearch").value.trim() || mode !== "search") return;
  box.innerHTML = "";
  if (hits.length) {
    box.append(el("h2", "sect", `Said in recordings (${hits.length}${hits.length >= 60 ? "+" : ""})`)); const list = el("div", "panel list");
    hits.forEach(h => {
      const r = el("div", "hit"); r.append(el("span", "t", clock(h.start)));
      const body = el("div"), s = el("div"); s.innerHTML = esc(h.snippet).replace(/\[\[/g, "<mark>").replace(/\]\]/g, "</mark>"); body.append(s, el("div", "meta", h.name + (h.speaker ? " · " + h.speaker : "")));
      r.append(body); r.onclick = () => openViewer(h.path, h.start); list.append(r);
    });
    box.append(list);
  }
  renderLibrary();
}
on("page:library", () => { if ($("#viewer").hidden) loadLibrary(); });

// ---------------- viewer ----------------
let V = null;   // {path, data, segs, names, dirty, chat: []}
async function openViewer(path, at) {
  if (V?.dirty && V.path !== path && !await confirmBox("Discard your changes?", "The transcript that is open has changes that are not saved.", "Discard", true)) return;
  let data;
  try { data = await api("/transcript?path=" + encodeURIComponent(path)); }
  catch { toast("This transcript was moved or deleted", 4500); return; }
  V = { path, data, segs: data.segments.map(s => ({ ...s })), names: { ...(data.names || {}) }, dirty: false, chat: [] };
  show("library"); $("#libList").hidden = true; $("#viewer").hidden = false;
  $("#vTitle").textContent = (data.media || path).split(/[\\/]/).pop();
  const v = $("#vVideo"); $("#vNoVideo").hidden = true; v.hidden = false;
  v.onerror = () => { v.hidden = true; $("#vNoVideo").hidden = false; };
  v.src = data.media ? T.core.convertFileSrc(data.media) : "";
  const base = path.replace(/\.transcript\.json$/, "");
  const files = $("#vFiles"); files.innerHTML = "";
  const fb = (t, f) => { const b = el("button", "small", t); b.onclick = f; files.append(b); };
  if (data.media) fb("Open recording", () => api("/open", { path: data.media }).catch(e => toast(e.message)));
  fb("Open text", () => api("/open", { path: base + ".txt" }).catch(e => toast(e.message)));
  fb("Show in folder", () => api("/reveal", { path: data.media || path }).catch(e => toast(e.message)));
  const ex = $("#vExport"); ex.innerHTML = "";
  [["md", "Markdown"], ["docx", "Word"], ["pdf", "PDF"]].forEach(([f, n]) => { const b = el("button", "small", n);
    b.onclick = () => exportDoc(path, f, b); ex.append(b); });
  $("#vSearch").value = ""; renderSpeakers(); renderSegs(); setDirty(false);
  vtab("lines"); renderNotes(); renderChat(); $("#stOut").innerHTML = ""; if (!AI) loadAI(); else { fillAiPick($("#aiPick")); fillAiPick($("#stAi")); renderActions(); }
  if (at != null) setTimeout(() => { seek(at, false); const r = $$(".seg").find(r => V.segs[r.dataset.i].start >= at - 0.5);
    if (r) { r.scrollIntoView({ block: "center" }); r.classList.add("hl"); } }, 80);
}
async function exportDoc(path, fmt, b) {
  if (V?.path === path) await saveViewer().catch(() => {});
  busy(b, true, "Saving…");
  try { const r = await api("/study/export", { transcript: path, format: fmt }); toast("Saved " + r.path.split(/[\\/]/).pop()); api("/open", { path: r.path }); }
  catch (e) { toast("Export failed: " + e.message, 4500); }
  busy(b, false);
}
function vtab(id) { $$(".vtab").forEach(b => b.classList.toggle("active", b.dataset.vt === id)); $$(".vpane").forEach(p => p.hidden = p.id !== id); }
$$(".vtab").forEach(b => b.onclick = () => vtab(b.dataset.vt));
const shown = spk => V.names[spk] || spk;
function renderSpeakers() {
  const box = $("#vSpeakers"); box.innerHTML = "";
  const spks = [...new Set(V.segs.map(s => s.speaker).filter(Boolean))];
  if (!spks.length) { box.append(el("div", "meta", "The speakers were not told apart in this recording.")); return; }
  spks.forEach(s => {
    const r = el("div", "spkrow"), c = chip(s), cnt = V.segs.filter(x => x.speaker === s).length;
    const i = el("input"); i.type = "text"; i.value = V.names[s] || ""; i.placeholder = "Name"; i.setAttribute("aria-label", "Name of " + s);
    i.oninput = () => { V.names[s] = i.value.trim(); setDirty(true); renderSegs(); };
    r.append(c, i, Object.assign(el("span", "meta", cnt + ""), { title: cnt + " lines" })); box.append(r);
  });
}
function renderSegs() {
  const q = $("#vSearch").value.trim().toLowerCase(), box = $("#vLines"); box.innerHTML = "";
  let n = 0, prev = null;
  V.segs.forEach((s, i) => {
    if (q && !s.text.toLowerCase().includes(q) && !(shown(s.speaker) || "").toLowerCase().includes(q)) return;
    n++;
    const r = el("div", "seg" + (s.edited ? " edited" : "") + (!q && s.speaker && s.speaker === prev ? " cont" : "")); r.dataset.i = i; prev = s.speaker;
    const t = el("span", "t", clock(s.start)); t.onclick = () => seek(s.start);
    const c = chip(shown(s.speaker)); c.style.setProperty("--c", color(s.speaker));
    c.title = "Wrong person? Click to give this line to the next speaker"; c.onclick = () => reassign(i);
    const tx = el("div", "tx"); tx.contentEditable = "plaintext-only"; tx.spellcheck = true;
    if (q) { const lo = s.text.toLowerCase(); let k = 0, p;
      while ((p = lo.indexOf(q, k)) >= 0) { tx.append(s.text.slice(k, p), el("mark", null, s.text.slice(p, p + q.length))); k = p + q.length; }
      tx.append(s.text.slice(k)); } else tx.textContent = s.text;
    tx.oninput = () => { s.text = tx.textContent; s.edited = true; r.classList.add("edited"); setDirty(true); };
    r.append(t, s.speaker ? c : el("span"), tx); box.append(r);
  });
  $("#vCount").textContent = q ? `${n} match${n === 1 ? "" : "es"}` : `${V.segs.length} lines`;
}
function reassign(i) {
  const spks = [...new Set(V.segs.map(s => s.speaker).filter(Boolean))];
  const cur = spks.indexOf(V.segs[i].speaker);
  V.segs[i].speaker = spks[(cur + 1) % spks.length]; V.segs[i].edited = true; setDirty(true); renderSegs();
}
function seek(t, play = true) { const v = $("#vVideo"); if (v.hidden || !v.src) return; v.currentTime = t; if (play) v.play().catch(() => {}); }
$("#vVideo").ontimeupdate = () => {
  if (!V) return; const t = $("#vVideo").currentTime;
  let cur = null; $$(".seg").forEach(r => { const s = V.segs[r.dataset.i];
    const on = t >= s.start && t < s.end + .3; r.classList.toggle("now", on); if (on && !cur) cur = r; });
  if (cur && $("#vFollow").checked && !$("#lines").hidden && document.activeElement?.className !== "tx") cur.scrollIntoView({ block: "nearest", behavior: "smooth" });
};
$("#vSearch").oninput = renderSegs;
function setDirty(d) { if (!V) return; V.dirty = d; $("#vSave").disabled = !d; $("#vDirty").textContent = d ? "Not saved yet" : ""; }
async function saveViewer() {
  if (!V?.dirty) return;
  try { await api("/transcript/save", { path: V.path, segments: V.segs, names: V.names }); setDirty(false); toast("Saved. The text and subtitle files are updated too"); }
  catch (e) { toast("Save failed: " + e.message, 4000); throw e; }
}
$("#vSave").onclick = saveViewer;
function closeViewer() { if (!V) return; $("#vVideo").pause(); V = null; $("#viewer").hidden = true; $("#libList").hidden = false; loadLibrary(); }
$("#vBack").onclick = async () => { if (V?.dirty && !await confirmBox("Discard your changes?", "They are not saved.", "Discard", true)) return; closeViewer(); };
document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "s" && V && page === "library") { e.preventDefault(); saveViewer(); }
  if ((e.ctrlKey || e.metaKey) && e.key === "f" && V && page === "library") { e.preventDefault(); vtab("lines"); $("#vSearch").focus(); }
});

// ---------------- notes (saved AI answers) ----------------
async function renderNotes() {
  const box = $("#vNotes"); box.innerHTML = "";
  const item = (await api("/history").catch(() => [])).find(x => x.path === V?.path);
  const notes = item?.notes || [];
  $("#vNotesCnt").textContent = notes.length || "";
  if (!notes.length) { box.append(el("div", "empty", "No notes yet. Ask the AI something, then save the answer as a note.")); return; }
  for (const p of notes) {
    const n = await api("/notes?path=" + encodeURIComponent(p)).catch(() => null); if (!n) continue;
    const c = el("div", "noteitem"), h = el("div", "top1");
    h.append(el("h2", null, p.split(/[\\/]/).pop().replace(/\.md$/, "")));
    const o = el("button", "small", "Open file"); o.onclick = () => api("/open", { path: p }); h.append(o);
    const body = el("div", "mdbody"); body.innerHTML = md(n.text);
    c.append(h, body); box.append(c);
  }
}

// ---------------- Ask AI tab ----------------
function renderActions() {
  const box = $("#aiActions"); box.innerHTML = "";
  (AI?.actions || []).forEach(a => { const b = el("button", "small", a.name); b.title = a.prompt; b.onclick = () => askAI(null, a.id); box.append(b); });
  const m = el("button", "small ghost", AI?.actions?.length ? "Edit prompts" : "Add one-click prompts"); m.dataset.go = "settings/ai"; box.append(m);
}
function renderChat() {
  const box = $("#aiLog"); box.innerHTML = "";
  if (!V?.chat.length) { const e = el("div", "empty"); if (aiReady()) e.append(el("b", null, "Ask anything about this recording"), "A summary, the homework that was given, every question someone asked, the key points in Hindi."); else e.append(el("b", null, "No AI is set up yet"), "Add a key for a provider you use, or a free model on this computer.", el("br"), Object.assign(el("button", null, "Set up AI"), { onclick: () => show("settings", "ai") })); box.append(e); return; }
  V.chat.forEach((m, i) => {
    const b = el("div", "msg " + m.role);
    if (m.role === "user") b.textContent = m.label || m.content;
    else {
      const body = el("div", "mdbody"); body.innerHTML = m.pending ? '<span class="meta">Thinking…</span>' : m.error ? `<span class="err">${esc(m.error)}</span>` : md(m.content);
      b.append(body);
      if (!m.pending && !m.error) {
        const r = el("div", "row");
        r.append(el("span", "meta", m.model || ""));
        const cp = el("button", "small", "Copy"); cp.onclick = () => navigator.clipboard.writeText(m.content).then(() => toast("Copied"), () => toast("Could not copy"));
        const sv = el("button", "small", "Save as note"); sv.onclick = async () => {
          const title = await textBox("Name this note", m.title || "AI notes"); if (!title) return;
          try { const r2 = await api("/ai/save", { transcript: V.path, title, text: m.content, model: m.model }); toast("Saved " + r2.path.split(/[\\/]/).pop()); renderNotes(); }
          catch (e) { toast(e.message, 4000); } };
        r.append(cp, sv); b.append(r);
      }
    }
    box.append(b);
  });
  box.scrollTop = box.scrollHeight;
}
async function askAI(text, actionId) {
  if (!V) return;
  const [provider, model] = ($("#aiPick").value || "|").split("|");
  const action = (AI?.actions || []).find(a => a.id === actionId);
  const history = V.chat.filter(m => !m.pending && !m.error && m.content).map(m => ({ role: m.role, content: m.content }));
  const userMsg = text ? { role: "user", content: text } : null;
  if (userMsg) V.chat.push(userMsg); else V.chat.push({ role: "user", content: "", label: action.name });
  const pending = { role: "assistant", pending: true, title: action?.name }; V.chat.push(pending); renderChat();
  $("#aiSend").disabled = true;
  try {
    const r = await api("/ai/chat", { transcript: V.path, provider: provider || null, model: model || null, action: actionId || null,
      messages: userMsg ? [...history, userMsg] : history });
    if (!userMsg) V.chat[V.chat.length - 2].content = r.asked;
    Object.assign(pending, { pending: false, content: r.reply, model: r.model });
  } catch (e) { Object.assign(pending, { pending: false, error: e.message }); }
  $("#aiSend").disabled = false; renderChat();
}
$("#aiSend").onclick = () => { const t = $("#aiInput").value.trim(); if (!t) return; $("#aiInput").value = ""; askAI(t); };
$("#aiInput").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#aiSend").click(); } };
