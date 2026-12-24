"""About page: engine settings endpoints and the 'what works' checklist."""
import os, re, sys, shutil, platform, importlib.metadata as md
from . import config, osutil
from .server import route, HttpError

VERSION = "2.4.1"


def _ver(pkg):
    try: return md.version(pkg)
    except md.PackageNotFoundError: return None


def check(id, title, ok, detail, fix=None, level=None, help=None):
    return {"id": id, "title": title, "status": level or ("ok" if ok else "error"), "detail": detail,
            "fix": None if ok else fix, "help": help}


def missing_parts():
    """What requirements.txt asks for and this Python lacks (or has in a version that doesn't fit)."""
    try: from packaging.requirements import Requirement
    except ImportError: Requirement = None
    out = []
    for line in open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "requirements.txt"), encoding="utf-8"):
        line = line.split("#")[0].strip()
        if not line or line.startswith("-"): continue
        if not Requirement:   # a bare Python: nothing is installed yet
            name = re.split(r"[<>=!~;\[ ]", line)[0]
            if not _ver(name) and name not in out: out.append(name)
            continue
        r = Requirement(line)
        if r.marker and not r.marker.evaluate(): continue
        v = _ver(r.name)
        # CPU-only computers may leave the NVIDIA libraries out
        if not v and r.name.startswith("nvidia-") and _ver("faster-whisper"): continue
        if not v or not r.specifier.contains(v, prereleases=True): out.append(r.name)
    return out


def checks():
    out = []
    out.append(check("python", "Python", True, f"{platform.python_version()} · {sys.executable}"))
    fw = _ver("faster-whisper")
    out.append(check("whisper", "Whisper engine (faster-whisper)", bool(fw), f"faster-whisper {fw}, ctranslate2 {_ver('ctranslate2')}" if fw else "not installed",
                     "pip install faster-whisper"))
    try:
        import ctranslate2
        n = ctranslate2.get_cuda_device_count()
    except Exception: n = 0
    gpu = None
    if n:
        try:
            import torch
            gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else None
        except Exception: pass
    out.append(check("gpu", "GPU (CUDA)", n > 0, f"{n} CUDA device(s)" + (f" · {gpu}" if gpu else "") if n else "No CUDA GPU found - transcription runs on CPU (much slower)",
                     "Install an NVIDIA driver and the CUDA wheels: pip install nvidia-cublas-cu12 nvidia-cudnn-cu12",
                     level=None if n else "warn", help="gpu"))
    ff = shutil.which("ffmpeg")
    out.append(check("ffmpeg", "ffmpeg", bool(ff), ff or "not on PATH - needed for URL import and exports",
                     osutil.FFMPEG_FIX, level=None if ff else "warn"))
    pa = _ver("pyannote.audio"); tok = bool(config.secret("hf_token.txt"))
    out.append(check("speakers", "Identify speakers (pyannote)", bool(pa and tok),
                     f"pyannote {pa}" + (" · Hugging Face token set" if tok else " · no Hugging Face token") if pa else "pyannote.audio not installed",
                     "Add a Hugging Face token in Settings → Transcription and accept the model's terms" if pa else "pip install pyannote.audio",
                     level=None if pa and tok else "warn", help="speakers"))
    yt = _ver("yt-dlp")
    out.append(check("yt", "Links (yt-dlp)", bool(yt), f"yt-dlp {yt}" if yt else "not installed", "pip install yt-dlp",
                     level=None if yt else "warn", help="import"))
    from .models import installed
    inst = installed()
    eng = config.engine_settings()
    has_default = any(m["id"] == eng["model"] or m["name"] == eng["model"] for m in inst) or os.path.isdir(eng["model"])
    out.append(check("model", "Default model", has_default, f"{eng['model']} " + ("installed" if has_default else "not downloaded yet - it downloads on first use"),
                     "Settings → Models → Download", level=None if has_default else "warn", help="models"))
    out.append(check("models", "Installed models", bool(inst), ", ".join(m["name"] for m in inst) or "none", level=None if inst else "warn"))
    from . import ai
    for p in ai.configured():
        out.append(check(f"ai-{p['id']}", f"AI · {p['label']}", True, f"key set · default model {p.get('model') or '—'}", help="ai"))
    if not ai.configured():
        out.append(check("ai", "AI providers", False, "No AI provider set up", "Settings → AI: add a key for Anthropic, OpenAI, Gemini, …", level="warn", help="ai"))
    lib = len(config.load_cfg().get("history", []))
    out.append(check("library", "Library", True, f"{lib} transcript(s)"))
    return {"version": VERSION, "checks": out}


@route("GET", "/health")
def _health(req): return {"ok": True, "pid": os.getpid(), "version": VERSION}


@route("GET", "/about/parts")
def _parts(req): return {"missing": missing_parts()}


@route("GET", "/about/checks")
def _checks(req): return checks()


@route("GET", "/engine/settings")
def _get(req): return {"values": config.engine_settings(), "defaults": config.ENGINE_DEFAULTS}


@route("POST", "/engine/settings")
def _set(req):
    b = req.json().get("values", {})
    bad = [k for k in b if k not in config.ENGINE_DEFAULTS]
    if bad: raise HttpError(400, f"Unknown setting(s): {', '.join(bad)}")
    for k, v in b.items():   # light type check against the default
        d = config.ENGINE_DEFAULTS[k]
        if isinstance(d, bool) and not isinstance(v, bool): raise HttpError(400, f"{k} must be on/off")
        if isinstance(d, (int, float)) and not isinstance(d, bool) and not isinstance(v, (int, float)): raise HttpError(400, f"{k} must be a number")
        if isinstance(d, list) and not isinstance(v, list): raise HttpError(400, f"{k} must be a list")
    before = config.engine_settings()
    config.edit_cfg(lambda c: c.setdefault("engine", {}).update(b))
    after = config.engine_settings()
    if any(before[k] != after[k] for k in ("device", "compute_type", "models_dir")):
        from .transcribe import unload_models
        unload_models()
    return {"values": after, "defaults": config.ENGINE_DEFAULTS}


@route("POST", "/engine/reset")
def _reset(req):
    keys = req.json().get("keys") or list(config.ENGINE_DEFAULTS)
    config.edit_cfg(lambda c: [c.setdefault("engine", {}).pop(k, None) for k in keys])
    return {"values": config.engine_settings()}
