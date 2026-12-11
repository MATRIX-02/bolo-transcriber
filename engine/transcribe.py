"""Whisper transcription (single file, pyannote speakers, or per-speaker multitrack) and output files."""
import os, glob, site, json, time, shutil, threading, traceback
from . import config
from .jobs import update, jobs_lock
from .server import broadcast

for sp in site.getsitepackages() + [site.getusersitepackages()]:   # CUDA DLLs shipped as pip wheels
    for d in glob.glob(os.path.join(sp, "nvidia", "*", "bin")):
        try: os.add_dll_directory(d)
        except OSError: pass
        os.environ["PATH"] = d + os.pathsep + os.environ["PATH"]

import warnings, logging
warnings.filterwarnings("ignore", module=r"pyannote\..*")
warnings.filterwarnings("ignore", message=r".*degrees of freedom is <= 0.*")
warnings.filterwarnings("ignore", message=r".*TensorFloat-32.*")
logging.getLogger("torch.utils.flop_counter").setLevel(logging.ERROR)
import av, numpy as np
from faster_whisper import WhisperModel, BatchedInferencePipeline

_models, _models_lock = {}, threading.Lock()


def get_model(name, eng=None):
    """(model, 'GPU'|'CPU'). name: catalog name, HF repo id, or local folder. Cached per (name, device, compute)."""
    eng = eng or config.engine_settings()
    dev, ct = eng["device"], eng["compute_type"]
    key = (name, dev, ct)
    with _models_lock:
        if key in _models: return _models[key]
        kw = {"download_root": eng["models_dir"] or None}
        tries = ([("cuda", "float16" if ct == "auto" else ct)] if dev in ("auto", "cuda") else []) + \
                ([("cpu", "int8" if ct == "auto" else ct)] if dev in ("auto", "cpu") else [])
        last = None
        for d, c in tries:
            try:
                _models[key] = (WhisperModel(name, device=d, compute_type=c, **kw), "GPU" if d == "cuda" else "CPU")
                return _models[key]
            except Exception as e: last = e
        raise RuntimeError(f"Could not load model '{name}': {last}")


def unload_models():
    with _models_lock: _models.clear()


_diar = {}
def get_diar(pipeline_id):
    if pipeline_id not in _diar:
        import torch
        from pyannote.audio import Pipeline
        tok = config.secret("hf_token.txt")
        if not tok: raise RuntimeError("Identify speakers needs a Hugging Face token (Settings → Keys)")
        p = Pipeline.from_pretrained(pipeline_id, token=tok)
        if torch.cuda.is_available(): p.to(torch.device("cuda"))
        _diar.clear(); _diar[pipeline_id] = p
    return _diar[pipeline_id]


def diarize(audio, eng):
    import torch
    kw = {}
    if eng["min_speakers"]: kw["min_speakers"] = int(eng["min_speakers"])
    if eng["max_speakers"]: kw["max_speakers"] = int(eng["max_speakers"])
    out = get_diar(eng["diarization_pipeline"])({"waveform": torch.from_numpy(audio)[None], "sample_rate": 16000}, **kw)
    ann = getattr(out, "speaker_diarization", out)
    turns, names = [], {}
    for s, _, spk in ann.itertracks(yield_label=True):
        names.setdefault(spk, f"Speaker {len(names) + 1}")
        turns.append((s.start, s.end, names[spk]))
    return turns


def who(a, b, turns):
    ov = {}
    for s, e, spk in turns:
        o = min(b, e) - max(a, s)
        if o > 0: ov[spk] = ov.get(spk, 0) + o
    return max(ov, key=ov.get) if ov else None


def ts(t, srt=False):
    h, m, s = int(t // 3600), int(t % 3600 // 60), t % 60
    return f"{h:02}:{m:02}:{int(s):02},{int(s % 1 * 1000):03}" if srt else f"{h:02}:{m:02}:{s:05.2f}"


def clean(segs, eng):
    """Collapse runs of N+ identical lines (Whisper loops) and drop stock hallucinated phrases."""
    bad = {h.strip().lower() for h in eng["hallucinations"]}
    n = int(eng["collapse_repeats"] or 0)
    out, removed, i = [], 0, 0
    while i < len(segs):
        j = i
        while j + 1 < len(segs) and segs[j + 1][2].lower() == segs[i][2].lower(): j += 1
        run = j - i + 1
        if segs[i][2].strip().lower() in bad: removed += run
        elif n and run >= n: out.append((segs[i][0], segs[j][1], segs[i][2], segs[i][3])); removed += run - 1
        else: out.extend(segs[i:j + 1])
        i = j + 1
    return out, removed


def load_audio(path):
    c = av.open(path)
    r = av.AudioResampler(format="flt", layout="mono", rate=16000)
    chunks = []
    for fr in c.decode(audio=0):
        for o in r.resample(fr): chunks.append(o.to_ndarray().reshape(-1))
    for o in r.resample(None): chunks.append(o.to_ndarray().reshape(-1))
    c.close()
    return np.concatenate(chunks).astype(np.float32) if chunks else np.zeros(0, np.float32)


def whisper_kw(eng, lang):
    kw = {"language": lang or None, "beam_size": int(eng["beam_size"]), "temperature": float(eng["temperature"]),
          "condition_on_previous_text": bool(eng["condition_on_previous_text"]),
          "initial_prompt": eng["initial_prompt"] or None}
    if eng["vad_filter"]:
        kw["vad_filter"] = True
        kw["vad_parameters"] = {"threshold": float(eng["vad_threshold"]), "min_silence_duration_ms": int(eng["vad_min_silence_ms"])}
    return kw


def write_outputs(job):
    from .library import remember, index_transcript
    names = job.get("names") or {}
    lab = lambda spk: f"{names.get(spk) or spk}: " if spk else ""
    base = os.path.splitext(job["path"])[0]
    fmt = job.get("formats", "both")
    if fmt in ("both", "txt"):
        with open(base + ".txt", "w", encoding="utf-8") as f:
            f.write(f"Language: {job['lang_detected']}\n\n")
            for a, b, t, spk in job["segs"]: f.write(f"[{ts(a)} -> {ts(b)}] {lab(spk)}{t}\n")
    if fmt in ("both", "srt"):
        with open(base + ".srt", "w", encoding="utf-8") as f:
            for n, (a, b, t, spk) in enumerate(job["segs"], 1): f.write(f"{n}\n{ts(a, 1)} --> {ts(b, 1)}\n{lab(spk)}{t}\n\n")
    data = {"media": job["path"], "language": job.get("lang_detected"), "names": names,
            "source": job.get("source"), "model": job.get("model"), "created": job.get("created") or time.time(),
            "segments": [{"start": round(a, 2), "end": round(b, 2), "text": t, "speaker": spk}
                         for a, b, t, spk in job["segs"]]}
    tj = base + ".transcript.json"
    with open(tj + ".tmp", "w", encoding="utf-8") as f: json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tj + ".tmp", tj)
    remember(tj)
    index_transcript(tj, data)
    return base + (".srt" if fmt == "srt" else ".txt")


def tracks_manifest(path):
    """Per-speaker tracks recorded for this file: '<name>.tracks/' (v2) or '<name>.discord/' (v1)."""
    base = os.path.splitext(path)[0]
    for ext in (".tracks", ".discord"):
        d = base + ext
        try:
            with open(os.path.join(d, "manifest.json"), encoding="utf-8") as f: m = json.load(f)
            if m.get("users"): return d, m
        except (OSError, ValueError): pass
    return None


def run_multitrack(job, folder, manifest, eng):
    """Transcribe each speaker's own track and merge by time: exact labels, even over crosstalk."""
    users = list(manifest["users"].values())
    seen = {}
    for u in users:   # two people with the same display name: keep them apart
        seen[u["name"]] = seen.get(u["name"], 0) + 1
        if seen[u["name"]] > 1: u["name"] = f'{u["name"]} ({seen[u["name"]]})'
    total = sum(u.get("spoken_s", 1) for u in users) or 1
    update(job, status="loading", msg=f"Loading {job['model']}…", duration=manifest.get("duration_s"))
    model, dev = get_model(job["model"], eng)
    t0, done, segs, removed, langs = time.time(), 0.0, [], 0, {}
    for i, u in enumerate(users, 1):
        update(job, status="transcribing", device=dev, msg=f"Transcribing {u['name']} ({i}/{len(users)}) on {dev}…")
        audio = load_audio(os.path.join(folder, u["file"]))
        tdur = len(audio) / 16000 or 1
        kw = whisper_kw(eng, job["language"]); kw["vad_filter"] = True   # tracks are mostly silence
        turns = None
        # one track, several people (e.g. "Others" on a call). Needs ~30 s of speech: on less, one voice gets split.
        if u.get("diarize") and job.get("speakers") and u.get("spoken_s", 0) >= 30:
            update(job, status="diarizing", msg=f"Telling apart the voices in {u['name']}…")
            try: turns = diarize(audio, eng)
            except Exception as e: print(f"diarize {u['name']} failed, keeping one label: {e}")
            if turns and len({t[2] for t in turns}) < 2: turns = None
            update(job, status="transcribing", msg=f"Transcribing {u['name']} ({i}/{len(users)}) on {dev}…")
        it, info = model.transcribe(audio, **kw)
        mine = []
        for s in it:
            if job.get("cancel"): raise RuntimeError("Cancelled")
            text = s.text.strip()
            if not text: continue
            name = (who(s.start, s.end, turns) or u["name"]) if turns else u["name"]
            mine.append((s.start, s.end, text, name))
            broadcast({"type": "line", "id": job["id"], "line": f"[{ts(s.start)}] {name}: {text}"})
            el = time.time() - t0
            p = min((done + u.get("spoken_s", 1) * min(s.end / tdur, 1)) / total, 1)
            update(job, progress=p, eta=(el / p - el) if p > 0.02 else None, elapsed=el)
        mine, r = clean(mine, eng); removed += r; segs += mine
        langs[info.language] = langs.get(info.language, 0) + len(mine)
        done += u.get("spoken_s", 1)
    segs.sort(key=lambda s: (s[0], s[1]))
    spks = list(dict.fromkeys(s[3] for s in segs))
    with jobs_lock: job.update(segs=segs, lang_detected=max(langs, key=langs.get) if langs else "?")
    job.setdefault("source", manifest.get("source", "discord"))
    out = write_outputs(job)
    msg = f"Done · {len(segs)} lines · {removed} glitch lines removed · speakers: {', '.join(spks) or 'no speech'}"
    update(job, status="done", progress=1, eta=0, elapsed=time.time() - t0, speakers_found=spks, msg=msg, out=out)
    if not config.load_cfg().get("agent", {}).get("keep_tracks", True):
        shutil.rmtree(folder, ignore_errors=True)


def run_job(job):
    path = job["path"]
    eng = config.engine_settings()
    try:
        md = tracks_manifest(path)
        if md: return run_multitrack(job, *md, eng)
        update(job, status="reading", msg="Reading audio…")
        audio = load_audio(path)
        dur = len(audio) / 16000
        turns = None
        if job.get("speakers"):
            update(job, status="diarizing", msg="Identifying speakers…", duration=dur)
            turns = diarize(audio, eng)
            if job.get("cancel"): raise RuntimeError("Cancelled")
        update(job, status="loading", msg=f"Loading {job['model']}…", duration=dur)
        model, dev = get_model(job["model"], eng)
        t0 = time.time()
        kw = whisper_kw(eng, job["language"])
        batched = job.get("batched", True) and not turns   # batched lines are too long to attribute to one speaker
        update(job, status="transcribing", device=dev,
               msg=f"Transcribing on {dev} · {job['model']} · beam {kw['beam_size']}" + (" · batched" if batched else ""))
        if batched:
            kw.pop("condition_on_previous_text", None)
            it, info = BatchedInferencePipeline(model=model).transcribe(
                audio, batch_size=int(eng["batch_size"]) if dev == "GPU" else 4, **kw)
        else:
            it, info = model.transcribe(audio, **kw)
        segs = []
        for s in it:
            if job.get("cancel"): raise RuntimeError("Cancelled")
            text = s.text.strip()
            spk = who(s.start, s.end, turns) if turns else None
            segs.append((s.start, s.end, text, spk))
            broadcast({"type": "line", "id": job["id"], "line": f"[{ts(s.start)}] {spk + ': ' if spk else ''}{text}"})
            el = time.time() - t0
            p = min(s.end / dur, 1) if dur else 0
            update(job, progress=p, eta=(el / p - el) if p > 0.02 else None, elapsed=el)
        segs, removed = clean(segs, eng)
        order = {}
        for s in segs:
            if s[3]: order.setdefault(s[3], f"Speaker {len(order) + 1}")
        segs = [(a, b, t, order.get(spk)) for a, b, t, spk in segs]
        spks = list(order.values())
        with jobs_lock: job.update(segs=segs, lang_detected=info.language)
        out = write_outputs(job)
        msg = f"Done · {len(segs)} lines · {removed} glitch lines removed" + (f" · {len(spks)} speakers" if turns else "")
        update(job, status="done", progress=1, eta=0, elapsed=time.time() - t0, speakers_found=spks, msg=msg, out=out)
    except Exception as e:
        traceback.print_exc()
        update(job, status="error", msg=str(e))
