"""Transcriber engine launcher. Normally started (hidden) by the desktop app; see engine/ for the modules.

    python app.py            # engine on http://127.0.0.1:8765 (TRANSCRIBER_PORT to change)
"""
import os, sys, threading

from engine import config, server
from engine import jobs, transcribe, library, watch, live, about, models, ai, urlimport, ask, study  # noqa: F401 (register routes)


def watch_parent(pid):
    """Exit with the desktop app even if it is killed."""
    import ctypes
    k = ctypes.windll.kernel32
    h = k.OpenProcess(0x00100000, False, pid)   # SYNCHRONIZE
    if h: k.WaitForSingleObject(h, 0xFFFFFFFF)
    os._exit(0)


def main():
    try:
        srv = server.make_server()
    except OSError:
        print(f"Port {server.PORT} is busy - the engine is already running."); sys.exit(0)
    config.migrate()
    jobs.start(); live.start(); library.start(); watch.start(); models.start()
    parent = int(os.environ.get("TRANSCRIBER_PARENT_PID", 0) or 0)
    if parent: threading.Thread(target=watch_parent, args=(parent,), daemon=True).start()
    print(f"Transcriber engine {about.VERSION} on http://127.0.0.1:{server.PORT}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
