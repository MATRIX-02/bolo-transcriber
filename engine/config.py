"""config.json access, the engine settings schema, and module switches."""
import os, json, threading, copy

CODE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Data (config, keys, library index): the user's data folder (e.g. %APPDATA%\Transcriber) when installed, the checkout folder in development.
ROOT = os.environ.get("TRANSCRIBER_DATA") or CODE
os.makedirs(ROOT, exist_ok=True)
CFG =os.environ.get("TRANSCRIBER_CONFIG") or os.path.join(ROOT, "config.json")
cfg_lock = threading.RLock()

# Every transcription knob. The Settings page shows the first group simply and the rest under "Advanced".
ENGINE_DEFAULTS = {
    # simple
    "model": "large-v3",              # catalog name, any Hugging Face repo id, or a local folder
    "language": "",                   # "" = auto-detect
    "device": "auto",                 # auto | cuda | cpu
    # advanced
    "compute_type": "auto",           # auto | float16 | int8_float16 | int8 | float32
    "batched": True,                  # fast batched pipeline when not identifying speakers
    "batch_size": 16,
    "beam_size": 5,
    "temperature": 0.0,
    "vad_filter": True,
    "vad_threshold": 0.5,
    "vad_min_silence_ms": 2000,
    "condition_on_previous_text": False,
    "initial_prompt": "",             # names / jargon to bias spelling
    "hallucinations": ["thank you for watching.", "thanks for watching!", "thanks for watching.",
                       "please subscribe.", "subscribe to my channel."],
    "collapse_repeats": 3,            # collapse runs of N+ identical lines (Whisper loops); 0 = off
    "diarization_pipeline": "pyannote/speaker-diarization-community-1",
    "min_speakers": 0,                # 0 = let the model decide
    "max_speakers": 0,
    "live_model": "small",
    "models_dir": "",                 # "" = Hugging Face cache
}

MODULE_DEFAULTS = {
    "watch": {"enabled": False, "active": True},
}


def load_cfg():
    try:
        with open(CFG, encoding="utf-8") as f: return json.load(f)
    except Exception: return {}


def save_cfg(c):
    tmp = CFG + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f: json.dump(c, f, indent=1, ensure_ascii=False)
    os.replace(tmp, CFG)


def edit_cfg(fn):
    """Load, change, save under the lock. fn(cfg) may return a value."""
    with cfg_lock:
        c = load_cfg(); r = fn(c); save_cfg(c); return r


def engine_settings(c=None):
    c = c if c is not None else load_cfg()
    s = copy.deepcopy(ENGINE_DEFAULTS)
    for k, v in (c.get("engine") or {}).items():
        if k in s and v is not None: s[k] = v
    if "live_model" in c and "live_model" not in (c.get("engine") or {}): s["live_model"] = c["live_model"]  # v1 key
    return s


def whisper_choice(model, language):
    """(model, Whisper's language code) for what the user chose. Whisper knows no Hinglish: that is a model of its own,
    which writes Hindi in English letters and has to be told the language is English."""
    if language == "hinglish" and "hinglish" not in model.lower(): model = "hinglish"
    return (model, "en") if "hinglish" in model.lower() else (model, language or None)


def modules(c=None):
    c = c if c is not None else load_cfg()
    m = copy.deepcopy(MODULE_DEFAULTS)
    for k, v in (c.get("modules") or {}).items():
        if k in m and isinstance(v, dict): m[k].update(v)
    return m


def module_on(name, c=None):
    return bool(modules(c).get(name, {}).get("enabled"))


def secret(name):
    try:
        with open(os.path.join(ROOT, name), encoding="utf-8") as f: return f.read().strip()
    except OSError: return ""


def migrate():
    """v1 -> v2: module switches, engine block, drop the Gemini summary settings."""
    def go(c):
        if "modules" not in c:
            c["modules"] = copy.deepcopy(MODULE_DEFAULTS)
            c["modules"]["watch"]["enabled"] = bool(c.get("watch"))
        c.setdefault("watch", [])
        for w in c["watch"]: (w.get("settings") or {}).pop("summarize", None)
        for k in ("settings",):
            (c.get("agent") or {}).get(k, {}).pop("summarize", None)
        (c.get("defaults") or {}).pop("summarize", None)
    edit_cfg(go)
