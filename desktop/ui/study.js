"use strict";
// Study, in the viewer: flashcards, quiz and translation of the open transcript.
function stReq(extra) {
  if (!V) return null; if (!aiReady()) { toast("Set up an AI first, in Settings"); return null; }
  const [provider, model] = ($("#stAi").value || "|").split("|");
  return { transcript: V.path, provider: provider || null, model: model || null, language: $("#stLang").value.trim() || null, ...extra };
}
async function stRun(btn, path, extra, render) {
  const body = stReq(extra); if (!body) return;
  busy(btn, true, "Working…"); const out = $("#stOut"); out.innerHTML = ""; out.append(el("div", "meta", "The AI is reading the transcript. A long recording can take a minute."));
  try { const r = await api(path, body); out.innerHTML = ""; render(r, body); }
  catch (e) { out.innerHTML = ""; out.append(el("div", "err", e.message)); }
  busy(btn, false);
}
$("#stCardsGo").onclick = () => stRun($("#stCardsGo"), "/study/flashcards", { count: +$("#stCards").value || 20 }, (r, body) => {
  const out = $("#stOut"), head = el("div", "outhead"); head.append(el("h2", null, `${r.cards.length} flashcards`));
  const save = el("button", null, "Save for Anki"); save.onclick = async () => {
    try { const x = await api("/study/save_cards", { transcript: body.transcript, cards: r.cards }); toast("Saved " + x.path.split(/[\\/]/).pop()); api("/reveal", { path: x.path }); }
    catch (e) { toast(e.message, 4000); } };
  head.append(save); out.append(head);
  const grid = el("div", "flashgrid");
  r.cards.forEach(c => { const f = el("div", "flash"); const a = el("div", "front", c.front), b = el("div", "back", c.back);
    if (c.at) b.append(el("div", "meta", "at " + c.at)); f.append(a, b); f.onclick = () => f.classList.toggle("flipped"); grid.append(f); });
  out.append(grid, el("p", "hint", "Click a card to flip it."));
});
$("#stQuizGo").onclick = () => stRun($("#stQuizGo"), "/study/quiz", { count: +$("#stQuiz").value || 10 }, r => {
  const out = $("#stOut"); let score = 0, answered = 0;
  const head = el("div", "outhead"); const sc = el("span", "meta"); head.append(el("h2", null, `${r.questions.length} questions`), sc); out.append(head);
  r.questions.forEach((q, i) => {
    const c = el("div", "quiz"); c.append(el("div", "q", `${i + 1}. ${q.q}`));
    const opts = el("div", "choices");
    q.options.forEach((o, k) => { const b = el("button", "choice", o); b.onclick = () => {
      if (c.dataset.done) return; c.dataset.done = 1; answered++;
      if (k === q.answer) { score++; b.classList.add("right"); } else { b.classList.add("wrong"); opts.children[q.answer].classList.add("right"); }
      c.append(el("div", "meta", (k === q.answer ? "Right. " : "Not quite. ") + (q.explain || "") + (q.at ? `  (at ${q.at})` : "")));
      sc.textContent = `${score} / ${answered} correct`; }; opts.append(b); });
    c.append(opts); out.append(c);
  });
});
$("#stTrGo").onclick = () => {
  const to = $("#stTo").value.trim(); if (!to) return toast("Type the language to translate into");
  stRun($("#stTrGo"), "/study/translate", { language: to }, r => {
    const c = el("div"); c.append(el("h2", "mt", "Translated"), el("div", "meta", baseName(r.srt)));
    const row = el("div", "row"); [["Open subtitles", r.srt], ["Open text", r.txt]].forEach(([t, p]) => { const b = el("button", null, t); b.onclick = () => api("/open", { path: p }); row.append(b); });
    c.append(row); $("#stOut").append(c);
  });
};
on("study", ev => { if (V && ev.msg) { const m = $("#stOut .meta"); if (m) m.textContent = ev.msg; } });
