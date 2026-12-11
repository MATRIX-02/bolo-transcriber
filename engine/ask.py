"""Ask your library: find the relevant moments across all transcripts, then answer with [n] citations."""
import os, re, json, sqlite3
from . import config, ai
from .server import route, HttpError
from .library import _db, _db_lock, base_of

STOP = set("""a an the and or but if then of to in on at for from by with about as is are was were be been being do does did
have has had i you he she it we they me him her us them my your his its our their this that these those what which who whom
whose when where why how all any some no not can could should would will shall may might must just so than too very also
there here into over under again more most other such only own same few each both between during before after above below
up down out off tell say said says talk talked discuss discussed mention mentioned anything something everything kya hai
ki ka ke ko se me mein aur ye wo""".split())


def keywords(q):
    words = re.findall(r"[\w']+", q.lower())
    return [w for w in words if w not in STOP and len(w) > 1][:12]


def retrieve(question, paths=None, budget_tokens=60_000, window=45.0):
    """Top windows (±window s around matching lines) from the most relevant transcripts."""
    kws = keywords(question)
    if not kws: return []
    expr = " OR ".join(f'"{w}"*' if len(w) > 3 else f'"{w}"' for w in kws)
    with _db_lock, _db() as c:
        rows = c.execute("SELECT path, start, end, bm25(lines) FROM lines WHERE lines MATCH ? ORDER BY bm25(lines) LIMIT 400",
                         (expr,)).fetchall()
    if paths: rows = [r for r in rows if r[0] in paths]
    # merge hits into windows per file, keep the best (lowest bm25) score of each window
    wins = {}
    for p, s, e, sc in rows:
        lst = wins.setdefault(p, [])
        for w in lst:
            if s - window <= w["end"] and e + window >= w["start"]:
                w["start"], w["end"] = min(w["start"], s - window), max(w["end"], e + window); w["score"] = min(w["score"], sc); w["hits"] += 1
                break
        else: lst.append({"path": p, "start": max(0, s - window), "end": e + window, "score": sc, "hits": 1})
    ranked = sorted((w for lst in wins.values() for w in lst), key=lambda w: (w["score"] * (1 + 0.15 * w["hits"])))
    out, used, cache = [], 0, {}
    for w in ranked:
        p = w["path"]
        if p not in cache:
            try:
                with open(p, encoding="utf-8") as f: cache[p] = json.load(f)
            except (OSError, ValueError): continue
        d = cache[p]; names = d.get("names") or {}
        lines = []
        for s in d.get("segments", []):
            if s["end"] >= w["start"] and s["start"] <= w["end"]:
                t = int(s["start"]); spk = names.get(s.get("speaker")) or s.get("speaker")
                lines.append(f"[{t // 3600}:{t // 60 % 60:02d}:{t % 60:02d}] {spk + ': ' if spk else ''}{s['text']}")
        text = "\n".join(lines)
        cost = ai.est_tokens(text)
        if used + cost > budget_tokens: continue
        used += cost
        out.append({"n": len(out) + 1, "path": p, "name": os.path.basename(d.get("media") or base_of(p)),
                    "start": w["start"], "end": w["end"], "created": d.get("created"), "text": text})
        if len(out) >= 40: break
    return out


@route("POST", "/ask")
def _ask(req):
    b = req.json(); q = (b.get("question") or "").strip()
    if not q: raise HttpError(400, "Type a question")
    try:
        pid, mdl, _ = ai.resolve(b.get("provider"), b.get("model"))
        budget = min(120_000, int(ai.context_window(pid, mdl) * 0.6))
        src = retrieve(q, b.get("paths"), budget)
        if not src:
            return {"answer": "I couldn't find anything about that in your transcripts. Try different words (names, topics, or phrases that were actually said).",
                    "sources": []}
        import datetime
        blocks = "\n\n".join(
            f'<source n="{s["n"]}" file="{s["name"]}" recorded="{datetime.datetime.fromtimestamp(s["created"]).strftime("%Y-%m-%d") if s.get("created") else "?"}">\n{s["text"]}\n</source>'
            for s in src)
        system = ("You answer questions about the user's own recordings (classes, meetings, calls) using ONLY the transcript excerpts "
                  "below. Excerpts come from speech recognition, so silently fix obvious mishearings. After each fact, cite the source "
                  "and time like [3 @ 0:12:40]. If the excerpts don't contain the answer, say so plainly instead of guessing. "
                  "Answer in the language of the question.\n\n" + blocks)
        msgs = list(b.get("history") or []) + [{"role": "user", "content": q}]
        text, used, _ = ai.complete(msgs, system=system, provider=pid, model=mdl)
        return {"answer": text, "model": used, "sources": [{k: s[k] for k in ("n", "path", "name", "start", "end")} for s in src]}
    except ai.AIError as e:
        raise HttpError(502, str(e))
