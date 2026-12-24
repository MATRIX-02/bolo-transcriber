//! OBS via obs-websocket: recording start/pause/stop drives the meeting recorder of the running session
//! (Discord per-speaker tracks, or Any app mic + computer sound).
use crate::engine::Engine;
use crate::recorder::Recorder;
use crate::sysrec::SysRec;
use crate::settings;
use crate::state::Shared;
use futures_util::StreamExt;
use obws::events::{Event, OutputState};
use serde_json::json;
use std::path::PathBuf;
use std::time::Duration;

/// What OBS recording drives.
#[derive(Clone)]
pub enum Sink {
    Discord(Recorder),
    Call(std::sync::Arc<SysRec>),
}

impl Sink {
    fn active(&self) -> bool { match self { Sink::Discord(r) => r.active(), Sink::Call(c) => c.writing() } }
    pub fn pause(&self, on: bool) { match self { Sink::Discord(r) => r.pause(on), Sink::Call(c) => c.pause(on) } }
    fn elapsed(&self) -> f64 { match self { Sink::Discord(r) => r.elapsed(), Sink::Call(c) => c.elapsed() } }
}

pub async fn run(sh: Shared, rec: Sink, reconnect: std::sync::Arc<tokio::sync::Notify>) {
    loop {
        let agent = settings::agent(&sh);
        let host = agent.get("obs_host").and_then(|v| v.as_str()).unwrap_or("localhost").to_string();
        let port = agent.get("obs_port").and_then(|v| v.as_u64()).unwrap_or(4455) as u16;
        let pw = settings::secret(&sh, "obs_password.txt");
        let pw = if pw.is_empty() { None } else { Some(pw) };
        match tokio::time::timeout(Duration::from_secs(5), obws::Client::connect(&host, port, pw)).await {
            Ok(Ok(client)) => {
                sh.update(|s| { s.obs.state = "connected".into(); s.obs.error = None; });
                session(&sh, &rec, &client, &reconnect).await;
                sh.update(|s| { s.obs.state = "offline".into(); });
            }
            Ok(Err(e)) => {
                let msg = e.to_string();
                let auth = msg.to_lowercase().contains("auth");
                sh.update(|s| {
                    s.obs.state = if auth { "error" } else { "offline" }.into();
                    s.obs.error = Some(if auth { "Wrong OBS WebSocket password (Settings → OBS)".into() } else { "OBS not running or WebSocket server off".into() });
                });
            }
            Err(_) => sh.update(|s| { s.obs.state = "offline".into(); s.obs.error = Some("OBS not running or WebSocket server off".into()); }),
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
            _ = reconnect.notified() => {}
        }
    }
}

async fn session(sh: &Shared, rec: &Sink, client: &obws::Client, reconnect: &tokio::sync::Notify) {
    let Ok(events) = client.events() else { return };
    tokio::pin!(events);
    let record_dir = || async { client.config().record_directory().await.ok().map(PathBuf::from) };

    // Already recording when we connected (app restarted mid-session)?
    if let Ok(st) = client.recording().status().await {
        if st.active && !rec.active() {
            start(sh, rec, record_dir().await, st.duration.whole_milliseconds() as f64);
            if st.paused { rec.pause(true); sh.update(|s| s.obs.paused = true); }
        }
    }
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            ev = events.next() => {
                let Some(ev) = ev else { return }; // OBS closed
                if let Event::RecordStateChanged { state, path, .. } = ev {
                    match state {
                        OutputState::Started => start(sh, rec, record_dir().await, 0.0),
                        OutputState::Paused => { rec.pause(true); sh.update(|s| s.obs.paused = true); }
                        OutputState::Resumed => { rec.pause(false); sh.update(|s| s.obs.paused = false); }
                        OutputState::Stopped => stop(sh, rec, path).await,
                        _ => {}
                    }
                }
            }
            _ = tick.tick() => {
                if rec.active() { let e = rec.elapsed(); sh.update(|s| s.obs.elapsed = (e * 1.0).floor()); }
                if client.general().version().await.is_err() { return; }
            }
            _ = reconnect.notified() => return,
        }
    }
}

/// The screen recording (OBS's, or Bolo's own: capture.rs) has started: write the meeting's sound into `dir`.
pub fn start(sh: &Shared, sink: &Sink, dir: Option<PathBuf>, already_ms: f64) {
    let rec = match sink {
        Sink::Discord(r) => r,
        Sink::Call(c) => {
            c.begin(dir.filter(|d| d.is_dir()).unwrap_or_else(|| crate::sysrec::folder(sh)), already_ms);
            sh.update(|s| {
                s.obs.recording = true; s.obs.paused = false; s.obs.elapsed = already_ms / 1000.0;
                s.last = Some("Recording - your mic and the computer's sound, next to the video".into());
            });
            return;
        }
    };
    let base = dir.filter(|d| d.is_dir()).unwrap_or_else(|| sh.file("sessions"));
    match rec.start(&base, already_ms) {
        Ok(_) => {
            let st = sh.status().discord;
            sh.update(|s| {
                s.obs.recording = true; s.obs.paused = false; s.obs.elapsed = already_ms / 1000.0;
                s.last = Some(if st.channel.is_some() { "Recording - capturing each Discord speaker".into() }
                              else if st.paused { "Recording without Discord (disconnected) - no per-person names".into() }
                              else { "Recording, but the bot is not in a voice channel - nobody is captured yet".into() });
            });
        }
        Err(e) => sh.update(|s| { s.obs.recording = true; s.last = Some(format!("Could not start per-speaker capture: {e}")); }),
    }
}

/// The screen recording is saved as `path`: put the sound next to it and queue the transcript.
pub async fn stop(sh: &Shared, sink: &Sink, path: Option<String>) {
    sh.update(|s| { s.obs.recording = false; s.obs.paused = false; s.obs.elapsed = 0.0; });
    let rec = match sink {
        Sink::Discord(r) => r,
        Sink::Call(c) => { c.end(path); return; }
    };
    let Some(done) = rec.stop(path.as_deref()) else { return };
    let Some(path) = path else {
        sh.update(|s| s.last = Some(format!("No video file was saved; tracks kept in {}", done.dir.display())));
        return;
    };
    let name = std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if done.speakers.is_empty() {
        sh.update(|s| s.last = Some(format!("Saved {name} - no Discord speech captured, not queued")));
        return;
    }
    let agent = settings::agent(sh);
    let auto = agent.get("auto_transcribe").and_then(|v| v.as_bool()).unwrap_or(true);
    let who = done.speakers.join(", ");
    if auto {
        let mut body = agent.get("settings").cloned().unwrap_or_else(|| json!({}));
        body["paths"] = json!([path]);
        let ok = reqwest::Client::new().post(Engine::url("/add")).json(&body).send().await.is_ok();
        sh.update(|s| s.last = Some(if ok { format!("Saved {name} - transcribing ({who})") }
                                    else { format!("Saved {name} ({who}) - engine not reachable, add it from Home later") }));
    } else {
        sh.update(|s| s.last = Some(format!("Saved {name} - {who}")));
    }
}
