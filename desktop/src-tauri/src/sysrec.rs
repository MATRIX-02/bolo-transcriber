//! Meetings · Any app: captures your microphone ("You") and everything your computer plays ("Others": WASAPI
//! loopback on Windows, the output's monitor on Linux, a Core Audio tap on macOS 14.2+) as two 16 kHz mono tracks on one clock. That covers Zoom, Meet, Teams, a browser call, etc.
//!
//! Two ways to run, like the Discord module:
//! - **With OBS** (default): Start session -> capture + live transcript run; while OBS records, both sides are
//!   written to `<obs dir>/Meeting <time>.tracks/`. When OBS stops, the folder is renamed `<video>.tracks/` and
//!   the OBS video is queued: the engine transcribes each side separately, so your lines carry your name.
//! - **Audio only**: Start/Stop writes `Meeting <time>.wav` (both sides mixed) next to its `.tracks/` folder.
use crate::engine::Engine;
use crate::recorder::{self, LiveCutter};
use crate::state::Shared;
use crate::{modules, settings};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const RATE: u32 = 16_000;
const FRAME: usize = 320; // 20 ms
/// Loopback delivers nothing while the computer is silent: pad with silence once a side falls this far behind.
const GAP: u64 = RATE as u64 / 4;
/// ...up to this close to "now" (audio still in flight).
const LAT: u64 = RATE as u64 / 10;
/// Keep a frame counted as speech this long after the voice drops, so short pauses stay inside one line.
const HANGOVER: u32 = 15;

type Buf = Arc<Mutex<Vec<f32>>>;

enum Ctl {
    /// Start writing a take into `dir` (OBS's recording folder, or the chosen folder). `already_ms`: OBS was
    /// already recording this long (app connected mid-recording) - that much silence is written first.
    Begin { dir: PathBuf, already_ms: f64 },
    Pause(bool),
    /// Finish the take. `obs_file`: the video OBS just saved (tracks go next to it); None = save a mixed WAV.
    End { obs_file: Option<String> },
    Quit,
}

#[derive(Default)]
pub struct SysRec {
    ctl: Mutex<Option<(mpsc::Sender<Ctl>, std::thread::JoinHandle<()>)>>,
    writing: Arc<AtomicBool>,
    elapsed_ms: Arc<AtomicU64>,
}

impl SysRec {
    /// Capture is running (a session, or an audio-only recording).
    pub fn running(&self) -> bool { self.ctl.lock().unwrap().is_some() }
    /// A take is being written.
    pub fn writing(&self) -> bool { self.writing.load(Ordering::Relaxed) }
    pub fn elapsed(&self) -> f64 { self.elapsed_ms.load(Ordering::Relaxed) as f64 / 1000.0 }

    /// Open the mic + loopback and start the live transcript. `session`: OBS decides when takes are written.
    pub fn open(&self, sh: &Shared, session: bool) -> Result<(), String> {
        if !modules::flag(sh, "recorder", "enabled") {
            return Err("Turn on the Meetings · Any app module first (Settings → Modules)".into());
        }
        let mut ctl = self.ctl.lock().unwrap();
        if ctl.is_some() { return Ok(()); }
        let (tx, rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let (sh2, w, e) = (sh.clone(), self.writing.clone(), self.elapsed_ms.clone());
        let h = std::thread::Builder::new().name("sysrec".into())
            .spawn(move || run(sh2, session, rx, ready_tx, w, e)).map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(())) => { *ctl = Some((tx, h)); Ok(()) }
            Ok(Err(e)) => {
                let _ = h.join();
                sh.update(|s| { s.recorder = Default::default(); s.recorder.state = "off".into(); s.recorder.error = Some(e.clone()); });
                Err(e)
            }
            Err(_) => Err("The audio devices did not respond - try again, or pick another microphone".into()),
        }
    }

    fn send(&self, c: Ctl) { if let Some((tx, _)) = self.ctl.lock().unwrap().as_ref() { let _ = tx.send(c); } }
    pub fn begin(&self, dir: PathBuf, already_ms: f64) { self.send(Ctl::Begin { dir, already_ms }); }
    pub fn pause(&self, on: bool) { self.send(Ctl::Pause(on)); }
    pub fn end(&self, obs_file: Option<String>) { self.send(Ctl::End { obs_file }); }

    /// Stop capturing; a take in progress is saved (as a mixed WAV). `wait`: block until written (app exit).
    pub fn close(&self, wait: bool) {
        let Some((tx, h)) = self.ctl.lock().unwrap().take() else { return };
        let _ = tx.send(Ctl::Quit);
        if wait { let _ = h.join(); }
    }
}

/// Microphones for the picker, plus the speaker the "Others" side is taken from.
pub fn devices() -> Value {
    let host = cpal::default_host();
    let mics: Vec<String> = host.input_devices().map(|it| it.filter(|d| !is_monitor(d)).map(|d| dname(&d)).filter(|n| !n.is_empty()).collect()).unwrap_or_default();
    json!({ "mics": mics,
            "default_mic": host.default_input_device().map(|d| dname(&d)),
            "speaker": host.default_output_device().map(|d| dname(&d)) })
}

fn dname(d: &cpal::Device) -> String { d.description().map(|x| x.name().to_string()).unwrap_or_default() }

/// PulseAudio/PipeWire list "what this output plays" as an input called `<output>.monitor`: not a microphone.
fn is_monitor(d: &cpal::Device) -> bool { cfg!(target_os = "linux") && d.id().is_ok_and(|i| i.id().ends_with(".monitor")) }

/// The device to capture to hear what `spk` plays: its monitor on Linux, elsewhere the output itself.
fn loopback_of(host: &cpal::Host, spk: &cpal::Device) -> Result<cpal::Device, String> {
    if !cfg!(target_os = "linux") { return Ok(spk.clone()); }
    let want = spk.id().map(|i| format!("{}.monitor", i.id())).unwrap_or_default();
    host.input_devices().ok().and_then(|mut it| it.find(|d| d.id().is_ok_and(|i| i.id() == want)))
        .ok_or_else(|| "Could not listen to the computer's sound. Bolo needs PipeWire (with pipewire-pulse) or PulseAudio for this.".into())
}

pub fn default_folder() -> PathBuf { crate::platform::videos_dir().join("Bolo") }

/// The folder audio-only recordings go to (Setup → Recordings folder).
pub fn folder(sh: &Shared) -> PathBuf {
    modules::get(sh)["recorder"]["folder"].as_str().filter(|s| !s.trim().is_empty()).map(PathBuf::from).unwrap_or_else(default_folder)
}

/// One input (mic or loopback): resampled to 16 kHz, cut into 20 ms frames, with voice detection.
struct Side {
    name: String,
    buf: Buf,
    rs: Resampler,
    pending: Vec<f32>,
    pos: u64, // samples processed since capture started
    floor: f32,
    min_rms: f32,
    hang: u32,
    level: f32,
}

/// The recording being written.
struct Take {
    base: PathBuf,   // <dir>/Meeting <time>
    tracks: PathBuf, // <base>.tracks
    w: [hound::WavWriter<std::io::BufWriter<std::fs::File>>; 2],
    written: [u64; 2],
    spoken: [u64; 2],
    paused: bool,
}

fn new_take(dir: &Path, already_ms: f64) -> Result<Take, String> {
    let base = dir.join(format!("Meeting {}", chrono::Local::now().format("%Y-%m-%d %H-%M-%S")));
    let tracks = base.with_extension("tracks");
    std::fs::create_dir_all(&tracks).map_err(|e| format!("Could not create {}: {e}", tracks.display()))?;
    let spec = hound::WavSpec { channels: 1, sample_rate: RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mk = |f: &str| hound::WavWriter::create(tracks.join(f), spec).map_err(|e| format!("Could not write the tracks: {e}"));
    let mut t = Take { w: [mk("you.wav")?, mk("others.wav")?], base, tracks, written: [0; 2], spoken: [0; 2], paused: false };
    let pre = (already_ms.max(0.0) / 1000.0 * RATE as f64) as u64;
    for k in 0..2 { for _ in 0..pre { let _ = t.w[k].write_sample(0i16); } t.written[k] = pre; }
    Ok(t)
}

fn run(sh: Shared, session: bool, ctl: mpsc::Receiver<Ctl>, ready: mpsc::SyncSender<Result<(), String>>,
       writing: Arc<AtomicBool>, elapsed_ms: Arc<AtomicU64>) {
    let cfg = modules::get(&sh)["recorder"].clone();
    let host = cpal::default_host();
    let want = cfg["mic"].as_str().unwrap_or("").to_string();
    let mic = (!want.is_empty()).then(|| host.input_devices().ok()?.find(|d| !is_monitor(d) && dname(d) == want)).flatten()
        .or_else(|| host.default_input_device());
    let Some(mic) = mic else { let _ = ready.send(Err("No microphone found. Plug one in or enable it in your sound settings.".into())); return };
    let Some(spk) = host.default_output_device() else { let _ = ready.send(Err("No speaker/headphone output found to record the other people from.".into())); return };

    let my_name = settings::load_config(&sh).get("my_name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let you = cfg["you_name"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from).or(my_name).unwrap_or_else(|| "You".into());
    let others = cfg["others_name"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Others").to_string();

    let (bm, bs): (Buf, Buf) = Default::default();
    let opened = open(&mic, false, bm.clone()).and_then(|m| loopback_of(&host, &spk).and_then(|l| open(&l, true, bs.clone())).map(|s| (m, s)));
    let ((ms, mrate), (ss, srate)) = match opened { Ok(x) => x, Err(e) => { let _ = ready.send(Err(e)); return; } };
    if let Err(e) = ms.play().and(ss.play()) { let _ = ready.send(Err(format!("Could not start audio capture: {e}"))); return; }

    let side = |name: String, buf: Buf, rate: u32, min_rms: f32| Side {
        name, buf, rs: Resampler::new(rate, RATE), pending: vec![], pos: 0, floor: min_rms, min_rms, hang: 0, level: 0.0 };
    let mut sides = [side(you, bm, mrate, 300.0), side(others, bs, srate, 120.0)];
    let names = [sides[0].name.clone(), sides[1].name.clone()];
    let clock = Instant::now();
    let live = settings::live_model(&sh) != "off";
    let http = reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap();
    let mut cutter = LiveCutter::at(RATE, clock);
    let mut take: Option<Take> = None;
    let (mic_name, spk_name) = (dname(&mic), dname(&spk));
    sh.update(|s| {
        s.recorder = Default::default();
        s.recorder.state = "live".into();
        s.recorder.session = session;
        s.recorder.mic = mic_name; s.recorder.speaker = spk_name;
    });
    let _ = ready.send(Ok(()));
    if !session {
        match new_take(&folder(&sh), 0.0) {
            Ok(t) => { cutter = LiveCutter::at(RATE, Instant::now()); take = Some(t); }
            Err(e) => sh.update(|s| s.recorder.error = Some(e)),
        }
    }

    let mut n = 0u32;
    loop {
        let mut quit = false;
        match ctl.recv_timeout(Duration::from_millis(20)) {
            Ok(Ctl::Begin { dir, already_ms }) => {
                if let Some(t) = take.take() { finish(&sh, t, None, &names, &cfg); }
                let dir = if dir.is_dir() { dir } else { folder(&sh) };
                match new_take(&dir, already_ms) {
                    Ok(t) => { cutter = LiveCutter::at(RATE, Instant::now() - Duration::from_millis(already_ms.max(0.0) as u64)); take = Some(t); }
                    Err(e) => sh.update(|s| { s.recorder.error = Some(e.clone()); s.last = Some(e); }),
                }
            }
            Ok(Ctl::Pause(p)) => if let Some(t) = take.as_mut() { t.paused = p; },
            Ok(Ctl::End { obs_file }) => if let Some(t) = take.take() { finish(&sh, t, obs_file, &names, &cfg); },
            Ok(Ctl::Quit) | Err(mpsc::RecvTimeoutError::Disconnected) => quit = true,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if quit { break; }
        let target = (clock.elapsed().as_secs_f64() * RATE as f64) as u64;
        for (k, s) in sides.iter_mut().enumerate() {
            let raw = std::mem::take(&mut *s.buf.lock().unwrap());
            s.rs.push(&raw, &mut s.pending);
            let have = s.pos + s.pending.len() as u64;
            if have + GAP < target { s.pending.resize(s.pending.len() + (target - LAT - have) as usize, 0.0); }
            while s.pending.len() >= FRAME {
                let fr: Vec<i16> = s.pending.drain(..FRAME).map(|x| (x.clamp(-1.0, 1.0) * 32767.0) as i16).collect();
                s.pos += FRAME as u64;
                let voice = frame(s, k as u64, &fr, live.then_some((&mut cutter, &http)));
                if let Some(t) = take.as_mut().filter(|t| !t.paused) {
                    for &x in &fr { let _ = t.w[k].write_sample(x); }
                    t.written[k] += FRAME as u64;
                    if voice { t.spoken[k] += FRAME as u64; }
                }
            }
        }
        writing.store(take.is_some(), Ordering::Relaxed);
        let el = take.as_ref().map(|t| t.written[0].max(t.written[1]) * 1000 / RATE as u64).unwrap_or(0);
        elapsed_ms.store(el, Ordering::Relaxed);
        n += 1;
        if n % 10 == 0 {
            let q = |x: f32| (x * 20.0).round() / 20.0;
            let state = match &take { Some(t) if t.paused => "paused", Some(_) => "recording", None => "live" };
            let file = take.as_ref().map(|t| t.base.display().to_string());
            let (ly, lo, ty, to) = (q(sides[0].level), q(sides[1].level), sides[0].hang > 0, sides[1].hang > 0);
            sh.update(|st| {
                let r = &mut st.recorder;
                r.state = state.into(); r.elapsed = (el / 100) as f64 / 10.0; r.file = file;
                r.you = ly; r.others = lo; r.you_talking = ty; r.others_talking = to;
            });
        }
    }
    drop(ms); drop(ss);
    writing.store(false, Ordering::Relaxed);
    if let Some(t) = take.take() { finish(&sh, t, None, &names, &cfg); }
    sh.update(|st| { let last = st.recorder.error.take(); st.recorder = Default::default(); st.recorder.state = "off".into(); st.recorder.error = last; });
}

/// One 20 ms frame: level, voice detection, live transcript. Returns whether it held voice.
fn frame(s: &mut Side, id: u64, fr: &[i16], live: Option<(&mut LiveCutter, &reqwest::Client)>) -> bool {
    let rms = (fr.iter().map(|&x| (x as f32) * (x as f32)).sum::<f32>() / FRAME as f32).sqrt();
    // noise floor: follows quiet levels down at once, creeps up slowly (so a long speech doesn't raise it)
    s.floor = if rms < s.floor { rms.max(1.0) } else { s.floor * 0.999 + rms * 0.001 };
    let voice = rms > s.min_rms.max(s.floor * 3.0);
    if voice { s.hang = HANGOVER; } else { s.hang = s.hang.saturating_sub(1); }
    s.level = (s.level * 0.8).max((rms / 32768.0 * 4.0).min(1.0));
    if let Some((cut, http)) = live {
        let utts = if s.hang > 0 { cut.tick(vec![(id, s.name.clone(), fr.to_vec())], &[]) } else { cut.tick(vec![], &[id]) };
        for u in utts { recorder::send_live_at(http, u, RATE, "recorder"); }
    }
    voice
}

/// Close the take. With an OBS video: tracks move next to it and the video is queued. Otherwise both sides are
/// mixed into `<base>.wav` and that is queued.
fn finish(sh: &Shared, mut t: Take, obs_file: Option<String>, names: &[String; 2], cfg: &Value) {
    sh.update(|st| { st.recorder.state = "saving".into(); st.recorder.you_talking = false; st.recorder.others_talking = false; });
    let total = t.written[0].max(t.written[1]);
    let mut users = serde_json::Map::new();
    let mut who = vec![];
    for (k, w) in t.w.into_iter().enumerate() {
        let mut w = w;
        for _ in t.written[k]..total { let _ = w.write_sample(0i16); }
        let _ = w.finalize();
        if t.spoken[k] < (RATE / 2) as u64 { continue; } // under half a second of voice: nothing said
        who.push(names[k].clone());
        users.insert(if k == 0 { "you" } else { "others" }.into(), json!({ "name": names[k], "file": if k == 0 { "you.wav" } else { "others.wav" },
            "spoken_s": (t.spoken[k] as f64 / RATE as f64 * 10.0).round() / 10.0, "diarize": k == 1 }));
    }
    let mut problem = None;
    let media: PathBuf = match obs_file.as_deref().map(PathBuf::from).filter(|p| p.is_file()) {
        Some(video) => {
            let dst = video.with_extension("tracks");
            let _ = std::fs::remove_dir_all(&dst);
            match std::fs::rename(&t.tracks, &dst) {
                Ok(_) => t.tracks = dst,
                Err(e) => problem = Some(format!("could not move the tracks next to the video ({e})")),
            }
            video
        }
        None => {
            let mix = t.base.with_extension("wav");
            if let Err(e) = mix_tracks(&t.tracks.join("you.wav"), &t.tracks.join("others.wav"), &mix) { problem = Some(format!("could not mix the tracks ({e})")); }
            mix
        }
    };
    let manifest = json!({ "recording": media, "source": "recorder", "sample_rate": RATE,
                           "duration_s": total as f64 / RATE as f64, "users": users });
    let _ = std::fs::write(t.tracks.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap());
    let name = media.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let msg = if let Some(p) = problem {
        format!("Saved the tracks in {} but {p}", t.tracks.display())
    } else if who.is_empty() {
        format!("Saved {name} - no speech heard, not transcribed")
    } else if cfg["auto_transcribe"].as_bool().unwrap_or(true) {
        let mut body = settings::load_config(sh).get("defaults").cloned().filter(|v| v.is_object()).unwrap_or_else(|| json!({}));
        body["paths"] = json!([media]);
        body["source"] = json!("recorder");
        let ok = tauri::async_runtime::block_on(async { reqwest::Client::new().post(Engine::url("/add")).json(&body).send().await.is_ok() });
        if ok { format!("Saved {name} - transcribing ({})", who.join(", ")) } else { format!("Saved {name} - engine not reachable, add it from Transcribe later") }
    } else {
        format!("Saved {name} ({})", who.join(", "))
    };
    sh.update(|st| { st.recorder.state = "live".into(); st.recorder.file = None; st.recorder.elapsed = 0.0; st.last = Some(msg); });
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

/// Open a capture stream that appends mono f32 samples to `buf`. `loopback`: record what an output device plays
/// (on Linux `dev` is then already the output's monitor, an ordinary input).
fn open(dev: &cpal::Device, loopback: bool, buf: Buf) -> Result<(cpal::Stream, u32), String> {
    let what = if loopback { "the computer's sound" } else { "the microphone" };
    let sc = if loopback && !cfg!(target_os = "linux") { dev.default_output_config() } else { dev.default_input_config() }
        .map_err(|e| format!("Could not read the format of {what}: {e}"))?;
    #[allow(unused_mut)]
    let (ch, rate, mut cfg) = (sc.channels() as usize, sc.sample_rate(), sc.config());
    // by default PulseAudio delivers ~170 ms at a time, close enough to GAP to be padded as if it were silence
    #[cfg(target_os = "linux")]
    { cfg.buffer_size = cpal::BufferSize::Fixed(rate / 50); }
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
