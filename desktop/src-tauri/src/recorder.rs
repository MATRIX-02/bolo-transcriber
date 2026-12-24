//! Per-speaker recording. While OBS records, every Discord user gets their own 48 kHz mono WAV on the
//! recording's timeline (silence where they don't talk), so tracks line up with the OBS video.
//! Finished utterances are also sent to the engine for the live transcript.
use crate::engine::Engine;
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub const RATE: u32 = 48_000;
const PER_MS: f64 = RATE as f64 / 1000.0;
const RESYNC_MS: f64 = 250.0;
/// songbird hands audio out ~playout_buffer_length (5) ticks after it arrived
const PLAYOUT_DELAY_MS: f64 = 100.0;
const FLUSH: u64 = RATE as u64 * 5; // every 5 s of speech
const LIVE_GAP_TICKS: u32 = 35; // 700 ms of silence ends an utterance
const LIVE_MAX_SAMPLES: usize = RATE as usize * 15;

struct Track {
    name: String,
    file: PathBuf,
    w: hound::WavWriter<BufWriter<fs::File>>,
    samples: u64,
    spoken: u64,
    // live transcript
    utt: Vec<i16>,
    utt_start: f64,
    quiet: u32,
}

impl Track {
    fn silence(&mut self, n: u64) {
        for _ in 0..n { let _ = self.w.write_sample(0i16); }
        self.samples += n;
    }
}

struct Session {
    dir: PathBuf,
    start: Instant,
    paused_ms: f64,
    pause_at: Option<Instant>,
    tracks: HashMap<u64, Track>,
}

impl Session {
    fn elapsed_ms(&self) -> f64 {
        let now = self.pause_at.unwrap_or_else(Instant::now);
        (now - self.start).as_secs_f64() * 1000.0 - self.paused_ms
    }
}

pub struct Utterance {
    pub name: String,
    pub offset: f64,
    pub pcm: Vec<i16>,
}

#[derive(Clone, Default)]
pub struct Recorder {
    s: Arc<Mutex<Option<Session>>>,
}

pub struct Stopped {
    pub dir: PathBuf,
    pub speakers: Vec<String>,
}

impl Recorder {
    pub fn active(&self) -> bool { self.s.lock().unwrap().is_some() }
    pub fn tracks(&self) -> usize { self.s.lock().unwrap().as_ref().map(|s| s.tracks.len()).unwrap_or(0) }
    pub fn elapsed(&self) -> f64 { self.s.lock().unwrap().as_ref().map(|s| s.elapsed_ms() / 1000.0).unwrap_or(0.0) }

    /// `already_ms`: how long OBS has been recording already (app started mid-recording).
    pub fn start(&self, base: &Path, already_ms: f64) -> anyhow::Result<PathBuf> {
        let mut g = self.s.lock().unwrap();
        if let Some(old) = g.take() { finish(old, None); }
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_millis();
        let dir = base.join(format!(".discord-session-{stamp}"));
        fs::create_dir_all(&dir)?;
        let start = Instant::now() - std::time::Duration::from_millis(already_ms.max(0.0) as u64);
        *g = Some(Session { dir: dir.clone(), start, paused_ms: 0.0, pause_at: None, tracks: HashMap::new() });
        Ok(dir)
    }

    pub fn pause(&self, on: bool) {
        if let Some(s) = self.s.lock().unwrap().as_mut() {
            match (on, s.pause_at) {
                (true, None) => s.pause_at = Some(Instant::now()),
                (false, Some(t)) => { s.paused_ms += t.elapsed().as_secs_f64() * 1000.0; s.pause_at = None; }
                _ => {}
            }
        }
    }

    /// One 20 ms tick of decoded audio per speaking user. Returns finished utterances for live transcription.
    pub fn tick(&self, audio: Vec<(u64, String, Vec<i16>)>, quiet: &[u64]) -> Vec<Utterance> {
        let mut out = vec![];
        let mut g = self.s.lock().unwrap();
        let Some(s) = g.as_mut() else { return out };
        if s.pause_at.is_some() { return out; }
        let now_ms = s.elapsed_ms() - PLAYOUT_DELAY_MS;
        for (id, name, pcm) in audio {
            if !s.tracks.contains_key(&id) {
                let file = s.dir.join(format!("{id}.wav"));
                let spec = hound::WavSpec { channels: 1, sample_rate: RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
                match hound::WavWriter::create(&file, spec) {
                    Ok(w) => { s.tracks.insert(id, Track { name: name.clone(), file, w, samples: 0, spoken: 0, utt: vec![], utt_start: 0.0, quiet: 0 }); }
                    Err(e) => { eprintln!("track create failed: {e}"); continue; }
                }
            }
            let t = s.tracks.get_mut(&id).unwrap();
            t.name = name;
            let n = pcm.len() as u64;
            let target = ((now_ms * PER_MS).round() as i64 - n as i64).max(0) as u64;
            // re-align to the wall clock when packets were lost or the bot reconnected; never drop speech
            if target > t.samples && (target - t.samples) as f64 > RESYNC_MS * PER_MS { t.silence(target - t.samples); }
            if t.utt.is_empty() { t.utt_start = t.samples as f64 / RATE as f64; }
            for &x in &pcm { let _ = t.w.write_sample(x); }
            t.samples += n;
            // keep the file's header current, so a crash leaves a playable track
            if t.spoken / FLUSH != (t.spoken + n) / FLUSH { let _ = t.w.flush(); }
            t.spoken += n;
            t.utt.extend_from_slice(&pcm);
            t.quiet = 0;
            if t.utt.len() >= LIVE_MAX_SAMPLES { out.push(take_utt(t)); }
        }
        let now_samples = (now_ms * PER_MS).round().max(0.0) as u64;
        for id in quiet {
            if let Some(t) = s.tracks.get_mut(id) {
                if now_samples > t.samples { t.silence(now_samples - t.samples); } // keep silent users on the clock
                if !t.utt.is_empty() {
                    t.quiet += 1;
                    if t.quiet >= LIVE_GAP_TICKS { out.push(take_utt(t)); }
                }
            }
        }
        out
    }

    /// Close every track, move them next to the recording as '<name>.discord/' and write manifest.json.
    pub fn stop(&self, output_path: Option<&str>) -> Option<Stopped> {
        let s = self.s.lock().unwrap().take()?;
        Some(finish(s, output_path))
    }
}

/// Live transcript without recording: when OBS is not recording, cut each speaker's audio into utterances
/// (same rules as the recorder) without writing any files. Offsets count from the first speech heard.
pub struct LiveCutter {
    start: Option<Instant>,
    max: usize,
    users: HashMap<u64, (String, Vec<i16>, f64, u32)>, // name, pcm, start offset (s), quiet ticks
}

impl Default for LiveCutter {
    fn default() -> Self { Self { start: None, max: LIVE_MAX_SAMPLES, users: HashMap::new() } }
}

impl LiveCutter {
    /// For other sample rates (16 kHz for Meetings · Any app); offsets count from `start`.
    pub fn at(rate: u32, start: Instant) -> Self { Self { start: Some(start), max: rate as usize * 15, users: HashMap::new() } }

    pub fn reset(&mut self) { self.start = None; self.users.clear(); }

    pub fn tick(&mut self, audio: Vec<(u64, String, Vec<i16>)>, quiet: &[u64]) -> Vec<Utterance> {
        let mut out = vec![];
        if audio.is_empty() && self.users.is_empty() { return out; }
        let now = self.start.get_or_insert_with(Instant::now).elapsed().as_secs_f64();
        for (id, name, pcm) in audio {
            let u = self.users.entry(id).or_insert_with(|| (name.clone(), vec![], now, 0));
            u.0 = name;
            if u.1.is_empty() { u.2 = now; }
            u.1.extend_from_slice(&pcm);
            u.3 = 0;
            if u.1.len() >= self.max { out.push(Utterance { name: u.0.clone(), offset: u.2, pcm: std::mem::take(&mut u.1) }); }
        }
        for id in quiet {
            if let Some(u) = self.users.get_mut(id) {
                if u.1.is_empty() { continue; }
                u.3 += 1;
                if u.3 >= LIVE_GAP_TICKS { u.3 = 0; out.push(Utterance { name: u.0.clone(), offset: u.2, pcm: std::mem::take(&mut u.1) }); }
            }
        }
        out
    }
}

fn take_utt(t: &mut Track) -> Utterance {
    t.quiet = 0;
    Utterance { name: t.name.clone(), offset: t.utt_start, pcm: std::mem::take(&mut t.utt) }
}

fn finish(s: Session, output_path: Option<&str>) -> Stopped {
    let total = (s.elapsed_ms() * PER_MS).round().max(0.0) as u64;
    let mut users = serde_json::Map::new();
    let mut speakers = vec![];
    for (id, mut t) in s.tracks {
        if total > t.samples { t.silence(total - t.samples); }
        let _ = t.w.finalize();
        if t.spoken < (RATE / 2) as u64 { let _ = fs::remove_file(&t.file); continue; } // <0.5 s: noise
        speakers.push(t.name.clone());
        users.insert(id.to_string(), json!({ "name": t.name, "file": format!("{id}.wav"),
                                             "spoken_s": (t.spoken as f64 / RATE as f64 * 10.0).round() / 10.0 }));
    }
    let mut dir = s.dir.clone();
    if let Some(p) = output_path {
        let target = Path::new(p).with_extension("discord");
        let _ = fs::remove_dir_all(&target);
        match fs::rename(&s.dir, &target) {
            Ok(_) => dir = target,
            Err(e) => eprintln!("could not move tracks next to recording: {e}"),
        }
    }
    let manifest = json!({ "recording": output_path, "sample_rate": RATE, "duration_s": total as f64 / RATE as f64, "users": users });
    let _ = fs::write(dir.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap());
    Stopped { dir, speakers }
}

/// Fire-and-forget POST of one utterance to the engine's live transcriber.
pub fn send_live(http: &reqwest::Client, u: Utterance) { send_live_at(http, u, RATE, "discord") }

/// Same, for any sample rate and source (the UI shows each source's lines on its own page). Callable from any thread.
pub fn send_live_at(http: &reqwest::Client, u: Utterance, rate: u32, source: &str) {
    if u.pcm.len() < (rate as usize) / 3 { return; } // <0.33 s: coughs, clicks
    let mut bytes = Vec::with_capacity(u.pcm.len() * 2);
    for x in &u.pcm { bytes.extend_from_slice(&x.to_le_bytes()); }
    let url = format!("{}?rate={rate}&offset={:.2}&name={}&source={source}", Engine::url("/live"), u.offset, urlencode(&u.name));
    let http = http.clone();
    tauri::async_runtime::spawn(async move { let _ = http.post(url).body(bytes).send().await; });
}

fn urlencode(s: &str) -> String {
    s.bytes().map(|b| match b {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
        _ => format!("%{b:02X}"),
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_cutter_without_recording() {
        let mut c = LiveCutter::default();
        // 1 s of speech from Rahul (50 ticks x 20 ms), then silence
        for _ in 0..50 { assert!(c.tick(vec![(7, "Rahul".into(), vec![100i16; 960])], &[]).is_empty()); }
        let mut got = vec![];
        for _ in 0..LIVE_GAP_TICKS { got.extend(c.tick(vec![], &[7])); }
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].name, "Rahul");
        assert_eq!(got[0].pcm.len(), 50 * 960);
        // more silence produces nothing new
        assert!(c.tick(vec![], &[7]).is_empty());
    }
}
