"""AI providers: one `complete()` for Anthropic, OpenAI, Gemini, OpenRouter and any OpenAI-compatible server.

Keys live in ai_keys.json next to config.json (never sent back to the UI in full).
Settings in config.json -> "ai": {"default": {"provider", "model"}, "providers": {id: {"model", "base_url"}},
"actions": [{"id", "name", "prompt"}], "max_tokens"}.
"""
import os, json, time, threading, urllib.request, urllib.error
from . import config
from .server import route, HttpError

KEYS = os.path.join(config.ROOT, "ai_keys.json")
_keys_lock = threading.Lock()

PROVIDERS = {
    "anthropic": {"label": "Anthropic (Claude)", "model": "claude-opus-5-5", "key_url": "https://console.anthropic.com/settings/keys",
                  "needs_key": True},
    "openai": {"label": "OpenAI", "model": "", "base_url": "https://api.openai.com/v1",
               "key_url": "https://platform.openai.com/api-keys", "needs_key": True},
    "gemini": {"label": "Google Gemini", "model": "", "base_url": "https://generativelanguage.googleapis.com/v1beta",
               "key_url": "https://aistudio.google.com/apikey", "needs_key": True},
    "openrouter": {"label": "OpenRouter (many models)", "model": "", "base_url": "https://openrouter.ai/api/v1",
                   "key_url": "https://openrouter.ai/keys", "needs_key": True},
    "custom": {"label": "OpenAI-compatible (Ollama, LM Studio, Groq, …)", "model": "", "base_url": "http://localhost:11434/v1",
               "key_url": "", "needs_key": False},
}
# Claude models that accept the server-side refusal fallback (a declined request is retried on another model).
FALLBACK_MODELS = {"claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"}
_ctx_cache = {}   # (provider, model) -> context window in tokens


class AIError(Exception): pass


# ---------- keys & settings ----------
def _load_keys():
    try:
        with open(KEYS, encoding="utf-8") as f: return json.load(f)
    except (OSError, ValueError): return {}


def key_for(pid):
    k = _load_keys().get(pid, "")
    if not k and pid == "gemini": k = config.secret("gemini_key.txt")   # v1 key file
    if not k and pid == "anthropic": k = os.environ.get("ANTHROPIC_API_KEY", "")
    return k


def set_key(pid, key):
    with _keys_lock:
        k = _load_keys()
        if key: k[pid] = key.strip()
        else: k.pop(pid, None)
        tmp = KEYS + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f: json.dump(k, f, indent=1)
        os.replace(tmp, KEYS)


def settings(c=None):
    c = c if c is not None else config.load_cfg()
    a = c.get("ai") or {}
    provs = {}
    for pid, d in PROVIDERS.items():
        mine = (a.get("providers") or {}).get(pid, {})
        provs[pid] = {"model": mine.get("model") or d["model"], "base_url": mine.get("base_url") or d.get("base_url", "")}
    return {"default": a.get("default") or {}, "providers": provs, "actions": a.get("actions") or [],
            "max_tokens": int(a.get("max_tokens") or 16000)}


def configured():
    s = settings()
    out = []
    for pid, d in PROVIDERS.items():
        if key_for(pid) or (pid == "custom" and (config.load_cfg().get("ai") or {}).get("providers", {}).get("custom")):
            out.append({"id": pid, "label": d["label"], "model": s["providers"][pid]["model"]})
    return out


def mask(k): return (k[:4] + "…" + k[-4:]) if len(k) > 12 else ("•" * len(k) if k else "")


# ---------- HTTP helper for non-SDK providers ----------
def _http(url, body=None, headers=None, timeout=600):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return json.load(r)
    except urllib.error.HTTPError as e:
        msg = e.read().decode(errors="replace")
        try: j = json.loads(msg); msg = (j.get("error") or {}).get("message") if isinstance(j.get("error"), dict) else j.get("error") or msg
        except ValueError: pass
        hint = {401: "the key is wrong or revoked", 403: "the key has no access to this", 404: "model or URL not found",
                429: "rate limit or no credit left"}.get(e.code, "")
        raise AIError(f"{e.code}{' (' + hint + ')' if hint else ''}: {str(msg)[:300]}")
    except urllib.error.URLError as e:
        raise AIError(f"Can't reach {url.split('/')[2]}: {e.reason}")
    except TimeoutError:
        raise AIError("The AI took too long to answer (timeout)")


# ---------- Anthropic (official SDK) ----------
def _anthropic_client(pid):
    import anthropic
    k = key_for(pid)
    return anthropic.Anthropic(api_key=k) if k else anthropic.Anthropic()   # no key: SDK resolves env / `ant auth login`


def _anthropic_call(fn):
    import anthropic
    try: return fn()
    except anthropic.AuthenticationError: raise AIError("Anthropic: the API key is wrong or revoked")
    except anthropic.PermissionDeniedError as e: raise AIError(f"Anthropic: no permission ({e.message})")
    except anthropic.NotFoundError as e: raise AIError(f"Anthropic: model not found ({e.message})")
    except anthropic.RateLimitError: raise AIError("Anthropic: rate limited or out of credit - try again later")
    except anthropic.BadRequestError as e: raise AIError(f"Anthropic: {e.message}")
    except anthropic.APIStatusError as e: raise AIError(f"Anthropic error {e.status_code}: {e.message}")
    except anthropic.APIConnectionError: raise AIError("Anthropic: network error - check your internet connection")


def _anthropic_complete(model, system, messages, max_tokens):
    client = _anthropic_client("anthropic")
    kw = dict(model=model, max_tokens=max_tokens, messages=messages)
    if system: kw["system"] = system

    def go():
        if model in FALLBACK_MODELS:   # opt in to the server-side refusal fallback
            with client.beta.messages.stream(betas=["server-side-fallback-2026-07-01"], fallbacks="default", **kw) as s:
                return s.get_final_message()
        with client.messages.stream(**kw) as s:   # streaming: long transcripts and answers don't hit HTTP timeouts
            return s.get_final_message()
    msg = _anthropic_call(go)
    if msg.stop_reason == "refusal":
        cat = getattr(getattr(msg, "stop_details", None), "category", None)
        raise AIError("Claude declined this request" + (f" ({cat})" if cat else ""))
    text = "".join(b.text for b in msg.content if b.type == "text").strip()
    if msg.stop_reason == "max_tokens": text += "\n\n*(cut off: raise 'Max answer length' on the AI page)*"
    return text, msg.model


def _anthropic_models():
    client = _anthropic_client("anthropic")
    out = []
    for m in _anthropic_call(lambda: list(client.models.list(limit=100))):
        out.append({"id": m.id, "name": m.display_name or m.id, "context": m.max_input_tokens})
        if m.max_input_tokens: _ctx_cache[("anthropic", m.id)] = m.max_input_tokens
    return out


# ---------- OpenAI-compatible (OpenAI, OpenRouter, custom) ----------
def _oai_headers(pid):
    k = key_for(pid)
    h = {"Authorization": f"Bearer {k}"} if k else {}
    if pid == "openrouter": h.update({"X-Title": "Transcriber"})
    return h


def _oai_complete(pid, base, model, system, messages, max_tokens):
    msgs = ([{"role": "system", "content": system}] if system else []) + messages
    body = {"model": model, "messages": msgs}
    body["max_completion_tokens" if pid == "openai" else "max_tokens"] = max_tokens
    d = _http(base.rstrip("/") + "/chat/completions", body, _oai_headers(pid))
    try:
        ch = d["choices"][0]
        text = (ch["message"].get("content") or "").strip()
    except (KeyError, IndexError): raise AIError(f"Unexpected answer: {str(d)[:200]}")
    if ch.get("finish_reason") == "length": text += "\n\n*(cut off: raise 'Max answer length' on the AI page)*"
    return text, d.get("model", model)


def _oai_models(pid, base):
    d = _http(base.rstrip("/") + "/models", None, _oai_headers(pid), timeout=30)
    out = []
    for m in d.get("data", []):
        ctx = m.get("context_length")
        if ctx: _ctx_cache[(pid, m["id"])] = ctx
        out.append({"id": m["id"], "name": m.get("name") or m["id"], "context": ctx})
    if pid == "openai":   # hide embeddings, audio, image, moderation models
        out = [m for m in out if not any(x in m["id"] for x in ("embedding", "whisper", "tts", "dall-e", "moderation", "audio", "image", "realtime", "transcribe", "search"))]
    return sorted(out, key=lambda m: m["id"])


# ---------- Gemini ----------
def _gemini_complete(base, model, system, messages, max_tokens):
    contents = [{"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["content"]}]} for m in messages]
    body = {"contents": contents, "generationConfig": {"maxOutputTokens": max_tokens}}
    if system: body["systemInstruction"] = {"parts": [{"text": system}]}
    m = model if model.startswith("models/") else f"models/{model}"
    d = _http(f"{base.rstrip('/')}/{m}:generateContent", body, {"x-goog-api-key": key_for("gemini")})
    try:
        cand = d["candidates"][0]
        text = "".join(p.get("text", "") for p in cand["content"]["parts"]).strip()
    except (KeyError, IndexError):
        raise AIError("Gemini returned no text" + (f" ({d.get('promptFeedback', {}).get('blockReason')})" if d.get("promptFeedback") else ""))
    if cand.get("finishReason") == "MAX_TOKENS": text += "\n\n*(cut off: raise 'Max answer length' on the AI page)*"
    return text, d.get("modelVersion", model)


def _gemini_models(base):
    d = _http(f"{base.rstrip('/')}/models?pageSize=200", None, {"x-goog-api-key": key_for("gemini")}, timeout=30)
    out = []
    for m in d.get("models", []):
        if "generateContent" not in m.get("supportedGenerationMethods", []): continue
        mid = m["name"].split("/", 1)[-1]
        if any(x in mid for x in ("tts", "image", "embedding", "audio", "live", "robotics", "computer-use")): continue
        _ctx_cache[("gemini", mid)] = m.get("inputTokenLimit")
        out.append({"id": mid, "name": m.get("displayName") or mid, "context": m.get("inputTokenLimit")})
    return out


# ---------- public API ----------
def resolve(provider=None, model=None):
    s = settings()
    pid = provider or s["default"].get("provider") or (configured()[0]["id"] if configured() else None)
    if not pid: raise AIError("No AI provider set up yet - open the AI page and add a key")
    if pid not in PROVIDERS: raise AIError(f"Unknown provider {pid}")
    if PROVIDERS[pid]["needs_key"] and not key_for(pid) and pid != "anthropic":
        raise AIError(f"No key for {PROVIDERS[pid]['label']} - add it on the AI page")
    mdl = model or (s["default"].get("model") if s["default"].get("provider") == pid else None) or s["providers"][pid]["model"]
    if not mdl: raise AIError(f"Pick a model for {PROVIDERS[pid]['label']} on the AI page")
    return pid, mdl, s["providers"][pid]["base_url"]


def complete(messages, system=None, provider=None, model=None, max_tokens=None):
    """messages: [{"role": "user"|"assistant", "content": str}]. Returns (text, model_used, provider)."""
    pid, mdl, base = resolve(provider, model)
    mt = int(max_tokens or settings()["max_tokens"])
    if pid == "anthropic": text, used = _anthropic_complete(mdl, system, messages, mt)
    elif pid == "gemini": text, used = _gemini_complete(base, mdl, system, messages, mt)
    else: text, used = _oai_complete(pid, base, mdl, system, messages, mt)
    return text, used, pid


def list_models(pid):
    _, _, base = pid, None, settings()["providers"][pid]["base_url"]
    if pid == "anthropic": return _anthropic_models()
    if pid == "gemini": return _gemini_models(base)
    return _oai_models(pid, base)


def context_window(pid, model):
    """Input tokens the model accepts; conservative guess when the provider didn't tell us."""
    if (pid, model) not in _ctx_cache:
        try: list_models(pid)
        except Exception: pass
    return _ctx_cache.get((pid, model)) or (200_000 if pid == "anthropic" else 128_000 if pid != "custom" else 8_000)


def est_tokens(text): return len(text) // 3 + 1   # rough, errs high for safety


# ---------- transcript-aware ask (chunks long transcripts: map, then reduce) ----------
def ask_transcript(transcript_text, question, history=None, provider=None, model=None, system_extra="", progress=None):
    pid, mdl, _ = resolve(provider, model)
    max_out = settings()["max_tokens"]
    budget = max(4_000, int(context_window(pid, mdl) * 0.8) - max_out - est_tokens(question) - 2_000)
    base_sys = ("You help the user work with the transcript of a recording. The transcript comes from speech recognition, "
                "so silently fix obvious mishearings. Lines look like '[h:mm:ss] Speaker: text'. When you refer to a moment, "
                "give its timestamp. Follow the user's instructions about format and language exactly." + (("\n" + system_extra) if system_extra else ""))
    msgs = list(history or []) + [{"role": "user", "content": question}]
    if est_tokens(transcript_text) <= budget:
        return complete(msgs, system=f"{base_sys}\n\n<transcript>\n{transcript_text}\n</transcript>", provider=pid, model=mdl)
    # Too long for one request: take notes from each part, then answer from the notes.
    lines, parts, cur = transcript_text.splitlines(), [], []
    for ln in lines:
        cur.append(ln)
        if est_tokens("\n".join(cur)) > budget: parts.append("\n".join(cur[:-1])); cur = [ln]
    if cur: parts.append("\n".join(cur))
    notes = []
    for i, p in enumerate(parts, 1):
        if progress: progress(f"Reading part {i}/{len(parts)}…")
        t, _, _ = complete([{"role": "user", "content": f"The user will ask: {question}\n\nFrom this part of the transcript, write detailed notes of everything relevant to that request, keeping timestamps, speaker names, examples and exact wording where useful."}],
                           system=f"{base_sys}\n\n<transcript part='{i} of {len(parts)}'>\n{p}\n</transcript>", provider=pid, model=mdl)
        notes.append(f"## Part {i}\n{t}")
    if progress: progress("Combining…")
    return complete(msgs, system=f"{base_sys}\nThe transcript was too long to read at once, so here are detailed notes taken from each part in order. Answer from them.\n\n<notes>\n" + "\n\n".join(notes) + "\n</notes>",
                    provider=pid, model=mdl)


def fill(template, **vars):
    out = template
    for k, v in vars.items(): out = out.replace("{" + k + "}", v or "")
    return out


# ---------- routes ----------
@route("GET", "/ai/settings")
def _get(req):
    s = settings()
    keys = _load_keys()
    s["catalog"] = [{"id": pid, **{k: v for k, v in d.items()}, "has_key": bool(key_for(pid)),
                     "key_hint": mask(keys.get(pid, "") or key_for(pid))} for pid, d in PROVIDERS.items()]
    return s


@route("POST", "/ai/settings")
def _set(req):
    b = req.json()
    for pid, k in (b.get("keys") or {}).items():
        if pid in PROVIDERS: set_key(pid, k)
    def go(c):
        a = c.setdefault("ai", {})
        if "default" in b: a["default"] = {"provider": b["default"].get("provider"), "model": b["default"].get("model")}
        for pid, v in (b.get("providers") or {}).items():
            if pid in PROVIDERS: a.setdefault("providers", {}).setdefault(pid, {}).update({k: v[k] for k in ("model", "base_url") if k in v})
        if "actions" in b:
            a["actions"] = [{"id": x.get("id") or str(int(time.time() * 1000)) + str(i), "name": str(x["name"])[:80], "prompt": str(x["prompt"])}
                            for i, x in enumerate(b["actions"]) if x.get("name") and x.get("prompt")]
        if "max_tokens" in b: a["max_tokens"] = max(256, min(128_000, int(b["max_tokens"])))
    config.edit_cfg(go)
    return _get(req)


@route("POST", "/ai/test")
def _test(req):
    b = req.json(); pid = b.get("provider")
    if pid not in PROVIDERS: raise HttpError(400, "Unknown provider")
    t0 = time.time()
    try:
        models = list_models(pid)
        out = {"ok": True, "models": models, "ms": int((time.time() - t0) * 1000)}
        if b.get("model"):
            text, used, _ = complete([{"role": "user", "content": "Reply with just the word: ready"}], provider=pid, model=b["model"], max_tokens=1000)
            out.update(reply=text[:100], model_used=used)
        return out
    except AIError as e:
        return {"ok": False, "error": str(e)}


@route("GET", "/ai/models")
def _models(req):
    try: return {"models": list_models(req.q.get("provider", ""))}
    except (AIError, KeyError) as e: return {"models": [], "error": str(e)}


@route("POST", "/ai/chat")
def _chat(req):
    """{transcript: path?, messages: [...], action: id?, provider?, model?}. The last message is the new question."""
    from .library import load, as_text
    b = req.json()
    msgs = [m for m in b.get("messages", []) if m.get("content")]
    s = settings()
    action = next((a for a in s["actions"] if a["id"] == b.get("action")), None)
    tj = b.get("transcript")
    try:
        if tj:
            d = load(tj)
            names = d.get("names") or {}
            speakers = ", ".join(dict.fromkeys(names.get(x.get("speaker")) or x.get("speaker") for x in d["segments"] if x.get("speaker")))
            text = as_text(tj, d)
            vars = {"speakers": speakers, "my_name": config.load_cfg().get("my_name", ""),
                    "title": os.path.basename(d.get("media") or tj), "language": d.get("language") or ""}
            if action:
                q = fill(action["prompt"], transcript="(the transcript is provided above)", **vars)
                msgs = msgs + [{"role": "user", "content": q}]
            if not msgs: raise HttpError(400, "Ask something first")
            extra = f"Speakers: {speakers or 'not labelled'}." + (f" The user is {vars['my_name']}." if vars["my_name"] else "")
            reply, used, pid = ask_transcript(text, msgs[-1]["content"], msgs[:-1], b.get("provider"), b.get("model"), extra)
        else:
            if action: msgs = msgs + [{"role": "user", "content": fill(action["prompt"], transcript="")}]
            if not msgs: raise HttpError(400, "Ask something first")
            reply, used, pid = complete(msgs, provider=b.get("provider"), model=b.get("model"))
        return {"reply": reply, "model": used, "provider": pid, "asked": msgs[-1]["content"]}
    except AIError as e:
        raise HttpError(502, str(e))


@route("POST", "/ai/save")
def _save(req):
    """Save an AI answer next to the transcript: '<name> - <title>.md'."""
    from .library import base_of
    b = req.json(); tj = b.get("transcript", "")
    if not tj.endswith(".transcript.json") or not os.path.isfile(tj): raise HttpError(404, "Transcript not found")
    title = "".join(ch for ch in (b.get("title") or "AI notes") if ch not in '<>:"/\\|?*').strip()[:60] or "AI notes"
    p = f"{base_of(tj)} - {title}.md"
    with open(p, "w", encoding="utf-8") as f: f.write(b.get("text", "").rstrip() + f"\n\n---\n*{b.get('model') or 'AI'}*\n")
    return {"path": p}
