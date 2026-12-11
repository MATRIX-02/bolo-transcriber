"use strict";
// Study: flashcards, quiz, translation, export for one transcript.
async function studyLoad() {
  const sel = $("#stPick"), cur = sel.value;
  const items = await api("/history").catch(() => []);
  sel.innerHTML = "";
  if (!items.length) { sel.append(new Option("No transcripts yet", "")); return; }
  items.forEach(x => sel.append(new Option(`${x.name} · ${new Date(x.created * 1000).toLocaleDateString()}`, x.path)));
  if (cur && items.some(x => x.path === cur)) sel.value = cur;
  if (!AI) await loadAI(); else fillAiPick($("#stAi"));
}
function studyPick(path) { studyLoad().then(() => { $("#stPick").value = path; }); }
function stReq(extra) {
  const tj = $("#stPick").value; if (!tj) { toast("Pick a transcript first"); return null; }
  const [provider, model] = ($("#stAi").value || "|").split("|");
  return { transcript: tj, provider: provider || null, model: model || null, language: $("#stLang").value.trim() || null, ...extra };
}
async function stRun(btn, path, extra, render) {
  const body = stReq(extra); if (!body) return;
  busy(btn, true, "Working…"); const out = $("#stOut"); out.innerHTML = ""; out.append(el("div", "card meta", "The AI is reading the transcript - this can take a minute for long recordings…"));
  try { const r = await api(path, body); out.innerHTML = ""; render(r, body); }
  catch (e) { out.innerHTML = ""; out.append(el("div", "card err", "✕ " + e.message)); }
  busy(btn, false);
}
$("#stCardsGo").onclick = () => stRun($("#stCardsGo"), "/study/flashcards", { count: +$("#stCards").value || 20 }, (r, body) => {
  const out = $("#stOut"), head = el("div", "section"); head.append(el("h2", null, `${r.cards.length} flashcards`));
  const save = el("button", null, "Save as CSV (Anki)"); save.onclick = async () => {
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
  const head = el("div", "section"); const sc = el("span", "meta"); head.append(el("h2", null, `Quiz · ${r.questions.length} questions`), sc); out.append(head);
  r.questions.forEach((q, i) => {
    const c = el("div", "card quiz"); c.append(el("div", "q", `${i + 1}. ${q.q}`));
    const opts = el("div", "opts");
    q.options.forEach((o, k) => { const b = el("button", "opt", o); b.onclick = () => {
      if (c.dataset.done) return; c.dataset.done = 1; answered++;
      if (k === q.answer) { score++; b.classList.add("right"); } else { b.classList.add("wrong"); opts.children[q.answer].classList.add("right"); }
      c.append(el("div", "meta", (k === q.answer ? "✓ " : "✕ ") + (q.explain || "") + (q.at ? `  (at ${q.at})` : "")));
      sc.textContent = `${score} / ${answered} correct`; }; opts.append(b); });
    c.append(opts); out.append(c);
  });
});
$("#stTrGo").onclick = () => {
  const to = $("#stTo").value.trim(); if (!to) return toast("Type the language to translate into");
  stRun($("#stTrGo"), "/study/translate", { language: to }, r => {
    const c = el("div", "card"); c.append(el("h2", null, "Translated ✓"), el("div", "meta", r.srt));
    const row = el("div", "row"); [["Open subtitles (.srt)", r.srt], ["Open text", r.txt]].forEach(([t, p]) => { const b = el("button", null, t); b.onclick = () => api("/open", { path: p }); row.append(b); });
    c.append(row); $("#stOut").append(c);
  });
};
on("study", ev => { if (page === "study" && ev.msg) { const m = $("#stOut .meta"); if (m) m.textContent = ev.msg; } });
[["#stMd", "md"], ["#stDocx", "docx"], ["#stPdf", "pdf"]].forEach(([id, f]) => $(id).onclick = () => {
  const tj = $("#stPick").value; if (!tj) return toast("Pick a transcript first"); exportDoc(tj, f, $(id)); });
on("page:study", studyLoad);
