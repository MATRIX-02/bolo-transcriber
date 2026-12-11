"use strict";
// Ask your library: question -> AI answer from matching moments, with clickable [n @ time] citations.
let askHistory = [];
async function ask() {
  const q = $("#askQ").value.trim(); if (!q) return;
  const [provider, model] = ($("#askPick").value || "|").split("|");
  const b = $("#askGo"); busy(b, true, "Searching…");
  const card = el("div", "card answer"); card.append(el("div", "q", q), el("div", "meta", "Searching your transcripts and asking the AI…"));
  $("#askOut").prepend(card);
  try {
    const r = await api("/ask", { question: q, provider: provider || null, model: model || null, history: askHistory.slice(-6) });
    card.lastChild.remove();
    const body = el("div", "mdbody");
    const src = Object.fromEntries((r.sources || []).map(s => [s.n, s]));
    body.innerHTML = md(r.answer).replace(/\[(\d+)\s*@\s*([\d:]+)\]/g, (m, n, t) => src[n] ? `<a href="#" class="cite" data-n="${n}" data-t="${t}">[${n} @ ${t}]</a>` : m);
    $$(".cite", body).forEach(a => a.onclick = e => { e.preventDefault(); const s = src[a.dataset.n];
      const at = a.dataset.t.split(":").reduce((x, y) => x * 60 + +y, 0); openViewer(s.path, at); });
    card.append(body);
    if (r.sources?.length) {
      const d = el("details", "sources"); d.append(el("summary", null, `${r.sources.length} source moment${r.sources.length > 1 ? "s" : ""}`));
      r.sources.forEach(s => { const x = el("a", "src", `[${s.n}] ${s.name} · ${clock(s.start)}–${clock(s.end)}`); x.href = "#";
        x.onclick = e => { e.preventDefault(); openViewer(s.path, s.start); }; d.append(x); });
      card.append(d);
    }
    if (r.model) card.append(el("div", "meta", r.model));
    askHistory.push({ role: "user", content: q }, { role: "assistant", content: r.answer });
    $("#askQ").value = "";
  } catch (e) { card.lastChild.textContent = "✕ " + e.message; card.lastChild.className = "err"; }
  busy(b, false);
}
$("#askGo").onclick = ask;
$("#askQ").onkeydown = e => { if (e.key === "Enter") ask(); };
on("page:ask", () => { if (!AI) loadAI(); else fillAiPick($("#askPick")); $("#askQ").focus(); });
