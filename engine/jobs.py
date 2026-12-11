"""Job queue: one worker transcribes files in order; progress goes out as SSE 'job' events."""
import os, time, queue, threading
from .server import route, broadcast, HttpError
from . import config

jobs, jobs_lock = {}, threading.Lock()
work_q = queue.Queue()
HIDDEN = {"lines", "segs"}
MEDIA = {".mp4", ".mkv", ".mov", ".avi", ".webm", ".mp3", ".wav", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".wma"}


def public(job): return {k: v for k, v in job.items() if k not in HIDDEN}


def update(job, **kw):
    with jobs_lock: job.update(kw)
    broadcast({"type": "job", "job": public(job)})


def queue_file(p, settings=None, source="manual"):
    """settings: per-job overrides (model, language, speakers, batched, formats); the rest comes from Settings."""
    s = settings or {}
    eng = config.engine_settings()
    with jobs_lock:
        if any(j["path"] == p and j["status"] not in ("done", "error") for j in jobs.values()): return None
        jid = str(int(time.time() * 1000)) + str(len(jobs))
        job = {"id": jid, "path": p, "name": os.path.basename(p),
               "model": s.get("model") or eng["model"],
               "language": s.get("language", eng["language"]),
               "batched": s.get("batched", eng["batched"]),
               "speakers": s.get("speakers", True),
               "formats": s.get("formats", "both"), "source": source,
               "status": "queued", "progress": 0,
               "msg": "Queued" + {"watch": " (from watch folder)", "url": " (downloaded)"}.get(source, "")}
        jobs[jid] = job
    work_q.put(job); update(job)
    return job


def worker():
    from .transcribe import run_job
    while True:
        job = work_q.get()
        if not job.get("cancel"): run_job(job)
        elif job["status"] == "queued": update(job, status="error", msg="Cancelled")


def start():
    threading.Thread(target=worker, daemon=True).start()


@route("GET", "/jobs")
def _jobs(req):
    with jobs_lock: return [public(j) for j in jobs.values()]


@route("POST", "/add")
def _add(req):
    b = req.json(); added = []
    for p in b.get("paths", []):
        p = p.strip().strip('"')
        if not p: continue
        if not os.path.isfile(p): added.append({"path": p, "error": "File not found"}); continue
        p = os.path.normpath(p)
        if os.path.splitext(p)[1].lower() not in MEDIA:
            added.append({"path": p, "error": "Not an audio/video file"}); continue
        queue_file(p, b, b.get("source", "manual"))
        added.append({"path": p})
    return added


@route("POST", "/cancel")
def _cancel(req):
    with jobs_lock: j = jobs.get(req.json().get("id"))
    if j: j["cancel"] = True


@route("POST", "/open")
def _open(req):
    p = req.json().get("path", "")
    if not os.path.exists(p): raise HttpError(404, "File not found")
    os.startfile(p)


@route("POST", "/reveal")
def _reveal(req):
    import subprocess
    p = req.json().get("path", "")
    if not os.path.exists(p): raise HttpError(404, "File not found")
    subprocess.Popen(["explorer", "/select,", os.path.normpath(p)])
