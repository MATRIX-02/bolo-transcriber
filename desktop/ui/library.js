"use strict";
// Library: list, full-text search, and the viewer (transcript editor, Ask AI, notes, export).
let lib = [];
async function loadLibrary() {
  try { lib = await api("/history"); } catch { lib = []; }
  renderLibrary();
}
function renderLibrary() {
  const q = $("#libSearch").value.trim().toLowerCase(), box = $("#libItems"); box.innerHTML = "";
  const items = lib.filter(x => !q || x.name.toLowerCase().includes(q) || x.speakers.join(" ").toLowerCase().includes(q));
  if (!items.length && !q) { box.append(el("div", "empty", "Finished transcripts appear here.")); return; }
  if (q && items.length) box.append(el("div", "section", "Titles & speakers"));
  items.forEach(x => {
    const c = el("div", "card lib"), info = el("div", "info");
    info.append(el("div", "name", x.name));
    const tags = el("div", "tags");
    tags.append(el("span", "tag", new Date(x.created * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })),
      el("span", "tag", clock(x.duration)), el("span", "tag", x.lines + " lines"));
    if (x.source && x.source !== "manual") tags.append(el("span", "tag", { discord: "Discord", watch: "Watch folder", url: "Link", system: "Meeting" }[x.source] || x.source));
    if (x.notes?.length) tags.append(el("span", "tag", x.notes.length + " note" + (x.notes.length > 1 ? "s" : "")));
    x.speakers.slice(0, 6).forEach(s => tags.append(chip(s)));
    info.append(tags); c.append(info); c.onclick = () => openViewer(x.path); box.append(c);
  });
}
let hitTimer = null;
$("#libSearch").oninput = () => {
  renderLibrary();
  clearTimeout(hitTimer);
  hitTimer = setTimeout(async () => {
    const q = $("#libSearch").value.trim(), box = $("#libHits"); box.innerHTML = "";
    if (q.length < 2) return;
    let hits = []; try { hits = await api("/search?q=" + encodeURIComponent(q) + "&limit=60"); } catch {}
    if (!hits.length) return;
    box.append(el("div", "section", `Said in recordings · ${hits.length}${hits.length >= 60 ? "+" : ""}`));
    const card = el("div", "card hits");
    hits.forEach(h => {
      const r = el("div", "hit"); r.append(el("span", "t", clock(h.start)));
      const body = el("div"); body.append(el("div", "meta", h.name + (h.speaker ? " · " + h.speaker : "")));
      const s = el("div"); s.innerHTML = esc(h.snippet).replace(/\[\[/g, "<mark>").replace(/\]\]/g, "</mark>"); body.append(s);
      r.append(body); r.onclick = () => openViewer(h.path, h.start); card.append(r);
    });
    box.append(card);
  }, 250);
};
on("page:library", () => { if ($("#viewer").hidden) loadLibrary(); });

// ---------------- viewer ----------------
let V = null;   // {path, data, segs, names, dirty, chat: []}
async function openViewer(path, at) {
  if (V?.dirty && V.path !== path && !confirm("Discard unsaved changes in the open transcript?")) return;
  let data;
  try { data = await api("/transcript?path=" + encodeURIComponent(path)); }
  catch { toast("This transcript can't be opened (made by an old version or moved). Re-transcribe it.", 4500); return; }
  V = { path, data, segs: data.segments.map(s => ({ ...s })), names: { ...(data.names || {}) }, dirty: false, chat: [] };
  show("library"); $("#libList").hidden = true; $("#viewer").hidden = false;
  $("#vTitle").textContent = (data.media || path).split(/[\\/]/).pop();
  const v = $("#vVideo"); $("#vNoVideo").hidden = true; v.hidden = false;
  v.onerror = () => { v.hidden = true; $("#vNoVideo").hidden = false; };
  v.src = data.media ? T.core.convertFileSrc(data.media) : "";
  const base = path.replace(/\.transcript\.json$/, "");
  const files = $("#vFiles"); files.innerHTML = "";
  const fb = (t, f) => { const b = el("button", null, t); b.onclick = f; files.append(b); };
  if (data.media) fb("Open video", () => api("/open", { path: data.media }).catch(e => toast(e.message)));
  fb("Open .txt", () => api("/open", { path: base + ".txt" }).catch(e => toast(e.message)));
  fb("Show in folder", () => api("/reveal", { path: data.media || path }).catch(e => toast(e.message)));
  if (MODULES.study?.enabled) fb("Study…", () => { show("study"); studyPick(path); });
  const ex = $("#vExport"); ex.innerHTML = ""; ex.append(el("span", "meta", "Export:"));
  [["md", "Markdown"], ["docx", "Word"], ["pdf", "PDF"]].forEach(([f, n]) => { const b = el("button", null, n);
    b.onclick = () => exportDoc(path, f, b); ex.append(b); });
  $("#vSearch").value = ""; renderSpeakers(); renderSegs(); setDirty(false);
  vtab("lines"); renderNotes(); renderChat(); fillAiPick($("#aiPick")); renderActions();
  if (at != null) setTimeout(() => { seek(at, false); const r = $$(".seg").find(r => V.segs[r.dataset.i].start >= at - 0.5);
    if (r) { r.scrollIntoView({ block: "center" }); r.classList.add("hl"); } }, 80);
}
async function exportDoc(path, fmt, b) {
  if (V?.path === path) await saveViewer().catch(() => {});
  busy(b, true, "…");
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
  if (!spks.length) { box.append(el("div", "meta", "No speaker labels in this transcript.")); return; }
  spks.forEach(s => {
    const r = el("div", "spkrow"), c = chip(s), cnt = V.segs.filter(x => x.speaker === s).length;
    const i = el("input"); i.value = V.names[s] || ""; i.placeholder = s;
    i.oninput = () => { V.names[s] = i.value.trim(); setDirty(true); renderSegs(); };
    r.append(c, i, el("span", "meta", cnt + "")); box.append(r);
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
    c.title = "Click to move this line to the next speaker"; c.onclick = () => reassign(i);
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
function setDirty(d) { if (!V) return; V.dirty = d; $("#vSave").disabled = !d; $("#vDirty").textContent = d ? "Unsaved changes" : ""; }
async function saveViewer() {
  if (!V?.dirty) return;
  try { await api("/transcript/save", { path: V.path, segments: V.segs, names: V.names }); setDirty(false); toast("Saved - .txt and .srt updated"); }
  catch (e) { toast("Save failed: " + e.message, 4000); throw e; }
}
$("#vSave").onclick = saveViewer;
$("#vBack").onclick = () => { if (V?.dirty && !confirm("Discard unsaved changes?")) return;
  $("#vVideo").pause(); V = null; $("#viewer").hidden = true; $("#libList").hidden = false; loadLibrary(); };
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
  if (!notes.length) { box.append(el("div", "empty", "No notes yet. Ask AI something and click Save on the answer.")); return; }
  for (const p of notes) {
    const n = await api("/notes?path=" + encodeURIComponent(p)).catch(() => null); if (!n) continue;
    const c = el("div", "note"), h = el("div", "head");
    h.append(el("h2", null, p.split(/[\\/]/).pop().replace(/\.md$/, "")));
    const o = el("button", null, "Open file"); o.onclick = () => api("/open", { path: p }); h.append(o);
    const body = el("div", "mdbody"); body.innerHTML = md(n.text);
    c.append(h, body); box.append(c);
  }
}

// ---------------- Ask AI tab ----------------
function renderActions() {
  const box = $("#aiActions"); box.innerHTML = "";
  (AI?.actions || []).forEach(a => { const b = el("button", null, a.name); b.title = a.prompt; b.onclick = () => askAI(null, a.id); box.append(b); });
  const m = el("button", "ghost subtle", AI?.actions?.length ? "Edit actions…" : "+ Make one-click actions…"); m.onclick = () => show("ai"); box.append(m);
}
function renderChat() {
  const box = $("#aiLog"); box.innerHTML = "";
  if (!V?.chat.length) { box.append(el("div", "empty", "Ask anything about this recording - \"summarize it\", \"what homework was given?\", \"list every question Rahul asked\", \"translate the key points to Hindi\"…")); return; }
  V.chat.forEach((m, i) => {
    const b = el("div", "msg " + m.role);
    if (m.role === "user") b.textContent = m.label || m.content;
    else {
      const body = el("div", "mdbody"); body.innerHTML = m.pending ? '<span class="meta">Thinking…</span>' : m.error ? `<span class="err">${esc(m.error)}</span>` : md(m.content);
      b.append(body);
      if (!m.pending && !m.error) {
        const r = el("div", "row");
        r.append(el("span", "meta", m.model || ""));
        const cp = el("button", null, "Copy"); cp.onclick = () => { navigator.clipboard.writeText(m.content); toast("Copied"); };
        const sv = el("button", null, "Save as note"); sv.onclick = async () => {
          const title = prompt("Note name", m.title || "AI notes"); if (!title) return;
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
  if (userMsg) V.chat.push(userMsg); else V.chat.push({ role: "user", content: "", label: "▶ " + action.name });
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
