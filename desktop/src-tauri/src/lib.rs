mod capture;
mod discord;
mod engine;
mod modules;
mod obs;
mod platform;
mod recorder;
mod settings;
mod state;
mod sysrec;
mod tray;
mod updates;

use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

pub struct App {
    pub sh: state::Shared,
    pub engine: engine::Engine,
    sysrec: Arc<sysrec::SysRec>, // microphone + computer sound: every recording goes through it
    capture: capture::Capture,   // the screen, by Bolo itself
    /// The screen by OBS, when that is chosen: its task and the way to press its buttons.
    obs: Mutex<Option<(tauri::async_runtime::JoinHandle<()>, tokio::sync::mpsc::UnboundedSender<obs::Cmd>)>>,
    obs_reconnect: Arc<tokio::sync::Notify>,
    discord: Arc<discord::Discord>,
    /// The bot was connected by a recording, so it leaves with it.
    discord_for_recording: AtomicBool,
    page_open: AtomicBool,
    /// One opening or closing of the devices at a time.
    gate: Mutex<()>,
}

#[tauri::command]
fn get_status(app: tauri::State<App>) -> state::Status {
    app.sh.status()
}

#[tauri::command]
fn get_settings(handle: tauri::AppHandle, app: tauri::State<App>) -> Value {
    let auto = handle.autolaunch().is_enabled().unwrap_or(false);
    settings::get(&app.sh, auto)
}

#[tauri::command]
async fn save_settings(handle: tauri::AppHandle, app: tauri::State<'_, App>, settings: Value) -> Result<(), String> {
    let before = settings::get(&app.sh, false);
    settings::save(&app.sh, &settings).map_err(|e| e.to_string())?;
    let al = handle.autolaunch();
    if settings["autostart"].as_bool().unwrap_or(false) { let _ = al.enable(); } else { let _ = al.disable(); }
    // reconnect what changed
    let discord_keys = |v: &Value| (v["bot_token"].clone(), v["owner_ids"].clone());
    if app.sh.status().discord_on && discord_keys(&before) != discord_keys(&settings) { discord_connect(&app); }
    let obs_keys = |v: &Value| (v["obs_password"].clone(), v["agent"]["obs_host"].clone(), v["agent"]["obs_port"].clone());
    if obs_keys(&before) != obs_keys(&settings) { app.obs_reconnect.notify_waiters(); }
    if before["python"] != settings["python"] { app.engine.kill(); }
    Ok(())
}

#[tauri::command]
fn save_defaults(app: tauri::State<App>, defaults: Value) -> Result<(), String> {
    settings::save_defaults(&app.sh, defaults).map_err(|e| e.to_string())
}

/// Names from Discord: log the bot in; it follows its owner into voice channels. Only on request, or for a recording.
fn discord_connect(app: &App) {
    app.sh.update(|s| { s.discord_on = true; s.discord = Default::default(); s.discord.state = "offline".into(); s.discord.detail = Some("Logging in…".into()); });
    let (d, sh, rec) = (app.discord.clone(), app.sh.clone(), app.sysrec.clone());
    tauri::async_runtime::spawn(async move { d.restart(sh, rec.people.clone(), rec.transcribing.clone()).await });
}

async fn discord_disconnect(handle: tauri::AppHandle) {
    let app = handle.state::<App>();
    app.discord_for_recording.store(false, Ordering::SeqCst);
    app.sh.update(|s| s.discord_on = false);
    app.discord.stop().await;
    app.sh.update(|s| if !s.discord_on { s.discord = Default::default(); s.discord.state = "off".into(); });
}

#[tauri::command]
async fn discord_set(handle: tauri::AppHandle, on: bool) -> Result<(), String> {
    if on { discord_connect(&handle.state::<App>()) } else { discord_disconnect(handle).await }
    Ok(())
}

pub fn toggle_discord(handle: &tauri::AppHandle) {
    let app = handle.state::<App>();
    if app.sh.status().discord_on { tauri::async_runtime::spawn(discord_disconnect(handle.clone())); } else { discord_connect(&app); }
}

/// A recording, a live transcript, or one about to start: nothing may be closed under it.
fn busy(app: &App) -> bool {
    matches!(app.sh.status().recorder.state.as_str(), "live" | "recording" | "paused" | "saving")
        || matches!(app.sh.status().capture.state.as_str(), "recording" | "paused" | "saving") || app.capture.pending() || app.sysrec.writing()
}

/// Open the microphone, the computer's sound and the picture. Nothing is kept until a recording starts.
/// `ask`: the desktop may ask which screen to share.
fn open_inputs(app: &App, ask: bool) -> Result<(), String> {
    let _one = app.gate.lock().unwrap();
    let video = capture::video(&app.sh);
    if app.sysrec.running() && app.sh.status().recorder.video != video && !busy(app) { close_inputs(app); }
    app.sysrec.open(&app.sh, video)?;
    match video {
        "bolo" => if let Err(e) = app.capture.session(&app.sh, app.sysrec.clone(), ask) { app.sh.update(|s| s.capture.error = Some(e)); },
        "obs" => {
            let mut slot = app.obs.lock().unwrap();
            if slot.is_none() {
                app.sh.update(|s| { s.obs = Default::default(); s.obs.state = "connecting".into(); });
                let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
                *slot = Some((tauri::async_runtime::spawn(obs::run(app.sh.clone(), app.sysrec.clone(), app.obs_reconnect.clone(), rx)), tx));
            }
        }
        _ => {}
    }
    Ok(())
}

/// Close everything; a recording in progress is saved. Blocks until that is done: never on the main thread, which
/// the status updates need.
fn close_inputs(app: &App) {
    app.capture.close(&app.sh, true);
    if let Some((task, _)) = app.obs.lock().unwrap().take() { task.abort(); app.sh.update(|s| { s.obs = Default::default(); s.obs.state = "off".into(); }); }
    app.sysrec.close(true);
}

/// Run something that opens or closes devices off the main thread.
async fn off_main<T: Send + 'static>(handle: tauri::AppHandle, f: impl FnOnce(&App) -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(move || f(&handle.state::<App>())).await.map_err(|e| e.to_string())
}

/// The Record page is shown.
#[tauri::command]
async fn record_open(handle: tauri::AppHandle, ask: bool) -> Result<(), String> {
    off_main(handle, move |app| { app.page_open.store(true, Ordering::SeqCst); open_inputs(app, ask) }).await?
}

/// The Record page is left or the window hidden: let go of the devices, unless they are in use.
#[tauri::command]
async fn record_release(handle: tauri::AppHandle) -> Result<(), String> {
    off_main(handle, |app| { app.page_open.store(false, Ordering::SeqCst); release(app) }).await
}

fn release(app: &App) {
    let _one = app.gate.lock().unwrap();
    if !busy(app) && !app.page_open.load(Ordering::SeqCst) { close_inputs(app); }
}

/// Called when a recording was saved.
pub fn after_recording(sh: &state::Shared) {
    let h = sh.app.clone();
    std::thread::spawn(move || {
        let app = h.state::<App>();
        if app.discord_for_recording.load(Ordering::SeqCst) { tauri::async_runtime::spawn(discord_disconnect(h.clone())); }
        std::thread::sleep(std::time::Duration::from_millis(500)); // let the video recorder report it is done too
        release(&app);
    });
}

fn start_recording(app: &App) -> Result<(), String> {
    if modules::get(&app.sh)["recorder"]["names"] == "discord" && !app.sh.status().discord_on {
        app.discord_for_recording.store(true, Ordering::SeqCst);
        discord_connect(app);
    }
    open_inputs(app, true)?;
    match capture::video(&app.sh) {
        "bolo" => app.capture.record(&app.sh),
        "obs" => obs_send(app, obs::Cmd::Start),
        _ => { app.sysrec.begin(None, 0.0); Ok(()) }
    }
}

fn obs_send(app: &App, c: obs::Cmd) -> Result<(), String> {
    if app.sh.status().obs.state != "connected" { return Err("OBS is not connected. Start OBS and turn on its WebSocket server".into()); }
    app.obs.lock().unwrap().as_ref().and_then(|(_, tx)| tx.send(c).ok()).ok_or_else(|| "OBS is not connected".into())
}

#[tauri::command]
async fn record_start(handle: tauri::AppHandle) -> Result<(), String> {
    off_main(handle, |app| { app.page_open.store(true, Ordering::SeqCst); start_recording(app) }).await?
}

/// pause | resume | stop
fn control(app: &App, action: &str) -> Result<(), String> {
    match (app.sh.status().recorder.video.as_str(), action) {
        ("bolo", "pause" | "resume" | "stop") => app.capture.send(serde_json::json!({ "cmd": action })),
        ("obs", "pause") => obs_send(app, obs::Cmd::Pause),
        ("obs", "resume") => obs_send(app, obs::Cmd::Resume),
        ("obs", "stop") => obs_send(app, obs::Cmd::Stop),
        (_, "pause") => { app.sysrec.pause(true); Ok(()) }
        (_, "resume") => { app.sysrec.pause(false); Ok(()) }
        (_, "stop") => { app.sysrec.end(None); Ok(()) }
        _ => Err("unknown action".into()),
    }
}

#[tauri::command]
fn record_control(app: tauri::State<App>, action: String) -> Result<(), String> { control(&app, &action) }

/// Live transcript without saving anything.
#[tauri::command]
async fn record_listen(handle: tauri::AppHandle, on: bool) -> Result<(), String> {
    off_main(handle, move |app| { if on { open_inputs(app, false)?; } app.sysrec.listen(on); Ok(()) }).await?
}

/// The tray's Start/Stop and Pause/Resume.
pub fn tray_record(handle: &tauri::AppHandle, pause: bool) {
    let h = handle.clone();
    std::thread::spawn(move || {
        let app = h.state::<App>();
        let state = app.sh.status().recorder.state;
        let r = match (pause, state.as_str()) {
            (true, "paused") => control(&app, "resume"),
            (true, _) => control(&app, "pause"),
            (false, "recording" | "paused") => control(&app, "stop"),
            (false, _) => start_recording(&app),
        };
        if let Err(e) = r { app.sh.update(|s| s.recorder.error = Some(e)); tray::show(&h, Some("record")); }
    });
}

#[tauri::command]
fn recorder_devices() -> Value {
    let mut v = sysrec::devices();
    v["default_folder"] = Value::String(sysrec::default_folder().display().to_string());
    v
}

/// Open a folder (or the folder of a file) in the file manager.
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    let dir = if p.is_dir() { p } else { p.parent().map(|d| d.to_path_buf()).ok_or("no folder")? };
    platform::open(dir)
}

#[tauri::command]
fn get_modules(app: tauri::State<App>) -> Value { modules::get(&app.sh) }

#[tauri::command]
async fn set_module(handle: tauri::AppHandle, module: String, patch: Value) -> Result<Value, String> {
    let app = handle.state::<App>();
    let m = modules::set(&app.sh, &module, &patch).map_err(|e| e.to_string())?;
    let discord = m["recorder"]["names"] == "discord";
    app.sh.update(|s| s.discord_names = discord);
    if !discord && app.sh.status().discord_on { discord_disconnect(handle.clone()).await; }
    if module == "recorder" && patch.get("mic").is_some() { app.sysrec.reload(); app.capture.audio_changed(); }
    let _ = tauri::Emitter::emit(&handle, "modules", &m);
    Ok(m)
}

#[tauri::command]
fn restart_engine(app: tauri::State<App>) {
    app.engine.kill(); // supervisor restarts it
}

/// About → "Install engine requirements": pip install -r requirements.txt into the engine's Python (hidden),
/// output appended to logs\engine.log, then the engine restarts. On Linux and macOS, unless Settings names a
/// Python, that is the engine's own environment, created here first.
#[tauri::command]
async fn install_engine_deps(app: tauri::State<'_, App>) -> Result<String, String> {
    let (mut py, req, log) = (settings::python(&app.sh), app.sh.code.join("requirements.txt"), app.sh.file("logs").join("engine.log"));
    let venv = platform::venv_python(&app.sh.root).filter(|_| py == platform::system_python());
    let log_path = log.display().to_string();
    let _ = std::fs::create_dir_all(app.sh.file("logs"));
    let status = tokio::task::spawn_blocking(move || -> Result<std::process::ExitStatus, String> {
        let f = std::fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
        let out = || f.try_clone().map_err(|e| e.to_string());
        if let Some(v) = venv {
            let dir = v.parent().and_then(|p| p.parent()).ok_or("bad environment path")?;
            let made = platform::command(&py).args(["-m", "venv", "--clear"]).arg(dir).stdout(out()?).stderr(out()?).status()
                .map_err(|e| format!("could not run Python ({py}): {e}. Install Python 3.12 first."))?;
            if !made.success() {
                let _ = std::fs::remove_dir_all(dir); // half-made: it would be picked up as the engine's Python
                return Err(format!("Could not create a Python environment with {py}. On Debian and Ubuntu run: sudo apt install python3-venv"));
            }
            py = v.to_string_lossy().to_string();
        }
        let mut cmd = platform::command(&py);
        cmd.args(["-m", "pip", "install", "--upgrade", "-r"]).arg(&req)
            .stdout(out()?).stderr(out()?);
        cmd.status().map_err(|e| format!("could not run Python ({py}): {e}. Install Python 3.12 from python.org first."))
    }).await.map_err(|e| e.to_string())??;
    app.engine.kill();
    if status.success() { Ok("Installed - the engine is restarting".into()) } else { Err(format!("pip failed ({status}) - see {log_path}")) }
}

/// Open an https link in the default browser (AI "Get a key" links, help).
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") { return Err("only https links".into()); }
    platform::open(url)
}

#[tauri::command]
fn open_logs(app: tauri::State<App>) {
    let dir = app.sh.file("logs");
    let _ = std::fs::create_dir_all(&dir);
    let _ = platform::open(dir);
}

/// logs\app.log - voice/gateway diagnostics. Override with TRANSCRIBER_LOG (e.g. "songbird=trace").
fn init_log(sh: &state::Shared) {
    let dir = sh.file("logs");
    let _ = std::fs::create_dir_all(&dir);
    let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("app.log")) else { return };
    let filter = std::env::var("TRANSCRIBER_LOG").unwrap_or_else(|_| "warn,transcriber_lib=info,songbird=info".into());
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new(filter))
        .with_ansi(false)
        .with_writer(std::sync::Mutex::new(f))
        .try_init();
}

pub fn run() {
    #[cfg(target_os = "linux")]
    platform::sound_cookie();
    // Two TLS backends get linked (songbird/serenity vs reqwest); without an explicit choice rustls panics
    // inside the voice driver and the Discord join silently times out.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| tray::show(app, None)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .invoke_handler(tauri::generate_handler![get_status, get_settings, save_settings, save_defaults, restart_engine, open_logs, discord_set, record_open, record_release, record_start, record_control, record_listen, get_modules, set_module, open_url, install_engine_deps, recorder_devices, open_folder, updates::check_update, updates::install_update, capture::recovered_seen, capture::capture_info, capture::capture_prepare, capture::capture_release, capture::capture_open, capture::capture_preview, capture::capture_camera, capture::capture_recommend, capture::capture_space])
        .setup(|a| {
            let handle = a.handle().clone();
            let sh = state::Shared::new(handle.clone(), state::find_dirs(&handle));
            init_log(&sh);
            modules::migrate(&sh, capture::available(&sh));
            let app = App {
                sh: sh.clone(),
                engine: engine::Engine::default(),
                sysrec: Default::default(),
                capture: Default::default(),
                obs: Default::default(),
                obs_reconnect: Arc::new(tokio::sync::Notify::new()),
                discord: Arc::new(discord::Discord::default()),
                discord_for_recording: Default::default(),
                page_open: Default::default(),
                gate: Default::default(),
            };
            // Windows and macOS always have a tray. A Linux session may not: Bolo then runs as a plain window.
            let tray = tray::build(&handle);
            if let Err(e) = &tray { if cfg!(target_os = "linux") { tracing::warn!("no system tray: {e}"); } else { tray?; } }
            let eng = app.engine.clone();
            a.manage(app);
            tauri::async_runtime::spawn(eng.run(sh.clone()));
            { let sh = sh.clone(); std::thread::spawn(move || capture::recover(&sh)); } // a long one takes a few seconds
            let names = modules::get(&sh)["recorder"]["names"] == "discord";
            sh.update(|s| s.discord_names = names);
            // the bot connects when asked to, unless "connect when Bolo opens" is on
            if names && modules::flag(&sh, "discord", "autostart") { discord_connect(&handle.state::<App>()); }
            // started at login: stay in the tray
            if std::env::args().any(|x| x == "--hidden") && handle.tray_by_id(tray::ID).is_some() {
                if let Some(w) = a.get_webview_window("main") { let _ = w.hide(); }
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                let app = w.app_handle().state::<App>();
                let to_tray = settings::app_setting(&app.sh, "close_to_tray").and_then(|v| v.as_bool()).unwrap_or(true);
                api.prevent_close();
                let _ = w.hide();
                if !to_tray || w.app_handle().tray_by_id(tray::ID).is_none() { quit(w.app_handle()); }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running Transcriber")
        .run(|_app, _event| {
            // clicking the Dock icon brings the hidden window back
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event { tray::show(_app, None); }
        });
}

/// Stop everything and exit. A recording in progress is saved first. That happens off the main thread: saving
/// updates the tray, which waits for the main thread.
pub fn quit(handle: &tauri::AppHandle) {
    let h = handle.clone();
    std::thread::spawn(move || {
        let app = h.state::<App>();
        close_inputs(&app);
        app.engine.kill();
        h.exit(0);
    });
}
