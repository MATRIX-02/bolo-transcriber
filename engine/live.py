"""Live transcript: short utterances streamed by the meeting recorders, transcribed with a fast model."""
import queue, threading, traceback
import numpy as np
from . import config
from .server import route, broadcast

live_q = queue.Queue(maxsize=200)


def live_worker():
    from .transcribe import get_model
    while True:
        u = live_q.get()
        try:
            eng = config.engine_settings()
            if eng["live_model"] == "off": continue
            model, _ = get_model(eng["live_model"], eng)
            pcm = np.frombuffer(u["pcm"], dtype="<i2").astype(np.float32) / 32768
            if u["rate"] == 48000:   # 48 kHz -> 16 kHz for Whisper (exact 3:1 decimation)
                pcm = pcm[: len(pcm) // 3 * 3].reshape(-1, 3).mean(axis=1)
            segs, _ = model.transcribe(pcm, language=eng["language"] or None, vad_filter=True,
                                       condition_on_previous_text=False, beam_size=1,
                                       initial_prompt=eng["initial_prompt"] or None)
            text = " ".join(s.text.strip() for s in segs).strip()
            if text and text.lower() not in {h.lower() for h in eng["hallucinations"]}:
                broadcast({"type": "live", "source": u["source"], "speaker": u["name"], "start": u["offset"],
                           "end": u["offset"] + len(pcm) / 16000, "text": text})
        except Exception:
            traceback.print_exc()


def start():
    threading.Thread(target=live_worker, daemon=True).start()


@route("POST", "/live")
def _live(req):   # raw s16le mono PCM; ?name=&offset=&rate=&source=discord|recorder
    pcm = req.raw()
    try: live_q.put_nowait({"pcm": pcm, "name": req.q.get("name", "?"), "offset": float(req.q.get("offset", 0)),
                            "rate": int(req.q.get("rate", 48000)), "source": req.q.get("source", "discord")})
    except queue.Full: pass   # GPU can't keep up: drop live lines, the final transcript is unaffected
