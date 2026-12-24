//! Bolo's own screen recorder: runs `bolo-recorder` (recorder/bolo-recorder.c, OBS's engine without OBS) and
//! talks to it in JSON lines. Its events "started" and "stopped" drive the sound recorder (sysrec.rs), like OBS's
//! do in obs.rs.
//!
//! Settings are modules.capture in config.json; the page edits them, `open_config` passes them on.
use crate::sysrec::SysRec;
use crate::state::Shared;
use crate::modules;
use serde::Serialize;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Serialize, Default, PartialEq)]
pub struct CaptureStatus {
    pub state: String, // off | starting | idle | waiting (the system's picker is open) | ready | recording | paused | saving
    pub width: u64,
    pub height: u64,
    pub encoder: Option<String>,
    pub dropped: f64, // share of frames lost in this recording, 0..1
    pub mb: u64,
    pub free_gb: Option<u64>,
    /// Something the user should act on while recording goes on (window closed, disk nearly full...).
    pub warning: Option<String>,
    pub error: Option<String>,
}

#[derive(Default)]
struct Inner {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    hello: Option<Value>,
    /// What a recording drives; None while the program only serves the settings page.
    rec: Option<Arc<SysRec>>,
    /// "record" was pressed before the picture was there: start as soon as it is.
    record_when_ready: bool,
    /// "quit" was sent; the program is finishing.
    quitting: bool,
    /// Encoders that failed on the first picture: not used again until Bolo is restarted.
    skip: Vec<String>,
    /// Start again, with another encoder, as soon as the program has ended.
    again: bool,
}

#[derive(Default, Clone)]
pub struct Capture {
    inner: Arc<Mutex<Inner>>,
    /// Counts recorder processes, so a late event of a dead one is not taken for the current one's.
    run: Arc<AtomicU64>,
}

/// The recorder as loose files: BOLO_RECORDER, or recorder/dist of the checkout in development.
fn loose(sh: &Shared) -> Option<PathBuf> {
    let dev = cfg!(debug_assertions).then(|| sh.code.join("recorder/dist/bin/bolo-recorder"));
    std::env::var("BOLO_RECORDER").ok().map(PathBuf::from).into_iter().chain(dev).find(|p| p.is_file())
}

/// In the packages it is one archive (see recorder/build.sh), with its id next to it.
fn packed(sh: &Shared) -> Option<(PathBuf, String)> {
    let dir = sh.app.path().resource_dir().ok()?.join("recorder");
    let id = std::fs::read_to_string(dir.join("id")).ok()?.trim().to_string();
    let file = dir.join("recorder.tar.gz");
    (file.is_file() && !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric())).then_some((file, id))
}

pub fn available(sh: &Shared) -> bool { loose(sh).is_some() || packed(sh).is_some() }

/// The program to run, unpacked into the data folder the first time and after an update.
fn program(sh: &Shared) -> Result<PathBuf, String> {
    if let Some(p) = loose(sh) { return Ok(p); }
    let (archive, id) = packed(sh).ok_or("Bolo's own recorder is not part of this package yet")?;
    let home = sh.file("recorder");
    let (dir, tmp) = (home.join(&id), home.join("unpacking"));
    let exe = dir.join("bin/bolo-recorder");
    if exe.is_file() { return Ok(exe); }
    let _ = std::fs::remove_dir_all(&home); // only ever holds unpacked recorders
    std::fs::create_dir_all(&tmp).map_err(|e| format!("Could not unpack the recorder: {e}"))?;
    let out = crate::platform::command("tar").arg("-xzf").arg(&archive).arg("-C").arg(&tmp).output().map_err(|e| format!("Could not run tar to unpack the recorder: {e}"))?;
    if !out.status.success() { return Err(format!("Could not unpack the recorder: {}", String::from_utf8_lossy(&out.stderr).trim())); }
    std::fs::rename(&tmp, &dir).map_err(|e| format!("Could not unpack the recorder: {e}"))?;
    Ok(exe)
}

/// Who records the screen: "bolo" itself, "obs" when chosen in Settings, or "none" for sound only. A package without
/// the recorder (Windows, for now) can record sound, or the screen through OBS.
pub fn video(sh: &Shared) -> &'static str {
    let c = modules::get(sh)["capture"].clone();
    if c["source"] == "none" { "none" } else if c["via"] == "obs" { "obs" } else if available(sh) { "bolo" } else { "none" }
}

/// On Wayland the desktop asks what to share, unless it gave a token for the last choice. Elsewhere nobody asks.
fn would_ask(sh: &Shared) -> bool {
    let c = modules::get(sh)["capture"].clone();
    cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some()
        && c[if c["source"] == "window" { "token_window" } else { "token_screen" }].as_str().unwrap_or("").is_empty()
}

fn open_config(sh: &Shared) -> Value {
    let m = modules::get(sh);
    let mut c = m["capture"].clone();
    c["cmd"] = json!("open");
    let window = c["source"] == "window";
    c["token"] = c[if window { "token_window" } else { "token_screen" }].clone();
    c["x11"] = c[if window { "x11_window" } else { "x11_screen" }].clone();
    // the same microphone as the meeting recorder uses
    c["mic"] = json!(crate::sysrec::mic_id(sh));
    c["speaker"] = json!("default");
    c
}

fn text(v: &Value, k: &str) -> String { v[k].as_str().unwrap_or("").to_string() }

/// The recordings folder, shared with audio-only recordings.
fn target(sh: &Shared) -> Result<PathBuf, String> {
    let dir = crate::sysrec::folder(sh);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let cap = modules::get(sh)["capture"].clone();
    let ext = match cap["format"].as_str() { Some("mkv") => "mkv", Some("mov") => "mov", _ => "mp4" };
    let pattern = cap["name"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Meeting {date} {time}").to_string();
    let now = chrono::Local::now();
    let name: String = pattern.replace("{date}", &now.format("%Y-%m-%d").to_string()).replace("{time}", &now.format("%H-%M-%S").to_string())
        .chars().map(|c| if r#"/\:*?"<>|"#.contains(c) || c.is_control() { '-' } else { c }).collect();
    let name = name.trim_matches(['.', ' ']);
    let name = if name.is_empty() { "Meeting" } else { name };
    // never over an existing file, whatever its type: "<name>.tracks" belongs to one recording only
    let free = |n: &str| !["mp4", "mov", "mkv", "tracks", "wav"].iter().any(|e| dir.join(format!("{n}.{e}")).exists());
    let name = std::iter::once(name.to_string()).chain((2..).map(|i| format!("{name} ({i})"))).find(|n| free(n)).unwrap();
    Ok(dir.join(format!("{name}.{ext}")))
}

/// Remembers the recording in progress, to finish it after a crash (see `recover`).
fn marker(sh: &Shared) -> PathBuf { sh.file("recording.json") }

impl Capture {
    pub fn running(&self) -> bool { self.inner.lock().unwrap().child.is_some() }
    /// "Record" was pressed and the picture is still on its way.
    pub fn pending(&self) -> bool { self.inner.lock().unwrap().record_when_ready }
    pub fn hello(&self) -> Option<Value> { self.inner.lock().unwrap().hello.clone() }

    pub fn send(&self, v: Value) -> Result<(), String> {
        let mut i = self.inner.lock().unwrap();
        let w = i.stdin.as_mut().ok_or("The recorder is not running")?;
        writeln!(w, "{v}").and_then(|_| w.flush()).map_err(|_| "The recorder stopped responding".into())
    }

    /// Start the recorder program if it isn't running. `rec`: what a recording drives; None just for settings.
    pub fn start(&self, sh: &Shared, rec: Option<Arc<SysRec>>) -> Result<(), String> {
        for _ in 0..100 { // one that is just ending can't be used any more
            if !self.inner.lock().unwrap().quitting { break; }
            std::thread::sleep(Duration::from_millis(50));
        }
        let mut i = self.inner.lock().unwrap();
        if rec.is_some() { i.rec = rec; }
        if i.child.is_some() { return Ok(()); }
        let exe = program(sh)?;
        let _ = std::fs::create_dir_all(sh.file("logs"));
        let log = std::fs::File::create(sh.file("logs").join("recorder.log")).map_err(|e| e.to_string())?;
        let mut cmd = crate::platform::command(&exe);
        #[cfg(target_os = "linux")]
        if !has_library(c"libva.so.2") {
            if let Some(dir) = exe.ancestors().nth(2) { cmd.env("LD_LIBRARY_PATH", dir.join("lib/fallback")); }
        }
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(log).spawn()
            .map_err(|e| format!("Could not start the recorder: {e}"))?;
        i.stdin = child.stdin.take();
        let out = child.stdout.take().unwrap();
        i.child = Some(child);
        i.hello = None;
        i.record_when_ready = false;
        let run = self.run.fetch_add(1, Ordering::SeqCst) + 1;
        drop(i);
        sh.update(|s| { s.capture = CaptureStatus { state: "starting".into(), ..Default::default() }; });
        let (me, sh) = (self.clone(), sh.clone());
        std::thread::Builder::new().name("capture".into()).spawn(move || {
            for line in BufReader::new(out).lines() {
                let Ok(line) = line else { break };
                if me.run.load(Ordering::SeqCst) != run { return; }
                if let Ok(ev) = serde_json::from_str::<Value>(&line) { me.event(&sh, ev); }
            }
            if me.run.load(Ordering::SeqCst) == run { me.gone(&sh); }
        }).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// The program ended. Asked to: fine. While recording: keep what is there and say so.
    fn gone(&self, sh: &Shared) {
        let (child, rec, again) = { let mut i = self.inner.lock().unwrap(); i.stdin = None; i.hello = None; i.quitting = false; (i.child.take(), i.rec.take(), std::mem::take(&mut i.again)) };
        if let Some(mut c) = child { let _ = c.wait(); }
        if again {
            let r = self.start(sh, rec).and_then(|_| { self.inner.lock().unwrap().record_when_ready = true; self.open(sh, false) });
            if let Err(e) = r { sh.update(|s| { s.capture.state = "off".into(); s.capture.error = Some(e); }); }
            return;
        }
        let (was, error) = { let c = sh.status().capture; (c.state, c.error) };
        sh.update(|s| s.capture = CaptureStatus { state: "off".into(), error, ..Default::default() });
        if matches!(was.as_str(), "recording" | "paused" | "saving") {
            let file = std::fs::read_to_string(marker(sh)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).map(|v| text(&v, "path"));
            let _ = std::fs::remove_file(marker(sh));
            let msg = "The screen recorder crashed. The video up to that moment and the sound are kept";
            if let Some(rec) = rec { rec.end(file.filter(|f| Path::new(f).is_file())); }
            sh.update(|s| { s.capture.error = Some(format!("{msg} (details: logs/recorder.log)")); s.last = Some(msg.into()); });
        }
    }

    fn event(&self, sh: &Shared, ev: Value) {
        match ev["ev"].as_str().unwrap_or("") {
            "hello" => {
                self.inner.lock().unwrap().hello = Some(ev.clone());
                sh.update(|s| if s.capture.state == "starting" { s.capture.state = "idle".into(); });
                let _ = sh.app.emit("capture_hello", &ev);
            }
            "source" => self.source(sh, &ev),
            "preview" => { let _ = sh.app.emit("capture_preview", &ev["jpeg"]); }
            "recommended" => {
                sh.update(|s| s.capture.state = "idle".into());
                let _ = sh.app.emit("capture_recommended", &ev);
            }
            "started" => {
                let path = PathBuf::from(text(&ev, "path"));
                let _ = std::fs::write(marker(sh), json!({ "path": path }).to_string());
                if let Some(rec) = &self.inner.lock().unwrap().rec { rec.begin(path.parent().map(Path::to_path_buf), 0.0); }
                let fell_back = ev["fallback"].as_str().map(|f| format!("Recording with {} instead of your chosen encoder ({f})", text(&ev, "encoder_label")));
                sh.update(|s| {
                    s.capture.state = "recording".into();
                    s.capture.encoder = Some(text(&ev, "encoder_label"));
                    s.capture.dropped = 0.0; s.capture.mb = 0; s.capture.error = None;
                    s.capture.warning = fell_back;
                });
            }
            e @ ("paused" | "resumed") => {
                let on = e == "paused";
                if let Some(rec) = &self.inner.lock().unwrap().rec { rec.pause(on); }
                sh.update(|s| { s.capture.state = if on { "paused" } else { "recording" }.into(); });
            }
            "stats" => {
                let (free, frames) = (ev["disk_free"].as_u64().unwrap_or(u64::MAX), ev["frames"].as_f64().unwrap_or(0.0));
                let bad = (ev["lagged"].as_f64().unwrap_or(0.0) + ev["skipped"].as_f64().unwrap_or(0.0)) / frames.max(1.0);
                sh.update(|s| {
                    let c = &mut s.capture;
                    c.mb = ev["bytes"].as_u64().unwrap_or(0) / 1_000_000;
                    c.free_gb = Some(free / 1_000_000_000);
                    c.dropped = (bad * 1000.0).round() / 1000.0;
                    if free < 3_000_000_000 { c.warning = Some("Less than 3 GB is free: the recording will stop and be saved before the disk is full".into()); }
                    else if frames > 300.0 && bad > 0.05 { c.warning = Some("This computer can't keep up: frames are being lost. Use the recommended settings in Settings → Recording".into()); }
                });
            }
            "stopped" => {
                let _ = std::fs::remove_file(marker(sh));
                let path = text(&ev, "path");
                let failed = text(&ev, "failed_encoder");
                if !failed.is_empty() {
                    let mut i = self.inner.lock().unwrap();
                    let new = !i.skip.contains(&failed);
                    if new { i.skip.push(failed.clone()); }
                    if ev["empty"] == true && new {
                        tracing::warn!("the encoder {failed} failed on the first picture: trying another one");
                        // the program is replaced, not reused: the failure can leave it stuck
                        i.again = true;
                        if let Some(c) = i.child.as_mut() { let _ = c.kill(); }
                        if let Some(rec) = &i.rec { rec.discard(); }
                        drop(i);
                        let _ = std::fs::remove_file(&path); // holds no picture
                        sh.update(|s| s.capture.state = "starting".into());
                        return;
                    }
                }
                let error = ev["error"].as_str().map(|e| match ev["detail"].as_str() { Some(d) => format!("{e} ({d})"), None => e.to_string() })
                    .or_else(|| (ev["reason"] == "disk").then(|| "The disk was almost full, so the recording was stopped and saved".to_string()));
                if let Some(rec) = &self.inner.lock().unwrap().rec { rec.end(Some(path).filter(|p| Path::new(p).is_file())); }
                sh.update(|s| { s.capture.state = "ready".into(); s.capture.warning = None; s.capture.error = error; });
            }
            "error" => {
                let m = text(&ev, "message");
                self.inner.lock().unwrap().record_when_ready = false;
                sh.update(|s| { s.capture.error = Some(m.clone()); if s.capture.state != "recording" { s.last = Some(m); } });
            }
            _ => {}
        }
    }

    fn source(&self, sh: &Shared, ev: &Value) {
        match ev["state"].as_str().unwrap_or("") {
            "waiting" => sh.update(|s| { s.capture.state = "waiting".into(); s.capture.error = None; s.capture.warning = None; }),
            "ready" => {
                // the desktop gives a new one-time token each time: with it the picker need not be shown again
                let token = text(ev, "token");
                if !token.is_empty() {
                    let key = if modules::get(sh)["capture"]["source"] == "window" { "token_window" } else { "token_screen" };
                    let _ = modules::set(sh, "capture", &json!({ key: token }));
                }
                sh.update(|s| {
                    s.capture.state = "ready".into(); s.capture.error = None;
                    s.capture.width = ev["width"].as_u64().unwrap_or(0); s.capture.height = ev["height"].as_u64().unwrap_or(0);
                });
                let go = std::mem::take(&mut self.inner.lock().unwrap().record_when_ready);
                if go { if let Err(e) = self.record(sh) { sh.update(|s| s.capture.error = Some(e)); } }
            }
            "cancelled" => {
                self.inner.lock().unwrap().record_when_ready = false;
                sh.update(|s| { s.capture.state = "idle".into(); if s.capture.error.is_none() { s.capture.error = Some("Nothing was chosen to record".into()); } });
                crate::after_recording(sh); // started from the tray: let go of the microphone again
            }
            "lost" => sh.update(|s| {
                if matches!(s.capture.state.as_str(), "recording" | "paused") {
                    s.capture.warning = Some("The window or screen you were recording is gone. The sound is still being recorded".into());
                } else { s.capture.state = "idle".into(); s.capture.error = Some("The window or screen is gone - choose again".into()); }
            }),
            _ => {}
        }
    }

    /// The Record page is open: start the program and show the picture. `ask`: the desktop may ask what to share;
    /// otherwise nothing happens until the user chooses.
    pub fn session(&self, sh: &Shared, rec: Arc<SysRec>, ask: bool) -> Result<(), String> {
        self.start(sh, Some(rec))?;
        if matches!(sh.status().capture.state.as_str(), "waiting" | "ready" | "recording" | "paused" | "saving") { return Ok(()); }
        if ask || !would_ask(sh) { self.open(sh, false) } else { Ok(()) }
    }

    /// The default microphone or speakers changed: the sound inside the video follows, like the tracks do.
    pub fn audio_changed(&self) { let _ = self.send(json!({ "cmd": "audio" })); }

    /// Show the picker (or reuse the last choice). `again`: forget the last choice, so the picker is shown.
    pub fn open(&self, sh: &Shared, again: bool) -> Result<(), String> {
        if again {
            let key = if modules::get(sh)["capture"]["source"] == "window" { "token_window" } else { "token_screen" };
            modules::set(sh, "capture", &json!({ key: "" })).map_err(|e| e.to_string())?;
        }
        let mut c = open_config(sh);
        c["skip"] = json!(self.inner.lock().unwrap().skip.join(","));
        self.send(c)
    }

    pub fn record(&self, sh: &Shared) -> Result<(), String> {
        let state = sh.status().capture.state;
        if matches!(state.as_str(), "recording" | "paused" | "saving") { return Ok(()); }
        if state != "ready" {
            self.inner.lock().unwrap().record_when_ready = true;
            return if state == "waiting" { Ok(()) } else { self.open(sh, false) };
        }
        self.send(json!({ "cmd": "record", "path": target(sh)? }))
    }

    /// End the program. A recording in progress is finished first; `wait` blocks until that is done.
    pub fn close(&self, sh: &Shared, wait: bool) {
        if !self.running() { return; }
        let _ = self.send(json!({ "cmd": "quit" }));
        self.inner.lock().unwrap().quitting = true;
        if !wait { return; }
        for _ in 0..350 {
            if !self.running() { return; }
            std::thread::sleep(Duration::from_millis(100));
        }
        if let Some(c) = self.inner.lock().unwrap().child.as_mut() { let _ = c.kill(); }
        sh.update(|s| s.capture.state = "off".into());
    }
}

/// Whether the system has this library. (Loading it here is harmless: it is a small one without start-up work.)
#[cfg(target_os = "linux")]
fn has_library(name: &std::ffi::CStr) -> bool {
    // SAFETY: a valid C string; the handle is only used to close it again
    unsafe { let h = libc::dlopen(name.as_ptr(), libc::RTLD_LAZY); if h.is_null() { false } else { libc::dlclose(h); true } }
}

/// A recording that was cut off because Bolo crashed, was killed or the power went. The video plays as it is (the
/// MP4 is written in complete pieces, and the recorder finishes it when Bolo is gone); the sound tracks are put
/// back next to it, and the Record page offers the result.
pub fn recover(sh: &Shared) {
    let video = std::fs::read_to_string(marker(sh)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .map(|v| PathBuf::from(text(&v, "path"))).filter(|p| p.is_file());
    let _ = std::fs::remove_file(marker(sh));
    if let Some(file) = crate::sysrec::recover(sh, video.as_deref()).or(video) {
        sh.update(|s| s.recovered = Some(file.display().to_string()));
    }
}

/// The offer was taken or dismissed.
#[tauri::command]
pub fn recovered_seen(app: tauri::State<crate::App>) { app.sh.update(|s| s.recovered = None); }

/// Rough size per hour of screen recording, for "how long can I record". Real sizes depend on what moves.
fn gb_per_hour(height: u64, fps: u64, quality: &str) -> f64 {
    let base = match height { 0..=800 => 0.5, 801..=1100 => 0.9, 1101..=1500 => 1.5, _ => 3.0 };
    base * if fps > 30 { 1.6 } else { 1.0 } * match quality { "small" => 0.55, "best" => 2.6, _ => 1.0 }
}

// ---------------------------------------------------------------- commands

#[tauri::command]
pub fn capture_info(app: tauri::State<crate::App>) -> Value {
    json!({ "available": available(&app.sh), "video": video(&app.sh), "asks": would_ask(&app.sh), "hello": app.capture.hello(), "folder": crate::sysrec::folder(&app.sh) })
}

/// Start the recorder for its settings page (devices, encoders, recommended settings).
#[tauri::command]
pub fn capture_prepare(app: tauri::State<crate::App>) -> Result<(), String> { app.capture.start(&app.sh, None) }

/// The settings page is left: end the program unless the Record page or a recording uses it.
#[tauri::command]
pub fn capture_release(app: tauri::State<crate::App>) {
    if app.capture.inner.lock().unwrap().rec.is_none() { app.capture.close(&app.sh, false); }
}

#[tauri::command]
pub fn capture_open(app: tauri::State<crate::App>, again: bool) -> Result<(), String> { app.capture.open(&app.sh, again) }

/// Pictures of what is (or would be) recorded, as the event "capture_preview".
#[tauri::command]
pub fn capture_preview(app: tauri::State<crate::App>, on: bool, width: u32, fps: u32) {
    let _ = app.capture.send(json!({ "cmd": "preview", "on": on, "width": width.clamp(320, 1280), "fps": fps.clamp(1, 15) }));
}

/// Move, resize, add or remove the webcam, also while recording.
#[tauri::command]
pub fn capture_camera(app: tauri::State<crate::App>, camera: Value) -> Result<(), String> {
    modules::set(&app.sh, "capture", &json!({ "camera": camera })).map_err(|e| e.to_string())?;
    let mut c = camera; c["cmd"] = json!("camera");
    app.capture.send(c).or(Ok(())) // not running: used next time
}

/// Measure this computer and suggest settings; the answer comes as the event "capture_recommended".
#[tauri::command]
pub fn capture_recommend(handle: AppHandle, app: tauri::State<crate::App>, motion: bool) -> Result<(), String> {
    if matches!(app.sh.status().capture.state.as_str(), "recording" | "paused" | "saving") { return Err("Stop the recording first".into()); }
    app.capture.start(&app.sh, None)?;
    let m = handle.get_webview_window("main").and_then(|w| w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten()));
    let (w, h) = m.map(|m| (m.size().width, m.size().height)).unwrap_or((1920, 1080));
    app.sh.update(|s| { s.capture.state = "starting".into(); s.capture.error = None; });
    app.capture.send(json!({ "cmd": "recommend", "motion": motion, "width": w, "height": h }))
}

/// Hours that fit on the recordings disk with these settings.
#[tauri::command]
pub fn capture_space(app: tauri::State<crate::App>, height: u64, fps: u64, quality: String) -> Value {
    let dir = crate::sysrec::folder(&app.sh);
    let at = dir.ancestors().find(|p| p.is_dir()).map(Path::to_path_buf).unwrap_or(dir);
    let free = fs4::available_space(&at).unwrap_or(0) as f64 / 1e9;
    let rate = gb_per_hour(height, fps, &quality);
    json!({ "free_gb": free.floor(), "gb_per_hour": rate, "hours": (free - 1.0).max(0.0) / rate })
}
