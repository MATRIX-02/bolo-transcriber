"""Model manager: Whisper catalog, installed models, downloads with progress, delete, custom repos and folders."""
import os, time, shutil, threading, traceback
from . import config
from .server import route, broadcast, HttpError

ALLOW = ["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"]
# name -> (HF repo, approx size MB, note)
CATALOG = {
    "tiny": ("Systran/faster-whisper-tiny", 75, "Fastest, lowest accuracy. Good for testing."),
    "base": ("Systran/faster-whisper-base", 145, "Very fast, rough accuracy."),
    "small": ("Systran/faster-whisper-small", 485, "Fast. Good for the live transcript."),
    "medium": ("Systran/faster-whisper-medium", 1530, "Balanced speed and accuracy."),
    "large-v2": ("Systran/faster-whisper-large-v2", 3090, "Very accurate, older version."),
    "large-v3": ("Systran/faster-whisper-large-v3", 3090, "Most accurate. Best for Hindi. Needs a GPU for good speed."),
    "large-v3-turbo": ("mobiuslabsgmbh/faster-whisper-large-v3-turbo", 1620, "Nearly large-v3 accuracy, ~4x faster."),
    "hinglish": ("abhayhadez/anchor-hinglish-apex-ct2", 819, "Hindi and English mixed, written in English letters. Used when the spoken language is Hinglish."),
    "distil-large-v3": ("Systran/faster-distil-whisper-large-v3", 1510, "Fast, English only."),
    "distil-large-v3.5": ("distil-whisper/distil-large-v3.5-ct2", 1510, "Fast, English only, newer."),
    "small.en": ("Systran/faster-whisper-small.en", 485, "English only."),
    "medium.en": ("Systran/faster-whisper-medium.en", 1530, "English only."),
}
# Oriserve/Whisper-Hindi2Hinglish-Apex (Apache 2.0) in the format Bolo needs. Fixed to the version compared with the original.
PINNED = {"abhayhadez/anchor-hinglish-apex-ct2": "e41e8d4018b2db4455e5945ea2384913c6c82029"}
_dl = {}   # repo -> {"progress", "status", "error"}
_dl_lock = threading.Lock()


def cache_dir():
    d = config.engine_settings()["models_dir"]
    return d or None


def repo_of(name):
    if name in CATALOG: return CATALOG[name][0]
    return name if "/" in name and not os.path.isdir(name) else None


def have(name):
    """Downloaded already? (without looking through the whole cache)"""
    from huggingface_hub import try_to_load_from_cache
    repo = repo_of(name)
    return os.path.isdir(name) or bool(repo) and isinstance(try_to_load_from_cache(repo, "model.bin", cache_dir=cache_dir(), revision=PINNED.get(repo)), str)


def installed():
    """Downloaded Whisper models (CTranslate2) in the cache."""
    from huggingface_hub import scan_cache_dir
    try: info = scan_cache_dir(cache_dir())
    except Exception: return []
    by_repo = {v[0]: k for k, v in CATALOG.items()}
    out = []
    for r in info.repos:
        if r.repo_type != "model": continue
        files = {f.file_name for rev in r.revisions for f in rev.files}
        if "model.bin" not in files: continue   # not a faster-whisper model (e.g. pyannote)
        out.append({"id": r.repo_id, "name": by_repo.get(r.repo_id, r.repo_id), "size_mb": round(r.size_on_disk / 1e6),
                    "path": str(r.repo_path)})
    return out


def listing():
    inst = {m["id"]: m for m in installed()}
    eng = config.engine_settings()
    rows = []
    for name, (repo, mb, note) in CATALOG.items():
        rows.append({"name": name, "id": repo, "size_mb": inst.get(repo, {}).get("size_mb") or mb, "note": note,
                     "installed": repo in inst, "download": _dl.get(repo)})
    for repo, m in inst.items():   # custom repos the user downloaded
        if not any(r["id"] == repo for r in rows):
            rows.append({"name": repo, "id": repo, "size_mb": m["size_mb"], "note": "Custom model", "installed": True,
                         "custom": True, "download": _dl.get(repo)})
    for repo, d in _dl.items():
        if not any(r["id"] == repo for r in rows):
            rows.append({"name": repo, "id": repo, "size_mb": None, "note": "Custom model", "installed": False, "custom": True, "download": d})
    return {"models": rows, "default": eng["model"], "live": eng["live_model"], "cache": cache_dir() or _hf_cache()}


def _hf_cache():
    from huggingface_hub import constants
    return constants.HF_HUB_CACHE


def _folder_size(p):
    t = 0
    for root, _, files in os.walk(p):
        for f in files:
            try: t += os.path.getsize(os.path.join(root, f))
            except OSError: pass
    return t


def _download(repo):
    from huggingface_hub import HfApi, snapshot_download
    import fnmatch
    tok = config.secret("hf_token.txt") or None
    try:
        rev = PINNED.get(repo)
        info = HfApi().model_info(repo, revision=rev, files_metadata=True, token=tok)
        names = [s.rfilename for s in info.siblings]
        if "model.bin" not in names:
            raise RuntimeError("This repository is not a faster-whisper (CTranslate2) model - it has no model.bin")
        total = sum((s.size or 0) for s in info.siblings if any(fnmatch.fnmatch(s.rfilename, p) for p in ALLOW)) or 1
        base = os.path.join(cache_dir() or _hf_cache(), "models--" + repo.replace("/", "--"))
        start = _folder_size(base) if os.path.isdir(base) else 0
        done = threading.Event()
        def poll():
            while not done.wait(1):
                got = (_folder_size(base) if os.path.isdir(base) else 0) - start
                with _dl_lock: _dl[repo].update(progress=min(got / total, 0.99))
                broadcast({"type": "model", "id": repo, **_dl[repo]})
        threading.Thread(target=poll, daemon=True).start()
        try: snapshot_download(repo, revision=rev, allow_patterns=ALLOW, cache_dir=cache_dir(), token=tok)
        finally: done.set()
        with _dl_lock: _dl[repo] = {"status": "done", "progress": 1}
    except Exception as e:
        traceback.print_exc()
        with _dl_lock: _dl[repo] = {"status": "error", "progress": 0, "error": str(e)[:300]}
    broadcast({"type": "model", "id": repo, **_dl[repo]})


def start(): pass


@route("GET", "/models")
def _list(req): return listing()


@route("POST", "/models/download")
def _download_route(req):
    name = req.json().get("name", "").strip()
    repo = repo_of(name)
    if not repo: raise HttpError(400, "Enter a catalog name (e.g. small) or a Hugging Face repo id like owner/model")
    with _dl_lock:
        if (_dl.get(repo) or {}).get("status") == "downloading": return {"id": repo}
        _dl[repo] = {"status": "downloading", "progress": 0}
    threading.Thread(target=_download, args=(repo,), daemon=True).start()
    return {"id": repo}


@route("POST", "/models/delete")
def _delete(req):
    from .transcribe import unload_models
    repo = repo_of(req.json().get("name", "")) or req.json().get("name", "")
    m = next((m for m in installed() if m["id"] == repo), None)
    if not m: raise HttpError(404, "Not installed")
    unload_models()
    shutil.rmtree(m["path"], ignore_errors=True)
    with _dl_lock: _dl.pop(repo, None)
    return listing()


@route("POST", "/models/check_folder")
def _check(req):
    p = req.json().get("path", "").strip().strip('"')
    ok = os.path.isfile(os.path.join(p, "model.bin"))
    return {"ok": ok, "error": None if ok else "That folder has no model.bin - it must be a CTranslate2 (faster-whisper) model"}
