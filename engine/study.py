"""Study tools: flashcards, quiz, translation and export (Markdown, Word, PDF) for a transcript."""
import os, re, json, datetime
from . import config, ai, osutil
from .server import route, broadcast, HttpError
from .library import load, as_text, base_of, notes_for
from .transcribe import ts


def _json_from(text):
    """Pull the first JSON array/object out of a model answer (tolerates ``` fences and chatter)."""
    t = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    for o, c in (("[", "]"), ("{", "}")):
        i, j = t.find(o), t.rfind(c)
        if i != -1 and j > i:
            try: return json.loads(t[i:j + 1])
            except ValueError: continue
    raise ai.AIError("The AI didn't return valid JSON - try again or use a stronger model")


def _gen(tj, instruction, b):
    d = load(tj)
    text, used, _ = ai.ask_transcript(as_text(tj, d), instruction, None, b.get("provider"), b.get("model"))
    return _json_from(text), used


@route("POST", "/study/flashcards")
def _cards(req):
    b = req.json(); n = max(3, min(100, int(b.get("count") or 20))); lang = b.get("language") or "the transcript's main language (English if mixed)"
    try:
        data, used = _gen(b.get("transcript", ""),
            f"Make {n} study flashcards from the important facts, rules, definitions, examples and feedback in this session. "
            f"Write them in {lang}. Return ONLY a JSON array of objects: "
            '{"front": "question or term", "back": "answer, short", "at": "h:mm:ss timestamp where it was taught"}', b)
        cards = [{"front": str(c.get("front", "")), "back": str(c.get("back", "")), "at": str(c.get("at", ""))}
                 for c in (data if isinstance(data, list) else data.get("cards", [])) if c.get("front")]
        return {"cards": cards, "model": used}
    except ai.AIError as e: raise HttpError(502, str(e))


@route("POST", "/study/quiz")
def _quiz(req):
    b = req.json(); n = max(3, min(50, int(b.get("count") or 10))); lang = b.get("language") or "the transcript's main language (English if mixed)"
    try:
        data, used = _gen(b.get("transcript", ""),
            f"Write a {n}-question multiple-choice quiz that checks understanding of this session (not trivia about who spoke). "
            f"Write it in {lang}. Return ONLY a JSON array of objects: "
            '{"q": "question", "options": ["A", "B", "C", "D"], "answer": 0, "explain": "why, one sentence", "at": "h:mm:ss"} '
            "where answer is the index of the correct option. Vary the position of the correct option.", b)
        qs = []
        for x in (data if isinstance(data, list) else data.get("questions", [])):
            opts = [str(o) for o in x.get("options", [])][:6]
            try: a = int(x.get("answer", 0))
            except (TypeError, ValueError): a = 0
            if x.get("q") and len(opts) >= 2 and 0 <= a < len(opts):
                qs.append({"q": str(x["q"]), "options": opts, "answer": a, "explain": str(x.get("explain", "")), "at": str(x.get("at", ""))})
        return {"questions": qs, "model": used}
    except ai.AIError as e: raise HttpError(502, str(e))


@route("POST", "/study/translate")
def _translate(req):
    """Translate every line, keeping timings: writes '<name>.<language>.srt' and '.txt'."""
    b = req.json(); tj = b.get("transcript", ""); lang = (b.get("language") or "").strip()
    if not lang: raise HttpError(400, "Choose a language")
    d = load(tj); names = d.get("names") or {}
    segs = d.get("segments", [])
    out, batch = [], 120
    try:
        for i in range(0, len(segs), batch):
            part = segs[i:i + batch]
            broadcast({"type": "study", "msg": f"Translating lines {i + 1}-{i + len(part)} of {len(segs)}…"})
            numbered = "\n".join(f"{k}\t{s['text']}" for k, s in enumerate(part))
            text, _, _ = ai.complete([{"role": "user", "content":
                f"Translate each numbered line into {lang}. The lines are consecutive speech-recognition output from one recording, "
                f"so use context and fix obvious mishearings. Keep the numbering: answer with exactly {len(part)} lines, each "
                f"'<number><TAB><translation>', nothing else.\n\n{numbered}"}], provider=b.get("provider"), model=b.get("model"))
            got = {}
            for ln in text.splitlines():
                m = re.match(r"\s*(\d+)\s*[\t:.)\-]\s*(.*)", ln)
                if m: got[int(m.group(1))] = m.group(2).strip()
            out += [got.get(k) or s["text"] for k, s in enumerate(part)]
    except ai.AIError as e: raise HttpError(502, str(e))
    safe = re.sub(r'[<>:"/\\|?*]', "", lang)[:30]
    base = f"{base_of(tj)}.{safe}"
    lab = lambda s: f"{names.get(s.get('speaker')) or s.get('speaker')}: " if s.get("speaker") else ""
    with open(base + ".srt", "w", encoding="utf-8") as f:
        for n, (s, t) in enumerate(zip(segs, out), 1): f.write(f"{n}\n{ts(s['start'], 1)} --> {ts(s['end'], 1)}\n{lab(s)}{t}\n\n")
    with open(base + ".txt", "w", encoding="utf-8") as f:
        f.write(f"Language: {lang} (translated)\n\n")
        for s, t in zip(segs, out): f.write(f"[{ts(s['start'])} -> {ts(s['end'])}] {lab(s)}{t}\n")
    broadcast({"type": "study", "msg": ""})
    return {"srt": base + ".srt", "txt": base + ".txt"}


# ---------- export ----------
def _doc_parts(tj, include_notes=True, include_transcript=True):
    d = load(tj)
    title = os.path.basename(d.get("media") or base_of(tj))
    when = datetime.datetime.fromtimestamp(d.get("created") or os.path.getmtime(tj)).strftime("%Y-%m-%d %H:%M")
    notes = []
    if include_notes:
        for p in notes_for(tj):
            with open(p, encoding="utf-8") as f: notes.append((os.path.basename(p)[len(os.path.basename(base_of(tj))) + 3:-3] or "Notes", f.read()))
    lines = []
    if include_transcript:
        names = d.get("names") or {}
        for s in d.get("segments", []):
            lines.append((ts(s["start"])[:8], names.get(s.get("speaker")) or s.get("speaker") or "", s["text"]))
    return title, when, d.get("language"), notes, lines


def _md(path, title, when, lang, notes, lines):
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"# {title}\n\n*{when} · language: {lang or '?'}*\n\n")
        for name, text in notes: f.write(f"## {name}\n\n{text.strip()}\n\n")
        if lines:
            f.write("## Transcript\n\n")
            for t, spk, text in lines: f.write(f"`{t}` {'**' + spk + ':** ' if spk else ''}{text}  \n")


def _docx(path, title, when, lang, notes, lines):
    from docx import Document
    from docx.shared import Pt, RGBColor
    doc = Document()
    doc.add_heading(title, 0)
    p = doc.add_paragraph(f"{when} · language: {lang or '?'}"); p.runs[0].italic = True
    def md_para(line):
        h = re.match(r"^(#{1,4})\s+(.*)", line)
        if h: doc.add_heading(h.group(2), min(len(h.group(1)) + 1, 4)); return
        if line.startswith(("- ", "* ")): para = doc.add_paragraph(style="List Bullet"); line = line[2:]
        elif re.match(r"^\d+\.\s", line): para = doc.add_paragraph(style="List Number"); line = re.sub(r"^\d+\.\s", "", line)
        elif line.startswith("> "): para = doc.add_paragraph(style="Quote"); line = line[2:]
        else: para = doc.add_paragraph()
        for i, chunk in enumerate(re.split(r"\*\*(.+?)\*\*", line)):
            if chunk: para.add_run(chunk).bold = bool(i % 2)
    for name, text in notes:
        doc.add_heading(name, 1)
        for ln in text.splitlines():
            if ln.strip() and ln.strip() != "---": md_para(ln.rstrip())
    if lines:
        doc.add_heading("Transcript", 1)
        for t, spk, text in lines:
            para = doc.add_paragraph()
            r = para.add_run(t + "  "); r.font.size = Pt(8); r.font.color.rgb = RGBColor(0x88, 0x88, 0x88)
            if spk: para.add_run(spk + ": ").bold = True
            para.add_run(text)
            para.paragraph_format.space_after = Pt(2)
    doc.save(path)


def _pdf(path, title, when, lang, notes, lines):
    from fpdf import FPDF
    pdf = FPDF(); pdf.set_auto_page_break(True, 15); pdf.add_page()
    regular, bold, extra = osutil.pdf_fonts()
    if not (os.path.isfile(regular) and os.path.isfile(bold)): raise HttpError(500, "PDF export found no TrueType font - install DejaVu or Liberation fonts, or export to Word")
    pdf.add_font("body", "", regular); pdf.add_font("body", "B", bold)
    fb = []
    for i, p in enumerate(extra):   # Hindi, symbols, CJK
        if os.path.isfile(p):
            try: pdf.add_font(f"fb{i}", "", p); fb.append(f"fb{i}")
            except Exception: pass
    if fb: pdf.set_fallback_fonts(fb, exact_match=False)   # headings too: these fonts have no bold here
    W = pdf.epw
    _mc = pdf.multi_cell
    pdf.multi_cell = lambda w, h, txt, **kw: _mc(w, h, txt, new_x="LMARGIN", new_y="NEXT", **kw)   # one block per line
    pdf.set_font("body", "B", 18); pdf.multi_cell(W, 9, title); pdf.set_font("body", "", 9)
    pdf.set_text_color(120); pdf.multi_cell(W, 6, f"{when} · language: {lang or '?'}"); pdf.set_text_color(0); pdf.ln(3)
    for name, text in notes:
        pdf.set_font("body", "B", 14); pdf.multi_cell(W, 8, name); pdf.set_font("body", "", 10.5)
        for ln in text.splitlines():
            s = ln.rstrip()
            if not s or s == "---": pdf.ln(2); continue
            h = re.match(r"^(#{1,4})\s+(.*)", s)
            if h: pdf.set_font("body", "B", 13 - len(h.group(1))); pdf.multi_cell(W, 7, h.group(2)); pdf.set_font("body", "", 10.5); continue
            s = re.sub(r"^[-*]\s", "•  ", s)
            pdf.multi_cell(W, 5.5, s, markdown=True)
        pdf.ln(3)
    if lines:
        pdf.set_font("body", "B", 14); pdf.multi_cell(W, 8, "Transcript")
        for t, spk, text in lines:
            pdf.set_font("body", "", 9.5)
            pdf.multi_cell(W, 5, f"{t}  " + (f"**{spk}:** " if spk else "") + text.replace("**", ""), markdown=True)
    pdf.output(path)


@route("POST", "/study/export")
def _export(req):
    b = req.json(); tj = b.get("transcript", ""); fmt = b.get("format", "md")
    if fmt not in ("md", "docx", "pdf"): raise HttpError(400, "Format must be md, docx or pdf")
    parts = _doc_parts(tj, b.get("notes", True), b.get("transcript_text", True))
    path = f"{base_of(tj)} - export.{fmt}"
    try: {"md": _md, "docx": _docx, "pdf": _pdf}[fmt](path, *parts)
    except PermissionError: raise HttpError(409, f"Close {os.path.basename(path)} first (it's open in another program)")
    return {"path": path}


@route("POST", "/study/save_cards")
def _save_cards(req):
    """Flashcards as Anki-importable CSV (front, back) next to the transcript."""
    import csv
    b = req.json(); tj = b.get("transcript", "")
    load(tj)
    path = f"{base_of(tj)} - flashcards.csv"
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        for c in b.get("cards", []): w.writerow([c.get("front", ""), c.get("back", "") + (f" ({c['at']})" if c.get("at") else "")])
    return {"path": path}
