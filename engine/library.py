"""Library: history of transcripts, viewer load/save, and a full-text index of every line (SQLite FTS5)."""
import os, json, glob, sqlite3, threading, time
from . import config
from .server import route, HttpError

DB = os.path.join(config.ROOT, "library.db")
_db_lock = threading.Lock()


def _db():
    c = sqlite3.connect(DB, timeout=10)
    c.execute("CREATE VIRTUAL TABLE IF NOT EXISTS lines USING fts5(text, speaker, path UNINDEXED, start UNINDEXED, end UNINDEXED, tokenize='unicode61 remove_diacritics 2')")
    c.execute("CREATE TABLE IF NOT EXISTS indexed (path TEXT PRIMARY KEY, mtime REAL)")
    return c


def base_of(tj):
    return tj[:-len(".transcript.json")] if tj.endswith(".transcript.json") else os.path.splitext(tj)[0]


def remember(tj):
    def go(c):
        h = [x for x in c.get("history", []) if os.path.normcase(x) != os.path.normcase(tj)]
        c["history"] = ([tj] + h)[:2000]
    config.edit_cfg(go)


def forget(tj):
    config.edit_cfg(lambda c: c.__setitem__("history", [x for x in c.get("history", []) if os.path.normcase(x) != os.path.normcase(tj)]))
    with _db_lock, _db() as c:
        c.execute("DELETE FROM lines WHERE path=?", (tj,)); c.execute("DELETE FROM indexed WHERE path=?", (tj,))


def index_transcript(tj, data=None):
    try:
        if data is None:
            with open(tj, encoding="utf-8") as f: data = json.load(f)
        names = data.get("names") or {}
        rows = [(s["text"], names.get(s.get("speaker")) or s.get("speaker") or "", tj, s["start"], s["end"])
                for s in data.get("segments", [])]
        with _db_lock, _db() as c:
            c.execute("DELETE FROM lines WHERE path=?", (tj,))
            c.executemany("INSERT INTO lines(text, speaker, path, start, end) VALUES (?,?,?,?,?)", rows)
            c.execute("INSERT OR REPLACE INTO indexed VALUES (?,?)", (tj, os.path.getmtime(tj)))
    except Exception as e:
        print("index failed", tj, e)


def backfill():
    """Index transcripts made before the index existed (or edited outside the app)."""
    hs = config.load_cfg().get("history", [])
    with _db_lock, _db() as c: done = dict(c.execute("SELECT path, mtime FROM indexed").fetchall())
    for p in hs:
        try:
            if os.path.isfile(p) and done.get(p) != os.path.getmtime(p): index_transcript(p)
        except OSError: pass


def notes_for(tj):
    """AI outputs saved next to a transcript: '<name> - <action>.md' (and v1 '<name> summary.md')."""
    b = base_of(tj)
    found = glob.glob(glob.escape(b) + " - *.md") + glob.glob(glob.escape(b) + " summary.md")
    return sorted({p for p in found if not p.endswith(" - export.md")})


def history():
    out = []
    for p in config.load_cfg().get("history", []):
        try:
            with open(p, encoding="utf-8") as f: d = json.load(f)
        except (OSError, ValueError): continue
        segs = d.get("segments", [])
        names = d.get("names") or {}
        spk = list(dict.fromkeys(names.get(s["speaker"]) or s["speaker"] for s in segs if s.get("speaker")))
        out.append({"path": p, "media": d.get("media"), "name": os.path.basename(d.get("media") or p),
                    "created": d.get("created") or os.path.getmtime(p), "lines": len(segs),
                    "duration": segs[-1]["end"] if segs else 0, "speakers": spk, "language": d.get("language"),
                    "source": d.get("source"), "model": d.get("model"), "notes": notes_for(p)})
    return out


def load(tj):
    if not tj.endswith(".transcript.json") or not os.path.isfile(tj): raise HttpError(404, "Transcript not found")
    with open(tj, encoding="utf-8") as f: return json.load(f)


def as_text(tj, data=None, timestamps=True):
    """Plain 'mm:ss Speaker: text' rendering used for AI prompts and exports."""
    d = data or load(tj)
    names = d.get("names") or {}
    out = []
    for s in d.get("segments", []):
        spk = names.get(s.get("speaker")) or s.get("speaker")
        t = int(s["start"]); stamp = f"[{t // 3600:d}:{t // 60 % 60:02d}:{t % 60:02d}] " if timestamps else ""
        out.append(f"{stamp}{spk + ': ' if spk else ''}{s['text']}")
    return "\n".join(out)


def save(tj, segments, names):
    from .transcribe import write_outputs
    d = load(tj)
    segs = [(float(s["start"]), float(s["end"]), str(s["text"]).strip(), s.get("speaker"))
            for s in segments if str(s.get("text", "")).strip()]
    job = {"path": d["media"], "segs": segs, "names": {k: v for k, v in (names or {}).items() if v},
           "lang_detected": d.get("language"), "source": d.get("source"), "created": d.get("created"),
           "model": d.get("model"), "formats": "both"}
    return write_outputs(job)


def search(q, limit=100):
    q = q.strip()
    if not q: return []
    # quote each word so punctuation can't break FTS syntax; prefix-match the last word
    words = [w.replace('"', '') for w in q.split() if w.replace('"', '')]
    expr = " ".join(f'"{w}"' for w in words[:-1]) + (f' "{words[-1]}"*' if words else "")
    with _db_lock, _db() as c:
        rows = c.execute("SELECT path, start, end, speaker, snippet(lines, 0, '[[', ']]', '…', 14), bm25(lines) "
                         "FROM lines WHERE lines MATCH ? ORDER BY bm25(lines) LIMIT ?", (expr, limit)).fetchall()
    known = {p: os.path.basename(base_of(p)) for p in config.load_cfg().get("history", [])}
    return [{"path": p, "name": known.get(p, os.path.basename(base_of(p))), "start": s, "end": e, "speaker": spk,
             "snippet": snip, "score": sc} for p, s, e, spk, snip, sc in rows if os.path.isfile(p)]


@route("GET", "/history")
def _history(req): return history()


@route("GET", "/transcript")
def _transcript(req): return load(req.q.get("path", ""))


@route("POST", "/transcript/save")
def _save(req):
    b = req.json()
    return {"out": save(b.get("path", ""), b.get("segments", []), b.get("names", {}))}


@route("POST", "/transcript/forget")
def _forget(req):
    forget(req.json().get("path", ""))


@route("GET", "/search")
def _search(req): return search(req.q.get("q", ""), int(req.q.get("limit", 100)))


@route("GET", "/notes")
def _notes(req):
    p = req.q.get("path", "")
    if not p.endswith(".md") or not os.path.isfile(p): raise HttpError(404, "Note not found")
    with open(p, encoding="utf-8") as f: return {"path": p, "text": f.read()}


def start():
    threading.Thread(target=backfill, daemon=True).start()
