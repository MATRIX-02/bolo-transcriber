//! Meetings · Any app: records your microphone ("You") and everything your computer plays ("Others",
//! via WASAPI loopback) as two 16 kHz mono tracks on one clock. That covers Zoom, Meet, Teams, a browser call, etc.
//! On Stop it writes `<name>.wav` (both mixed) plus `<name>.tracks/` (you.wav, others.wav, manifest.json) and
//! queues the mix: the engine sees the tracks folder and transcribes each side separately, so your lines are
//! always labelled with your name. Speech is also cut into short utterances for the live transcript.
use crate::engine::Engine;
use crate::recorder::{self, LiveCutter};
use crate::state::Shared;
use crate::{modules, settings};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const RATE: u32 = 16_000;
const FRAME: usize = 320; // 20 ms
/// Loopback delivers nothing while the computer is silent: pad with silence once a track falls this far behind.
const GAP: u64 = RATE as u64 / 4;
/// ...up to this close to "now" (audio still in flight).
const LAT: u64 = RATE as u64 / 10;
/// Keep a frame counted as speech this long after the voice drops, so short pauses stay inside one line.
const HANGOVER: u32 = 15;

type Buf = Arc<Mutex<Vec<f32>>>;

#[derive(Default)]
pub struct SysRec {
    ctl: Mutex<Option<(mpsc::Sender<()>, std::thread::JoinHandle<()>)>>,
}

impl SysRec {
    pub fn running(&self) -> bool { self.ctl.lock().unwrap().is_some() }

    pub fn start(&self, sh: &Shared) -> Result<(), String> {
        if !modules::flag(sh, "recorder", "enabled") {
            return Err("Turn on the Meetings · Any app module first (Settings → Modules)".into());
        }
        let mut ctl = self.ctl.lock().unwrap();
        if ctl.is_some() { return Ok(()); }
        let (stop_tx, stop_rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let sh2 = sh.clone();
        let h = std::thread::Builder::new().name("sysrec".into())
            .spawn(move || run(sh2, stop_rx, ready_tx)).map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(())) => { *ctl = Some((stop_tx, h)); Ok(()) }
            Ok(Err(e)) => { let _ = h.join(); sh.update(|s| { s.recorder.state = "off".into(); s.recorder.error = Some(e.clone()); }); Err(e) }
            Err(_) => Err("The audio devices did not respond - try again, or pick another microphone".into()),
        }
    }

    /// Stop and save in the background (`wait` = block until the files are written, used when the app exits).
    pub fn stop(&self, wait: bool) {
        let Some((tx, h)) = self.ctl.lock().unwrap().take() else { return };
        let _ = tx.send(());
        if wait { let _ = h.join(); }
    }
}

/// Microphones for the picker, plus the speaker the "Others" side is taken from.
pub fn devices() -> Value {
    let host = cpal::default_host();
    let name = |d: &cpal::Device| d.description().map(|x| x.name().to_string()).unwrap_or_default();
    let mics: Vec<String> = host.input_devices().map(|it| it.map(|d| name(&d)).filter(|n| !n.is_empty()).collect()).unwrap_or_default();
    json!({ "mics": mics,
            "default_mic": host.default_input_device().map(|d| name(&d)),
            "speaker": host.default_output_device().map(|d| name(&d)) })
}

pub fn default_folder() -> PathBuf {
    std::env::var("USERPROFILE").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(".")).join("Videos").join("Bolo")
}

struct Side {
    name: String,
    buf: Buf,
    rs: Resampler,
    pending: Vec<f32>,
    w: hound::WavWriter<std::io::BufWriter<std::fs::File>>,
    written: u64,
    spoken: u64,
    floor: f32,
    min_rms: f32,
    hang: u32,
    level: f32,
}

fn run(sh: Shared, stop: mpsc::Receiver<()>, ready: mpsc::SyncSender<Result<(), String>>) {
    let cfg = modules::get(&sh)["recorder"].clone();
    let host = cpal::default_host();
    let want = cfg["mic"].as_str().unwrap_or("").to_string();
    let dname = |d: &cpal::Device| d.description().map(|x| x.name().to_string()).unwrap_or_default();
    let mic = (!want.is_empty()).then(|| host.input_devices().ok()?.find(|d| dname(d) == want)).flatten()
        .or_else(|| host.default_input_device());
    let Some(mic) = mic else { let _ = ready.send(Err("No microphone found. Plug one in or enable it in Windows sound settings.".into())); return };
    let Some(spk) = host.default_output_device() else { let _ = ready.send(Err("No speaker/headphone output found to record the other people from.".into())); return };

    let folder = cfg["folder"].as_str().filter(|s| !s.trim().is_empty()).map(PathBuf::from).unwrap_or_else(default_folder);
    let base = folder.join(format!("Meeting {}", chrono::Local::now().format("%Y-%m-%d %H-%M-%S")));
    let tracks = base.with_extension("tracks");
    if let Err(e) = std::fs::create_dir_all(&tracks) { let _ = ready.send(Err(format!("Could not create {}: {e}", tracks.display()))); return; }

    let my_name = settings::load_config(&sh).get("my_name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let you = cfg["you_name"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from).or(my_name).unwrap_or_else(|| "You".into());
    let others = cfg["others_name"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Others").to_string();

    let (bm, bs): (Buf, Buf) = Default::default();
    let opened = open(&mic, false, bm.clone()).and_then(|m| open(&spk, true, bs.clone()).map(|s| (m, s)));
    let ((ms, mrate), (ss, srate)) = match opened {
        Ok(x) => x,
        Err(e) => { let _ = ready.send(Err(e)); let _ = std::fs::remove_dir(&tracks); return; }
    };
    let spec = hound::WavSpec { channels: 1, sample_rate: RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mk = |f: &str| hound::WavWriter::create(tracks.join(f), spec).map_err(|e| e.to_string());
    let (wy, wo) = match (mk("you.wav"), mk("others.wav")) {
        (Ok(a), Ok(b)) => (a, b),
        (Err(e), _) | (_, Err(e)) => { let _ = ready.send(Err(format!("Could not write the tracks: {e}"))); return; }
    };
    if let Err(e) = ms.play().and(ss.play()) { let _ = ready.send(Err(format!("Could not start audio capture: {e}"))); return; }

    let side = |name: String, buf: Buf, rate: u32, w, min_rms| Side {
        name, buf, rs: Resampler::new(rate, RATE), pending: vec![], w, written: 0, spoken: 0, floor: min_rms, min_rms, hang: 0, level: 0.0 };
    let mut sides = [side(you.clone(), bm, mrate, wy, 300.0), side(others.clone(), bs, srate, wo, 120.0)];
    let start = Instant::now();
    let live = settings::live_model(&sh) != "off";
    let http = reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap();
    let mut cutter = LiveCutter::at(RATE, start);
    let (mic_name, spk_name) = (dname(&mic), dname(&spk));
    sh.update(|s| {
        s.recorder = Default::default();
        s.recorder.state = "recording".into();
        s.recorder.mic = mic_name; s.recorder.speaker = spk_name;
        s.recorder.file = Some(base.with_extension("wav").display().to_string());
        s.last = Some("Recording your mic and your computer's sound".into());
    });
    let _ = ready.send(Ok(()));

    let mut n = 0u32;
    loop {
        let done = !matches!(stop.recv_timeout(Duration::from_millis(20)), Err(mpsc::RecvTimeoutError::Timeout));
        let target = (start.elapsed().as_secs_f64() * RATE as f64) as u64;
        for (k, s) in sides.iter_mut().enumerate() {
            let raw = std::mem::take(&mut *s.buf.lock().unwrap());
            s.rs.push(&raw, &mut s.pending);
            let have = s.written + s.pending.len() as u64;
            if have + GAP < target { s.pending.resize(s.pending.len() + (target - LAT - have) as usize, 0.0); }
            while s.pending.len() >= FRAME {
                let fr: Vec<i16> = s.pending.drain(..FRAME).map(|x| (x.clamp(-1.0, 1.0) * 32767.0) as i16).collect();
                frame(s, k as u64, fr, live.then_some((&mut cutter, &http)));
            }
        }
        n += 1;
        if n % 10 == 0 || done {
            let el = (start.elapsed().as_secs_f64() * 10.0).round() / 10.0;
            let q = |x: f32| (x * 20.0).round() / 20.0;
            let (ly, lo, ty, to) = (q(sides[0].level), q(sides[1].level), sides[0].hang > 0, sides[1].hang > 0);
            sh.update(|st| { st.recorder.elapsed = el; st.recorder.you = ly; st.recorder.others = lo; st.recorder.you_talking = ty; st.recorder.others_talking = to; });
        }
        if done { break; }
    }
    drop(ms); drop(ss);
    sh.update(|st| { st.recorder.state = "saving".into(); st.recorder.you_talking = false; st.recorder.others_talking = false; });
    finish(&sh, sides, &base, &tracks, &cfg);
}

/// One 20 ms frame: write it, track level and speech, feed the live transcript.
fn frame(s: &mut Side, id: u64, fr: Vec<i16>, live: Option<(&mut LiveCutter, &reqwest::Client)>) {
    for &x in &fr { let _ = s.w.write_sample(x); }
    s.written += FRAME as u64;
    let rms = (fr.iter().map(|&x| (x as f32) * (x as f32)).sum::<f32>() / FRAME as f32).sqrt();
    // noise floor: follows quiet levels down at once, creeps up slowly (so a long speech doesn't raise it)
    s.floor = if rms < s.floor { rms.max(1.0) } else { s.floor * 0.999 + rms * 0.001 };
    let voice = rms > s.min_rms.max(s.floor * 3.0);
    if voice { s.hang = HANGOVER; s.spoken += FRAME as u64; } else { s.hang = s.hang.saturating_sub(1); }
    s.level = (s.level * 0.8).max((rms / 32768.0 * 4.0).min(1.0));
    if let Some((cut, http)) = live {
        let utts = if s.hang > 0 { cut.tick(vec![(id, s.name.clone(), fr)], &[]) } else { cut.tick(vec![], &[id]) };
        for u in utts { recorder::send_live_at(http, u, RATE, "recorder"); }
    }
}

fn finish(sh: &Shared, sides: [Side; 2], base: &Path, tracks: &Path, cfg: &Value) {
    let total = sides.iter().map(|s| s.written + s.pending.len() as u64).max().unwrap_or(0);
    let mut users = serde_json::Map::new();
    let mut who = vec![];
    for (k, mut s) in sides.into_iter().enumerate() {
        for x in std::mem::take(&mut s.pending) { let _ = s.w.write_sample((x.clamp(-1.0, 1.0) * 32767.0) as i16); s.written += 1; }
        for _ in s.written..total { let _ = s.w.write_sample(0i16); }
        let _ = s.w.finalize();
        let file = if k == 0 { "you.wav" } else { "others.wav" };
        if s.spoken < (RATE / 2) as u64 { continue; } // under half a second of voice: nothing said
        who.push(s.name.clone());
        users.insert(if k == 0 { "you" } else { "others" }.into(), json!({ "name": s.name, "file": file,
            "spoken_s": (s.spoken as f64 / RATE as f64 * 10.0).round() / 10.0, "diarize": k == 1 }));
    }
    let mix = base.with_extension("wav");
    let name = mix.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mixed = mix_tracks(&tracks.join("you.wav"), &tracks.join("others.wav"), &mix);
    let manifest = json!({ "recording": mix, "source": "recorder", "sample_rate": RATE,
                           "duration_s": total as f64 / RATE as f64, "users": users });
    let _ = std::fs::write(tracks.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap());
    let msg = if let Err(e) = mixed {
        format!("Saved the tracks in {} but could not mix them: {e}", tracks.display())
    } else if who.is_empty() {
        format!("Saved {name} - no speech heard, not transcribed")
    } else if cfg["auto_transcribe"].as_bool().unwrap_or(true) {
        let mut body = settings::load_config(sh).get("defaults").cloned().filter(|v| v.is_object()).unwrap_or_else(|| json!({}));
        body["paths"] = json!([mix]);
        body["source"] = json!("recorder");
        let ok = tauri::async_runtime::block_on(async { reqwest::Client::new().post(Engine::url("/add")).json(&body).send().await.is_ok() });
        if ok { format!("Saved {name} - transcribing ({})", who.join(", ")) } else { format!("Saved {name} - engine not reachable, add it from Transcribe later") }
    } else {
        format!("Saved {name} ({})", who.join(", "))
    };
    sh.update(|st| { st.recorder.state = "off".into(); st.recorder.you = 0.0; st.recorder.others = 0.0; st.last = Some(msg); });
}

fn mix_tracks(a: &Path, b: &Path, out: &Path) -> Result<(), String> {
    let mut ra = hound::WavReader::open(a).map_err(|e| e.to_string())?;
    let mut rb = hound::WavReader::open(b).map_err(|e| e.to_string())?;
    let mut w = hound::WavWriter::create(out, ra.spec()).map_err(|e| e.to_string())?;
    let mut ib = rb.samples::<i16>();
    for x in ra.samples::<i16>() {
        let y = ib.next().and_then(|r| r.ok()).unwrap_or(0);
        w.write_sample((x.unwrap_or(0) as i32 + y as i32).clamp(i16::MIN as i32, i16::MAX as i32) as i16).map_err(|e| e.to_string())?;
    }
    w.finalize().map_err(|e| e.to_string())
}

/// Open a capture stream that appends mono f32 samples to `buf`. `loopback`: record what an output device plays.
fn open(dev: &cpal::Device, loopback: bool, buf: Buf) -> Result<(cpal::Stream, u32), String> {
    let what = if loopback { "the computer's sound" } else { "the microphone" };
    let sc = if loopback { dev.default_output_config() } else { dev.default_input_config() }
        .map_err(|e| format!("Could not read the format of {what}: {e}"))?;
    let (ch, rate, cfg) = (sc.channels() as usize, sc.sample_rate(), sc.config());
    let s = match sc.sample_format() {
        cpal::SampleFormat::F32 => build::<f32>(dev, cfg, ch, buf),
        cpal::SampleFormat::I16 => build::<i16>(dev, cfg, ch, buf),
        cpal::SampleFormat::I32 => build::<i32>(dev, cfg, ch, buf),
        cpal::SampleFormat::U16 => build::<u16>(dev, cfg, ch, buf),
        f => return Err(format!("Unsupported audio format {f:?} for {what}")),
    }.map_err(|e| format!("Could not open {what}: {e}"))?;
    Ok((s, rate))
}

fn build<T>(dev: &cpal::Device, cfg: cpal::StreamConfig, ch: usize, buf: Buf) -> Result<cpal::Stream, cpal::Error>
where T: cpal::SizedSample, f32: cpal::FromSample<T> {
    dev.build_input_stream::<T, _, _>(cfg, move |data: &[T], _| {
        let mut b = buf.lock().unwrap();
        if b.len() > (RATE as usize) * 60 { return; } // consumer stalled: drop rather than grow forever
        for f in data.chunks(ch.max(1)) {
            b.push(f.iter().map(|&x| <f32 as cpal::FromSample<T>>::from_sample_(x)).sum::<f32>() / f.len() as f32);
        }
    }, |e| tracing::warn!("audio capture error: {e}"), None)
}

/// Streaming resampler to 16 kHz: block averaging for whole-number ratios (48k, 32k), linear otherwise (44.1k).
struct Resampler { step: f64, pos: f64, prev: f32, acc: Vec<f32> }

impl Resampler {
    fn new(from: u32, to: u32) -> Self { Self { step: from as f64 / to as f64, pos: 0.0, prev: 0.0, acc: vec![] } }

    fn push(&mut self, x: &[f32], out: &mut Vec<f32>) {
        if x.is_empty() { return; }
        if (self.step - 1.0).abs() < 1e-9 { out.extend_from_slice(x); return; }
        if (self.step - self.step.round()).abs() < 1e-9 {
            let k = self.step.round() as usize;
            self.acc.extend_from_slice(x);
            let whole = self.acc.len() / k * k;
            out.extend(self.acc[..whole].chunks(k).map(|c| c.iter().sum::<f32>() / k as f32));
            self.acc.drain(..whole);
            return;
        }
        // virtual signal v = [prev, x0, x1, ...]; emit at pos, pos+step, ...
        let n = x.len() as f64;
        while self.pos < n {
            let i = self.pos.floor() as usize;
            let a = if i == 0 { self.prev } else { x[i - 1] };
            out.push(a + (x[i] - a) * (self.pos - i as f64) as f32);
            self.pos += self.step;
        }
        self.pos -= n;
        self.prev = *x.last().unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resampler_rates() {
        for (from, chunk) in [(48_000u32, 480usize), (44_100, 441), (16_000, 160)] {
            let mut r = Resampler::new(from, RATE);
            let mut out = vec![];
            for _ in 0..100 { r.push(&vec![0.5f32; chunk], &mut out); } // 1 s of audio in 10 ms chunks
            assert!((out.len() as i64 - RATE as i64).abs() <= 2, "{from}: {}", out.len());
            assert!(out.iter().all(|&v| (v - 0.5).abs() < 1e-6 || v.abs() < 0.5)); // only the first linear sample ramps from 0
        }
    }

    #[test]
    fn mixes_two_tracks() {
        let dir = std::env::temp_dir().join(format!("bolo-mix-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let spec = hound::WavSpec { channels: 1, sample_rate: RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        for (f, v) in [("a.wav", 10000i16), ("b.wav", 30000)] {
            let mut w = hound::WavWriter::create(dir.join(f), spec).unwrap();
            for _ in 0..10 { w.write_sample(v).unwrap(); }
            w.finalize().unwrap();
        }
        mix_tracks(&dir.join("a.wav"), &dir.join("b.wav"), &dir.join("m.wav")).unwrap();
        let s: Vec<i16> = hound::WavReader::open(dir.join("m.wav")).unwrap().samples::<i16>().map(|x| x.unwrap()).collect();
        assert_eq!(s, vec![i16::MAX; 10]); // clipped, not wrapped
        let _ = std::fs::remove_dir_all(dir);
    }
}
