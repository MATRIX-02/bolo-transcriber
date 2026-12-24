"use strict";
// Ask AI, in the Library: question -> AI answer from matching moments, with clickable [n @ time] citations.
let askHistory = [];
async function ask() {
  const q = $("#libSearch").value.trim(); if (!q) return;
  if (!aiReady()) return askHello();
  const b = $("#askGo"); busy(b, true, "Asking…"); $("#askOut .empty")?.remove();
  const card = el("div", "panel answer"); card.append(el("div", "q", q), el("div", "meta", "Searching your transcripts and asking the AI…"));
  $("#askOut").prepend(card);
  try {
    const r = await api("/ask", { question: q, history: askHistory.slice(-6) });
    card.lastChild.remove();
    const body = el("div", "mdbody");
    const src = Object.fromEntries((r.sources || []).map(s => [s.n, s]));
    body.innerHTML = md(r.answer).replace(/\[(\d+)\s*@\s*([\d:]+)\]/g, (m, n, t) => src[n] ? `<a href="#" class="cite" data-n="${n}" data-t="${t}">[${n} @ ${t}]</a>` : m);
    $$(".cite", body).forEach(a => a.onclick = e => { e.preventDefault(); const s = src[a.dataset.n];
      const at = a.dataset.t.split(":").reduce((x, y) => x * 60 + +y, 0); openViewer(s.path, at); });
    card.append(body);
    if (r.sources?.length) {
      const d = el("details", "sources"); d.append(el("summary", null, `${r.sources.length} source moment${r.sources.length > 1 ? "s" : ""}`));
      r.sources.forEach(s => { const x = el("a", "src-a", `[${s.n}] ${s.name} · ${clock(s.start)}–${clock(s.end)}`); x.href = "#";
        x.onclick = e => { e.preventDefault(); openViewer(s.path, s.start); }; d.append(x); });
      card.append(d);
    }
    if (r.model) card.append(el("div", "meta", r.model));
    askHistory.push({ role: "user", content: q }, { role: "assistant", content: r.answer });
    $("#libSearch").value = "";
  } catch (e) { card.lastChild.textContent = e.message; card.lastChild.className = "err"; }
  busy(b, false);
}
$("#askGo").onclick = ask;
function askHello() {
  const box = $("#askOut"); if (box.firstChild && !$(".empty", box)) return; box.innerHTML = ""; const e = el("div", "empty");
  if (aiReady()) e.append(el("b", null, "Ask about everything you recorded"), "The answer comes only from your transcripts and links to the exact moments.");
  else e.append(el("b", null, "No AI is set up yet"), "Add a key for a provider you use, or a free model on this computer.", el("br"), Object.assign(el("button", null, "Set up AI"), { onclick: () => show("settings", "ai") }));
  box.append(e);
}
on("ai", () => { if (mode === "ask") askHello(); });
