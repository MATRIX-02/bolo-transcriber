//! Shared app state: the status shown in the UI and tray, and where the Transcriber files live.
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Serialize, Default, PartialEq)]
pub struct EngineStatus {
    pub state: String, // starting | running | error
    pub port: u16,
    pub error: Option<String>,
    pub missing: Vec<String>, // Python packages it lacks, looked up when it does not start: these can be installed
}

#[derive(Clone, Serialize, Default, PartialEq)]
pub struct ObsStatus {
    pub state: String, // off | connecting | connected | offline | error. Only used when OBS records the screen
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Default, PartialEq)]
pub struct Person {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Serialize, Default, PartialEq)]
pub struct DiscordStatus {
    pub state: String, // off | offline | online
    pub bot: Option<String>,
    pub guild: Option<String>,
    pub channel: Option<String>,
    pub joining: Option<String>,
    pub people: Vec<Person>,
    pub speaking: Vec<String>,
    pub tracks: usize,
    pub error: Option<String>,
    pub detail: Option<String>,
}

/// The recording: your microphone, the computer's sound and, with `video`, the screen.
#[derive(Clone, Serialize, Default, PartialEq)]
pub struct RecorderStatus {
    /// off | ready (levels only: nothing is kept) | live (live transcript, nothing is saved) | recording | paused | saving
    pub state: String,
    /// Who records the screen: bolo | obs | none (sound only).
    pub video: String,
    pub elapsed: f64,
    pub mic: String,
    pub speaker: String,
    pub you: f32,    // input levels 0..1
    pub others: f32,
    pub you_talking: bool,
    pub others_talking: bool,
    pub file: Option<String>,
    /// The last recording that was saved, until the next one starts.
    pub saved: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Default, PartialEq)]
pub struct Status {
    pub engine: EngineStatus,
    pub obs: ObsStatus,
    pub discord: DiscordStatus,
    pub recorder: RecorderStatus,
    /// Bolo's own screen recorder.
    pub capture: crate::capture::CaptureStatus,
    pub last: Option<String>,
    /// A recording that a crash cut off, put back together at start: offered on the Record page.
    pub recovered: Option<String>,
    /// The Discord bot is wanted: it only connects when asked to, or for a recording with names from Discord.
    pub discord_on: bool,
    /// Names from Discord are chosen on the Record page (shows its entry in the tray).
    pub discord_names: bool,
}

#[derive(Clone)]
pub struct Shared {
    pub app: AppHandle,
    /// Data: config.json, keys, logs, library index (`file()` resolves here).
    pub root: PathBuf,
    /// Engine code: app.py + engine/.
    pub code: PathBuf,
    status: Arc<Mutex<Status>>,
}

impl Shared {
    pub fn new(app: AppHandle, (code, root): (PathBuf, PathBuf)) -> Self {
        let mut s = Status::default();
        s.engine.state = "starting".into();
        s.engine.port = 8765;
        s.obs.state = "off".into();
        s.discord.state = "off".into();
        s.recorder.state = "off".into();
        s.capture.state = "off".into();
        let _ = std::fs::create_dir_all(&root);
        // keys and transcripts live here: on shared Linux/macOS computers keep other users out
        #[cfg(unix)]
        if root != code {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700));
        }
        Self { app, root, code, status: Arc::new(Mutex::new(s)) }
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// Change the status and push it to the window + tray when it actually changed.
    pub fn update(&self, f: impl FnOnce(&mut Status)) {
        let snap = {
            let mut s = self.status.lock().unwrap();
            let before = s.clone();
            f(&mut s);
            if *s == before { return; }
            s.clone()
        };
        let _ = self.app.emit("status", &snap);
        crate::tray::refresh(&self.app, &snap);
    }

    pub fn file(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

/// (engine code dir, data dir).
/// - Overrides: TRANSCRIBER_HOME (code) and TRANSCRIBER_DATA (data).
/// - Installed: code is bundled in the app's resources (`engine\` next to the exe on Windows), data goes to the
///   user's data folder (see `platform::data_dir`).
/// - Development build: the source checkout is both.
pub fn find_dirs(app: &AppHandle) -> (PathBuf, PathBuf) {
    let checkout = PathBuf::from(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).map(|p| p.to_path_buf());
    let mut code = None;
    if let Ok(p) = std::env::var("TRANSCRIBER_HOME") { code = Some(PathBuf::from(p)); }
    if code.is_none() && !cfg!(debug_assertions) {
        let res = if cfg!(windows) { std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.to_path_buf())) }
                  else { app.path().resource_dir().ok() };
        if let Some(dir) = res.map(|d| d.join("engine")) {
            if dir.join("app.py").exists() { code = Some(dir); }
        }
    }
    let installed = code.is_some() && std::env::var("TRANSCRIBER_HOME").is_err();
    let code = code.or_else(|| checkout.clone()).unwrap_or_else(|| PathBuf::from("."));
    let data = match std::env::var("TRANSCRIBER_DATA") {
        Ok(p) => PathBuf::from(p),
        Err(_) if installed => crate::platform::data_dir().unwrap_or_else(|| code.clone()),
        Err(_) => code.clone(),
    };
    (code, data)
}