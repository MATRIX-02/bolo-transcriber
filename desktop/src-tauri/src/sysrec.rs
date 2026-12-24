//! The recorder: captures your microphone ("You") and everything your computer plays ("Others": WASAPI
//! loopback on Windows, the output's monitor on Linux, a Core Audio tap on macOS 14.2+) as two 16 kHz mono tracks on one clock. That covers Zoom, Meet, Teams, a browser call, etc.
//!
//! Opened, it only measures levels. Nothing is written or transcribed until a take begins (or "live transcript
//! only" is chosen):
//! - **With the screen** (Bolo's own recorder in capture.rs, or OBS in obs.rs): both sides go to
//!   `Meeting <time>.tracks/`. When the video is saved, the folder is renamed `<video>.tracks/` and the video is
//!   queued: the engine transcribes each side separately, so your lines carry your name.
//! - **Sound only**: writes `Meeting <time>.wav` (both sides mixed) next to its `.tracks/` folder.
//! - **Names from Discord**, on top of either: the bot's per-person tracks (`people`) replace those two when it
//!   heard anyone; when it did not, the recording is transcribed as usual.
use crate::engine::Engine;
use crate::recorder::{self, LiveCutter, Recorder};
use crate::state::Shared;
use crate::{modules, settings};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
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
    /// Start writing a take into `dir` (the video's folder; None = the chosen folder). `already_ms`: OBS was
    /// already recording this long (app connected mid-recording) - that much silence is written first.
    Begin { dir: Option<PathBuf>, already_ms: f64 },
    Pause(bool),
    /// Finish the take. `video`: the file just saved (tracks go next to it); None = save a mixed WAV.
    End { video: Option<String> },
    /// Forget the take: the video could not start and begins again.
    Discard,
    /// Live transcript without saving anything.
    Listen(bool),
    /// Another microphone was chosen.
    Reload,
    Quit,
}

#[derive(Default)]
pub struct SysRec {
    ctl: Mutex<Option<(mpsc::Sender<Ctl>, std::thread::JoinHandle<()>)>>,
    writing: Arc<AtomicBool>,
    /// The live transcript is wanted right now (the Discord bot asks this too).
    pub transcribing: Arc<AtomicBool>,
    /// One track per person on Discord, when names come from there.
    pub people: Recorder,
}

impl SysRec {
    /// The microphone and the computer's sound are open.
    pub fn running(&self) -> bool { self.ctl.lock().unwrap().is_some() }
    /// A take is being written.
    pub fn writing(&self) -> bool { self.writing.load(Ordering::Relaxed) }

    /// Open the mic + loopback. `video`: who records the screen (see `RecorderStatus::video`).
    pub fn open(&self, sh: &Shared, video: &str) -> Result<(), String> {
        let mut ctl = self.ctl.lock().unwrap();
        if ctl.is_some() { return Ok(()); }
        let (tx, rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let (sh2, w, t, p, v) = (sh.clone(), self.writing.clone(), self.transcribing.clone(), self.people.clone(), video.to_string());
        let h = std::thread::Builder::new().name("sysrec".into())
            .spawn(move || run(sh2, v, rx, ready_tx, w, t, p)).map_err(|e| e.to_string())?;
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
    pub fn begin(&self, dir: Option<PathBuf>, already_ms: f64) { self.send(Ctl::Begin { dir, already_ms }); }
    pub fn pause(&self, on: bool) { self.send(Ctl::Pause(on)); }
    pub fn end(&self, video: Option<String>) { self.send(Ctl::End { video }); }
    pub fn discard(&self) { self.send(Ctl::Discard); }
    pub fn listen(&self, on: bool) { self.send(Ctl::Listen(on)); }
    pub fn reload(&self) { self.send(Ctl::Reload); }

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

fn device_id(d: &cpal::Device) -> String { d.id().map(|i| i.id().to_string()).unwrap_or_default() }

/// The chosen microphone if it is there, else the system's default one.
fn pick_mic(host: &cpal::Host, want: &str) -> Option<cpal::Device> {
    (!want.is_empty()).then(|| host.input_devices().ok()?.find(|d| !is_monitor(d) && dname(d) == want)).flatten()
        .or_else(|| host.default_input_device())
}

/// The microphone as the sound system names it, for the screen recorder; "default" when none was chosen.
pub fn mic_id(sh: &Shared) -> String {
    let want = modules::get(sh)["recorder"]["mic"].as_str().unwrap_or("").to_string();
    if want.is_empty() { return "default".into(); }
    pick_mic(&cpal::default_host(), &want).map(|d| device_id(&d)).filter(|s| !s.is_empty()).unwrap_or_else(|| "default".into())
}

/// Tells the capture thread when headphones or a microphone are plugged in, removed or switched. Asking the
/// sound system can block for a moment, so this has its own thread. Ends with the receiver.
fn watch_devices(want: Arc<Mutex<String>>, mut now: [String; 2], tx: mpsc::Sender<()>, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
      let mut host = cpal::default_host();
      while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(1500));
        let w = want.lock().unwrap().clone();
        let ids = [pick_mic(&host, &w), host.default_output_device()].map(|d| d.map(|d| device_id(&d)).unwrap_or_default());
        // with nothing plugged in there is nothing to switch to: keep waiting
        if ids.iter().any(|i| i.is_empty()) { host = cpal::default_host(); continue; } // or the sound server restarted
        if ids != now { now = ids; if tx.send(()).is_err() { return; } }
      }
    });
}

/// The device to capture to hear what `spk` plays: its monitor on Linux, elsewhere the output itself.
fn loopback_of(host: &cpal::Host, spk: &cpal::Device) -> Result<cpal::Device, String> {
    if !cfg!(target_os = "linux") { return Ok(spk.clone()); }
    let want = spk.id().map(|i| format!("{}.monitor", i.id())).unwrap_or_default();
    host.input_devices().ok().and_then(|mut it| it.find(|d| d.id().is_ok_and(|i| i.id() == want)))
        .ok_or_else(|| "Could not listen to the computer's sound. Bolo needs PipeWire (with pipewire-pulse) or PulseAudio for this.".into())
}

pub fn default_folder() -> PathBuf { crate::platform::videos_dir().join("Bolo") }

/// Where recordings go (Settings → Recording).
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

/// "You" and the other side, as they are called in the transcript.
fn names(sh: &Shared, cfg: &Value) -> [String; 2] {
    let set = |k: &str| cfg[k].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let my_name = || settings::load_config(sh).get("my_name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    [set("you_name").or_else(my_name).unwrap_or_else(|| "You".into()), set("others_name").unwrap_or_else(|| "Others".into())]
}

fn run(sh: Shared, video: String, ctl: mpsc::Receiver<Ctl>, ready: mpsc::SyncSender<Result<(), String>>,
       writing: Arc<AtomicBool>, transcribing: Arc<AtomicBool>, people: Recorder) {
    let mut cfg = modules::get(&sh)["recorder"].clone();
    let host = cpal::default_host();
    let want = Arc::new(Mutex::new(cfg["mic"].as_str().unwrap_or("").to_string()));
    let Some(mic) = pick_mic(&host, cfg["mic"].as_str().unwrap_or("")) else { let _ = ready.send(Err("No microphone found. Plug one in or enable it in your sound settings.".into())); return };
    let Some(spk) = host.default_output_device() else { let _ = ready.send(Err("No speaker/headphone output found to record the other people from.".into())); return };

    let [you, others] = names(&sh, &cfg);
    let (bm, bs): (Buf, Buf) = Default::default();
    let opened = open(&mic, false, bm.clone()).and_then(|m| loopback_of(&host, &spk).and_then(|l| open(&l, true, bs.clone())).map(|s| (m, s)));
    let ((mut ms, mrate), (mut ss, srate)) = match opened { Ok(x) => x, Err(e) => { let _ = ready.send(Err(e)); return; } };
    if let Err(e) = ms.play().and(ss.play()) { let _ = ready.send(Err(format!("Could not start audio capture: {e}"))); return; }

    let side = |name: String, buf: Buf, rate: u32, min_rms: f32| Side {
        name, buf, rs: Resampler::new(rate, RATE), pending: vec![], pos: 0, floor: min_rms, min_rms, hang: 0, level: 0.0 };
    let mut sides = [side(you, bm, mrate, 300.0), side(others, bs, srate, 120.0)];
    let clock = Instant::now();
    let (mut listening, mut can_live, mut discord) = (false, true, false);
    let http = reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap();
    let mut cutter = LiveCutter::at(RATE, clock);
    let mut take: Option<Take> = None;
    let (mic_name, spk_name) = (dname(&mic), dname(&spk));
    let (dev_tx, dev_rx) = mpsc::channel();
    let stop_watch = Arc::new(AtomicBool::new(false));
    watch_devices(want.clone(), [device_id(&mic), device_id(&spk)], dev_tx, stop_watch.clone());
    sh.update(|s| {
        let saved = s.recorder.saved.take();
        s.recorder = Default::default();
        s.recorder.state = "ready".into();
        s.recorder.video = video.clone(); s.recorder.saved = saved;
        s.recorder.mic = mic_name; s.recorder.speaker = spk_name;
    });
    let _ = ready.send(Ok(()));

    let mut n = 0u32;
    loop {
        let (mut quit, mut switched) = (false, false);
        match ctl.recv_timeout(Duration::from_millis(20)) {
            Ok(Ctl::Begin { dir, already_ms }) => {
                if let Some(t) = take.take() { finish(&sh, t, None, &sides, &cfg, &people); }
                cfg = modules::get(&sh)["recorder"].clone();
                let [you, others] = names(&sh, &cfg);
                (sides[0].name, sides[1].name) = (you, others);
                can_live = settings::live_model(&sh) != "off";
                let dir = dir.filter(|d| d.is_dir()).unwrap_or_else(|| folder(&sh));
                match new_take(&dir, already_ms) {
                    Ok(t) => {
                        cutter = LiveCutter::at(RATE, Instant::now() - Duration::from_millis(already_ms.max(0.0) as u64));
                        remember(&sh, &t, &sides, video == "none");
                        if cfg["names"] == "discord" { if let Err(e) = people.start(&dir, already_ms) { tracing::warn!("no per-person tracks: {e}"); } }
                        sh.update(|s| { s.recorder.error = None; s.recorder.saved = None; s.last = Some("Recording".into()); });
                        take = Some(t);
                    }
                    Err(e) => sh.update(|s| { s.recorder.error = Some(e.clone()); s.last = Some(e); }),
                }
            }
            Ok(Ctl::Pause(p)) => if let Some(t) = take.as_mut() { t.paused = p; people.pause(p); },
            Ok(Ctl::End { video }) => if let Some(t) = take.take() { listening = false; finish(&sh, t, video, &sides, &cfg, &people); },
            Ok(Ctl::Discard) => if let Some(t) = take.take() {
                let dir = t.tracks.clone();
                drop(t); // closes the files
                let _ = std::fs::remove_dir_all(dir);
                if let Some(p) = people.stop(None) { let _ = std::fs::remove_dir_all(p.dir); }
                let _ = std::fs::remove_file(marker(&sh));
            },
            Ok(Ctl::Listen(on)) => { listening = on; can_live = settings::live_model(&sh) != "off"; if take.is_none() { cutter = LiveCutter::at(RATE, Instant::now()); } }
            Ok(Ctl::Reload) => { *want.lock().unwrap() = modules::get(&sh)["recorder"]["mic"].as_str().unwrap_or("").to_string(); switched = true; }
            Ok(Ctl::Quit) | Err(mpsc::RecvTimeoutError::Disconnected) => quit = true,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if quit { break; }
        // switched headphones, unplugged a microphone...: carry on with what is there now. The tracks are written
        // by the clock, so the moment in between becomes silence and everything after it stays in place.
        if dev_rx.try_iter().last().is_some() || switched {
            let w = want.lock().unwrap().clone();
            if let (Some(mic), Some(spk)) = (pick_mic(&host, &w), host.default_output_device()) {
                let started = |(s, r): (cpal::Stream, u32)| s.play().map(|_| (s, r)).map_err(|e| e.to_string());
                let new = [open(&mic, false, sides[0].buf.clone()).and_then(started),
                           loopback_of(&host, &spk).and_then(|l| open(&l, true, sides[1].buf.clone())).and_then(started)];
                let [m, s] = new;
                let mut lost = None;
                match m { Ok((s, r)) => { ms = s; sides[0].rs = Resampler::new(r, RATE); } Err(e) => lost = Some(e) }
                match s { Ok((s, r)) => { ss = s; sides[1].rs = Resampler::new(r, RATE); } Err(e) => lost = Some(e) }
                sh.update(|st| { st.recorder.mic = dname(&mic); st.recorder.speaker = dname(&spk); st.recorder.error = lost; });
                tauri::Manager::state::<crate::App>(&sh.app).capture.audio_changed();
            }
        }
        // the live lines come from here, or with everyone's name from the bot once it is in the call
        let live = can_live && (take.as_ref().is_some_and(|t| !t.paused) || listening);
        transcribing.store(live, Ordering::Relaxed);
        if n % 10 == 0 { discord = cfg["names"] == "discord" && sh.status().discord.channel.is_some(); }
        let target = (clock.elapsed().as_secs_f64() * RATE as f64) as u64;
        for (k, s) in sides.iter_mut().enumerate() {
            let raw = std::mem::take(&mut *s.buf.lock().unwrap());
            s.rs.push(&raw, &mut s.pending);
            let have = s.pos + s.pending.len() as u64;
            if have + GAP < target { s.pending.resize(s.pending.len() + (target - LAT - have) as usize, 0.0); }
            while s.pending.len() >= FRAME {
                let fr: Vec<i16> = s.pending.drain(..FRAME).map(|x| (x.clamp(-1.0, 1.0) * 32767.0) as i16).collect();
                s.pos += FRAME as u64;
                let voice = frame(s, k as u64, &fr, (live && !discord).then_some((&mut cutter, &http)));
                if let Some(t) = take.as_mut().filter(|t| !t.paused) {
                    for &x in &fr { let _ = t.w[k].write_sample(x); }
                    t.written[k] += FRAME as u64;
                    if voice { t.spoken[k] += FRAME as u64; }
                }
            }
        }
        writing.store(take.is_some(), Ordering::Relaxed);
        let el = take.as_ref().map(|t| t.written[0].max(t.written[1]) * 1000 / RATE as u64).unwrap_or(0);
        n += 1;
        // keep the files' headers current, so a crash leaves playable tracks
        if n % 250 == 0 { if let Some(t) = take.as_mut() { for w in &mut t.w { let _ = w.flush(); } } }
        if n % 10 == 0 {
            let q = |x: f32| (x * 20.0).round() / 20.0;
            let state = match &take { Some(t) if t.paused => "paused", Some(_) => "recording", None if listening => "live", None => "ready" };
            let file = take.as_ref().map(|t| t.base.display().to_string());
            let (ly, lo, ty, to) = (q(sides[0].level), q(sides[1].level), sides[0].hang > 0, sides[1].hang > 0);
            sh.update(|st| {
                let r = &mut st.recorder;
                r.state = state.into(); r.elapsed = (el / 100) as f64 / 10.0; r.file = file;
                r.you = ly; r.others = lo; r.you_talking = ty; r.others_talking = to;
            });
        }
    }
    stop_watch.store(true, Ordering::Relaxed);
    drop(ms); drop(ss);
    writing.store(false, Ordering::Relaxed); transcribing.store(false, Ordering::Relaxed);
    if let Some(t) = take.take() { finish(&sh, t, None, &sides, &cfg, &people); }
    sh.update(|st| {
        let (error, saved) = (st.recorder.error.take(), st.recorder.saved.take());
        st.recorder = Default::default(); st.recorder.state = "off".into(); st.recorder.error = error; st.recorder.saved = saved;
    });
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

/// Which tracks are being written and whose they are, for `recover`.
fn marker(sh: &Shared) -> PathBuf { sh.file("recording-tracks.json") }
fn remember(sh: &Shared, t: &Take, sides: &[Side; 2], audio_only: bool) {
    let _ = std::fs::write(marker(sh), json!({ "tracks": t.tracks, "names": [&sides[0].name, &sides[1].name], "audio_only": audio_only }).to_string());
}

/// Bolo was killed during a recording: finish what `finish` could not. `video`: what Bolo's own screen recorder
/// saved. Returns the file to transcribe: the video, or the mixed sound of an audio-only recording.
pub fn recover(sh: &Shared, video: Option<&Path>) -> Option<PathBuf> {
    let m: Value = serde_json::from_str(&std::fs::read_to_string(marker(sh)).ok()?).ok()?;
    let _ = std::fs::remove_file(marker(sh));
    let names = [0, 1].map(|k| m["names"][k].as_str().unwrap_or(["You", "Others"][k]).to_string());
    restore(Path::new(m["tracks"].as_str()?), &names, m["audio_only"] == true, video)
}

fn restore(tracks: &Path, names: &[String; 2], audio_only: bool, video: Option<&Path>) -> Option<PathBuf> {
    if !tracks.is_dir() { return None; }
    let media = match video {
        Some(v) => v.to_path_buf(),
        None if audio_only => {
            let mix = tracks.with_extension("wav");
            mix_tracks(&tracks.join("you.wav"), &tracks.join("others.wav"), &mix).ok()?;
            mix
        }
        None => return None, // OBS has the video; the tracks stay where they are
    };
    let tracks = move_tracks(tracks, &media).ok()?;
    let (mut users, mut total) = (serde_json::Map::new(), 0.0f64);
    for (k, id) in ["you", "others"].into_iter().enumerate() {
        let file = format!("{id}.wav");
        let Ok(r) = hound::WavReader::open(tracks.join(&file)) else { continue };
        // how much was spoken was only known to the running app; the length is close enough to go on with
        let s = r.duration() as f64 / RATE as f64;
        total = total.max(s);
        if s >= 0.5 { users.insert(id.into(), json!({ "name": names[k], "file": file, "spoken_s": s, "diarize": k == 1 })); }
    }
    let manifest = json!({ "recording": media, "source": "recorder", "sample_rate": RATE, "duration_s": total, "users": users });
    std::fs::write(tracks.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap()).ok()?;
    Some(media)
}

/// Close the take. With a video: tracks move next to it and the video is queued. Otherwise both sides are
/// mixed into `<base>.wav` and that is queued.
fn finish(sh: &Shared, mut t: Take, video: Option<String>, sides: &[Side; 2], cfg: &Value, people: &Recorder) {
    sh.update(|st| { st.recorder.state = "saving".into(); st.recorder.you_talking = false; st.recorder.others_talking = false; });
    let total = t.written[0].max(t.written[1]);
    let mut users = serde_json::Map::new();
    let mut who = vec![];
    for (k, w) in t.w.into_iter().enumerate() {
        let mut w = w;
        for _ in t.written[k]..total { let _ = w.write_sample(0i16); }
        let _ = w.finalize();
        if t.spoken[k] < (RATE / 2) as u64 { continue; } // under half a second of voice: nothing said
        who.push(sides[k].name.clone());
        users.insert(if k == 0 { "you" } else { "others" }.into(), json!({ "name": sides[k].name, "file": if k == 0 { "you.wav" } else { "others.wav" },
            "spoken_s": (t.spoken[k] as f64 / RATE as f64 * 10.0).round() / 10.0, "diarize": k == 1 }));
    }
    let mut problem = None;
    let media: PathBuf = match video.as_deref().map(PathBuf::from).filter(|p| p.is_file()) {
        Some(video) => {
            match move_tracks(&t.tracks, &video) {
                Ok(dst) => t.tracks = dst,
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
    // the bot heard people: their own tracks are exact, also when they talk over each other
    if let Some(p) = people.stop(media.is_file().then(|| media.display().to_string()).as_deref()) {
        if p.speakers.is_empty() { let _ = std::fs::remove_dir_all(&p.dir); }
        else { who = p.speakers; let _ = std::fs::remove_dir_all(&t.tracks); }
    }
    let _ = std::fs::remove_file(marker(sh));
    let name = media.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let msg = if let Some(p) = problem {
        format!("Saved the tracks in {} but {p}", t.tracks.display())
    } else if who.is_empty() {
        format!("Saved {name} - no speech heard, not transcribed")
    } else if cfg["auto_transcribe"].as_bool().unwrap_or(true) {
        // model and language are the engine's own settings
        let d = settings::load_config(sh).get("defaults").cloned().unwrap_or(Value::Null);
        let body = json!({ "paths": [media], "source": "recorder", "speakers": cfg["names"] != "one",
                           "formats": d["formats"].as_str().unwrap_or("both") });
        let ok = tauri::async_runtime::block_on(async { reqwest::Client::new().post(Engine::url("/add")).json(&body).send().await.is_ok() });
        if ok { format!("Saved {name} - transcribing ({})", who.join(", ")) } else { format!("Saved {name} - the engine is not running, so import it from the Library later") }
    } else {
        format!("Saved {name} ({})", who.join(", "))
    };
    let saved = media.is_file().then(|| media.display().to_string());
    sh.update(|st| {
        st.recorder.state = "ready".into(); st.recorder.file = None; st.recorder.elapsed = 0.0;
        st.recorder.saved = saved; st.last = Some(msg);
    });
    crate::after_recording(sh);
}

/// Rename the tracks folder to `<video>.tracks`, replacing one left from an older take. Bolo's own recorder names
/// both after the time, so it can already have that name: then it must be left alone, not "replaced".
fn move_tracks(tracks: &Path, video: &Path) -> std::io::Result<PathBuf> {
    let dst = video.with_extension("tracks");
    if dst != tracks {
        let _ = std::fs::remove_dir_all(&dst);
        std::fs::rename(tracks, &dst)?;
    }
    Ok(dst)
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
    // On Linux the sound server converts, so the device's own format does not matter (many USB microphones are 24-bit).
    // Elsewhere the stream has to use the device's format.
    let format = if cfg!(target_os = "linux") { cpal::SampleFormat::F32 } else { sc.sample_format() };
    use cpal::SampleFormat as F;
    let s = match format {
        F::F32 => build::<f32>(dev, cfg, ch, buf),
        F::F64 => build::<f64>(dev, cfg, ch, buf),
        F::I8 => build::<i8>(dev, cfg, ch, buf),
        F::I16 => build::<i16>(dev, cfg, ch, buf),
        F::I24 => build::<cpal::I24>(dev, cfg, ch, buf),
        F::I32 => build::<i32>(dev, cfg, ch, buf),
        F::U8 => build::<u8>(dev, cfg, ch, buf),
        F::U16 => build::<u16>(dev, cfg, ch, buf),
        F::U24 => build::<cpal::U24>(dev, cfg, ch, buf),
        F::U32 => build::<u32>(dev, cfg, ch, buf),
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

    /// By hand, with a 440 Hz tone at half volume on the microphone (or "Monitor of ...") called MIC: `MIC=... cargo test hears -- --ignored
    /// --nocapture`. By name, because only then the library reports the device's own format instead of the server's.
    #[test]
    #[ignore]
    fn hears_a_microphone() {
        let buf: Buf = Default::default();
        let want = std::env::var("MIC").unwrap();
        crate::platform::sound_cookie();
        let dev = cpal::default_host().input_devices().unwrap().find(|d| dname(d) == want).unwrap();
        let format = dev.default_input_config().unwrap();
        let (s, rate) = open(&dev, false, buf.clone()).unwrap();
        s.play().unwrap();
        std::thread::sleep(Duration::from_millis(1300));
        let (raw, mut x) = (std::mem::take(&mut *buf.lock().unwrap()), vec![]);
        Resampler::new(rate, RATE).push(&raw, &mut x);
        let x = &x[x.len() - RATE as usize / 2..];
        let hz = x.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() * 2;
        let peak = x.iter().fold(0f32, |m, v| m.max(v.abs()));
        println!("{:?} {} Hz {} ch: heard {hz} Hz, peak {peak:.2}", format.sample_format(), rate, format.channels());
        assert!((436..=444).contains(&hz) && (0.4..0.6).contains(&peak));
    }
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
    fn keeps_tracks_that_already_have_the_videos_name() {
        let dir = std::env::temp_dir().join(format!("bolo-tracks-{}", std::process::id()));
        let video = dir.join("Meeting 1.mp4");
        for from in ["Meeting 1.tracks", "Meeting 2.tracks"] { // same second as the video, and a second later
            let t = dir.join(from);
            std::fs::create_dir_all(&t).unwrap();
            std::fs::write(t.join("you.wav"), from).unwrap();
            let dst = move_tracks(&t, &video).unwrap();
            assert_eq!(dst, dir.join("Meeting 1.tracks"));
            assert_eq!(std::fs::read_to_string(dst.join("you.wav")).unwrap(), from);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn puts_a_cut_off_recording_back_together() {
        let dir = std::env::temp_dir().join(format!("bolo-restore-{}", std::process::id()));
        let names = ["Mina".to_string(), "Others".to_string()];
        let make = |name: &str| {
            let t = dir.join(name);
            std::fs::create_dir_all(&t).unwrap();
            let spec = hound::WavSpec { channels: 1, sample_rate: RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
            for f in ["you.wav", "others.wav"] {
                let mut w = hound::WavWriter::create(t.join(f), spec).unwrap();
                for _ in 0..RATE * 2 { w.write_sample(500i16).unwrap(); }
                w.flush().unwrap();
                for _ in 0..RATE { w.write_sample(500i16).unwrap(); }
                std::mem::forget(w); // killed: the header still says 2 seconds
            }
            t
        };
        let video = dir.join("Meeting 10-57-59.mp4");
        let t = make("Meeting 10-58-00.tracks");
        std::fs::write(&video, "x").unwrap();
        assert_eq!(restore(&t, &names, false, Some(&video)), Some(video.clone()));
        let m: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("Meeting 10-57-59.tracks/manifest.json")).unwrap()).unwrap();
        assert_eq!((m["users"]["you"]["name"].as_str(), m["duration_s"].as_f64()), (Some("Mina"), Some(2.0)));
        let t = make("Meeting 11-00-00.tracks");
        assert_eq!(restore(&t, &names, false, None), None);
        assert_eq!(restore(&t, &names, true, None), Some(dir.join("Meeting 11-00-00.wav")));
        assert!(t.join("manifest.json").is_file());
        let _ = std::fs::remove_dir_all(dir);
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
