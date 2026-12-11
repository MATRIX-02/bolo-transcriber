"""Watch folders module: new media in watched folders is transcribed automatically.

Off unless modules.watch.enabled, and paused unless modules.watch.active. Each folder can be paused too.
"""
import os, time, threading, traceback
from . import config
from .server import route, HttpError
from .jobs import queue_file, MEDIA


def media_in(folder):
    for root, _, files in os.walk(folder):
        for n in files:
            if os.path.splitext(n)[1].lower() in MEDIA: yield os.path.normpath(os.path.join(root, n))


def has_transcript(p):
    from .transcribe import tracks_manifest
    b = os.path.splitext(p)[0]
    return (os.path.exists(b + ".txt") or os.path.exists(b + ".srt") or os.path.exists(b + ".transcript.json")
            or tracks_manifest(p) is not None)   # meeting recordings are queued by their module


def running(c=None):
    m = config.modules(c)["watch"]
    return bool(m["enabled"] and m["active"])


def watcher():
    sizes = {}  # path -> (size, stable_count)
    while True:
        try:
            c = config.load_cfg()
            if running(c):
                new_seen = {}
                for w in c.get("watch", []):
                    if w.get("paused") or not os.path.isdir(w["folder"]): continue
                    seen = set(w.get("seen", []))
                    add = set()
                    for p in media_in(w["folder"]):
                        if p in seen: continue
                        if has_transcript(p): add.add(p); continue
                        try: sz = os.path.getsize(p)
                        except OSError: continue
                        prev = sizes.get(p)
                        sizes[p] = (sz, prev[1] + 1 if prev and prev[0] == sz else 0)
                        if sizes[p][1] < 2: continue          # unchanged for 2 checks (~20 s) = finished copying
                        try: open(p, "rb").close()            # still locked by the recorder?
                        except OSError: continue
                        queue_file(p, w.get("settings", {}), "watch")
                        add.add(p); sizes.pop(p, None)
                    if add: new_seen[w["folder"]] = add
                if new_seen:
                    def go(fresh):
                        for w in fresh.get("watch", []):
                            if w["folder"] in new_seen: w["seen"] = sorted(set(w.get("seen", [])) | new_seen[w["folder"]])
                    config.edit_cfg(go)
        except Exception:
            traceback.print_exc()
        time.sleep(10)


def start():
    threading.Thread(target=watcher, daemon=True).start()


def _find(c, folder):
    w = next((w for w in c.get("watch", []) if os.path.normcase(w["folder"]) == os.path.normcase(folder)), None)
    if not w: raise HttpError(404, "Not a watched folder")
    return w


@route("GET", "/watch/state")
def _state(req):
    c = config.load_cfg()
    folders = []
    for w in c.get("watch", []):
        ok = os.path.isdir(w["folder"])
        pending = sum(1 for p in media_in(w["folder"]) if not has_transcript(p)) if ok else 0
        folders.append({"folder": w["folder"], "settings": w.get("settings", {}), "paused": bool(w.get("paused")),
                        "exists": ok, "untranscribed": pending})
    return {"enabled": config.modules(c)["watch"]["enabled"], "active": running(c), "folders": folders}


@route("POST", "/watch/active")
def _active(req):
    on = bool(req.json().get("on"))
    config.edit_cfg(lambda c: c.setdefault("modules", {}).setdefault("watch", {}).__setitem__("active", on))
    return {"active": on}


@route("POST", "/watch/add")
def _add(req):
    b = req.json(); folder = os.path.normpath(b.get("folder", "").strip().strip('"'))
    if not os.path.isdir(folder): raise HttpError(400, "Folder not found")
    s = {k: b[k] for k in ("model", "language", "batched", "speakers", "formats") if k in b}
    def go(c):
        if any(os.path.normcase(w["folder"]) == os.path.normcase(folder) for w in c.get("watch", [])):
            raise HttpError(400, "Already watching that folder")
        seen = [] if b.get("existing") else sorted(media_in(folder))
        c.setdefault("watch", []).append({"folder": folder, "settings": s, "seen": seen, "paused": False})
    config.edit_cfg(go)


@route("POST", "/watch/pause")
def _pause(req):
    b = req.json()
    config.edit_cfg(lambda c: _find(c, b.get("folder", "")).__setitem__("paused", bool(b.get("paused"))))


@route("POST", "/watch/scan")
def _scan(req):
    c = config.load_cfg(); w = _find(c, req.json().get("folder", ""))
    if not os.path.isdir(w["folder"]): raise HttpError(404, "Folder not found")
    n = sum(1 for p in media_in(w["folder"]) if not has_transcript(p) and queue_file(p, w.get("settings", {}), "watch"))
    return {"queued": n}


@route("POST", "/watch/remove")
def _remove(req):
    folder = req.json().get("folder", "")
    config.edit_cfg(lambda c: c.__setitem__("watch", [w for w in c.get("watch", []) if os.path.normcase(w["folder"]) != os.path.normcase(folder)]))
