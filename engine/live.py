"""Live transcript: short utterances streamed by the meeting recorders, transcribed with a fast model."""
import queue, threading, traceback
import numpy as np
from . import config
from .server import route, broadcast

live_q = queue.Queue(maxsize=200)


def live_worker():
    from .transcribe import get_model, free_gpu, gpu_failed
    from . import models
    import ctranslate2
    less = {}   # after the graphics card ran out of memory: use less of it from then on
    while True:
        u = live_q.get()
        try:
            eng = {**config.engine_settings(), **less}
            if eng["live_model"] == "off": continue
            name, lang = eng["live_model"], eng["language"] or None
            if lang == "hinglish":   # its model needs a graphics card to keep up; without one the lines come in Hindi letters
                if models.have("hinglish") and ctranslate2.get_cuda_device_count() and eng["device"] != "cpu": name, lang = config.whisper_choice(name, lang)
                else: lang = "hi"
            elif "hinglish" in name.lower(): lang = "en"
            model, _ = get_model(name, eng)
            pcm = np.frombuffer(u["pcm"], dtype="<i2").astype(np.float32) / 32768
            if u["rate"] == 48000:   # 48 kHz -> 16 kHz for Whisper (exact 3:1 decimation)
                pcm = pcm[: len(pcm) // 3 * 3].reshape(-1, 3).mean(axis=1)
            segs, _ = model.transcribe(pcm, language=lang, vad_filter=True,
                                       condition_on_previous_text=False, beam_size=1,
                                       initial_prompt=eng["initial_prompt"] or None)
            text = " ".join(s.text.strip() for s in segs).strip()
            if text and text.lower() not in {h.lower() for h in eng["hallucinations"]}:
                broadcast({"type": "live", "source": u["source"], "speaker": u["name"], "start": u["offset"],
                           "end": u["offset"] + len(pcm) / 16000, "text": text})
        except Exception as e:
            traceback.print_exc()
            model = segs = None
            if gpu_failed(e):
                e = None
                if not less: less = {"compute_type": "int8"}
                free_gpu()


def start():
    threading.Thread(target=live_worker, daemon=True).start()


@route("POST", "/live")
def _live(req):   # raw s16le mono PCM; ?name=&offset=&rate=&source=discord|recorder
    pcm = req.raw()
    try: live_q.put_nowait({"pcm": pcm, "name": req.q.get("name", "?"), "offset": float(req.q.get("offset", 0)),
                            "rate": int(req.q.get("rate", 48000)), "source": req.q.get("source", "discord")})
    except queue.Full: pass   # GPU can't keep up: drop live lines, the final transcript is unaffected
