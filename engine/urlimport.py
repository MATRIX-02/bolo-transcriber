"""URL import: download audio (or video) from YouTube and 1000+ other sites with yt-dlp, then transcribe it."""
import os, time, threading, traceback
from . import config
from .server import route, HttpError
from .jobs import jobs, jobs_lock, work_q, update


def default_folder():
    d = (config.load_cfg().get("urlimport") or {}).get("folder")
    return d or os.path.join(os.path.expanduser("~"), "Videos", "Transcriber")


def _run(job, url, folder, video, playlist, settings):
    import yt_dlp, shutil
    os.makedirs(folder, exist_ok=True)
    has_ff = bool(shutil.which("ffmpeg"))

    def hook(d):
        if job.get("cancel"): raise yt_dlp.utils.DownloadCancelled("Cancelled")
        if d["status"] == "downloading":
            tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            p = (d.get("downloaded_bytes", 0) / tot) if tot else 0
            update(job, progress=p, msg=f"Downloading {d.get('info_dict', {}).get('title', '')[:60]} · {d.get('_percent_str', '').strip()} · {d.get('_speed_str', '').strip()}")
    opts = {"outtmpl": os.path.join(folder, "%(title).120B [%(id)s].%(ext)s"), "noplaylist": not playlist,
            "progress_hooks": [hook], "quiet": True, "no_warnings": True, "windowsfilenames": True,
            "restrictfilenames": False, "noprogress": True}
    if video: opts["format"] = "bv*[height<=1080]+ba/b" if has_ff else "b"
    else: opts["format"] = "ba/b"
    if video and has_ff: opts["merge_output_format"] = "mp4"
    try:
        update(job, status="downloading", msg="Fetching link info…")
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=True)
        entries = info.get("entries") or [info]
        files = []
        for e in entries:
            if not e: continue
            for r in e.get("requested_downloads") or []:
                p = r.get("filepath") or r.get("_filename")
                if p and os.path.isfile(p): files.append(os.path.normpath(p))
        if not files: raise RuntimeError("Nothing was downloaded")
        first, rest = files[0], files[1:]
        update(job, path=first, name=os.path.basename(first), status="queued", progress=0, msg="Downloaded · queued")
        work_q.put(job)
        from .jobs import queue_file
        for p in rest: queue_file(p, settings, "url")
    except Exception as e:
        traceback.print_exc()
        msg = str(e).replace("ERROR: ", "")
        update(job, status="error", msg=("Cancelled" if "Cancelled" in msg else f"Download failed: {msg[:300]}"))


@route("POST", "/url/import")
def _import(req):
    b = req.json(); url = (b.get("url") or "").strip()
    if not url.lower().startswith(("http://", "https://")): raise HttpError(400, "Paste a full link starting with https://")
    try: import yt_dlp  # noqa
    except ImportError: raise HttpError(500, "yt-dlp is not installed (pip install yt-dlp)")
    folder = b.get("folder") or default_folder()
    eng = config.engine_settings()
    jid = str(int(time.time() * 1000)) + "u"
    job = {"id": jid, "path": url, "name": url, "model": b.get("model") or eng["model"],
           "language": b.get("language", eng["language"]), "batched": b.get("batched", eng["batched"]),
           "speakers": b.get("speakers", True), "formats": b.get("formats", "both"), "source": "url",
           "status": "downloading", "progress": 0, "msg": "Starting download…"}
    with jobs_lock: jobs[jid] = job
    update(job)
    threading.Thread(target=_run, args=(job, url, folder, bool(b.get("video")), bool(b.get("playlist")), b), daemon=True).start()
    return {"id": jid, "folder": folder}


@route("GET", "/url/settings")
def _settings(req): return {"folder": default_folder()}


@route("POST", "/url/settings")
def _set(req):
    f = req.json().get("folder", "").strip()
    config.edit_cfg(lambda c: c.setdefault("urlimport", {}).__setitem__("folder", f))
    return {"folder": default_folder()}
