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
use std::sync::Arc;
use tauri::{Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

pub struct App {
    pub sh: state::Shared,
    pub engine: engine::Engine,
    rec: recorder::Recorder,
    sysrec: Arc<sysrec::SysRec>,
    capture: capture::Capture, // Bolo's own screen recorder
    call_session: std::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>, // OBS task of an Any app session
    discord: Arc<discord::Discord>,
    obs_reconnect: Arc<tokio::sync::Notify>,
    session: std::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>, // the OBS task of a running session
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
    let in_session = app.sh.status().session;
    let discord_keys = |v: &Value| (v["bot_token"].clone(), v["owner_ids"].clone());
    if in_session && discord_keys(&before) != discord_keys(&settings) {
        let (d, sh, rec) = (app.discord.clone(), app.sh.clone(), app.rec.clone());
        tokio::spawn(async move { d.restart(sh, rec).await });
    }
    let obs_keys = |v: &Value| (v["obs_password"].clone(), v["agent"]["obs_host"].clone(), v["agent"]["obs_port"].clone());
    let call_session = app.call_session.lock().unwrap().is_some();
    if (in_session || call_session) && obs_keys(&before) != obs_keys(&settings) { app.obs_reconnect.notify_waiters(); }
    if before["python"] != settings["python"] { app.engine.kill(); }
    Ok(())
}

#[tauri::command]
fn save_defaults(app: tauri::State<App>, defaults: Value) -> Result<(), String> {
    settings::save_defaults(&app.sh, defaults).map_err(|e| e.to_string())
}

/// Home card / tray: leave voice and stop following (false), or follow again (true).
#[tauri::command]
async fn set_discord_connected(app: tauri::State<'_, App>, on: bool) -> Result<(), String> {
    app.discord.set_follow(&app.sh, on).await;
    Ok(())
}

pub fn toggle_discord(handle: &tauri::AppHandle) {
    let app = handle.state::<App>();
    let on = app.sh.status().discord.paused; // paused -> connect, else disconnect
    let (d, sh) = (app.discord.clone(), app.sh.clone());
    tauri::async_runtime::spawn(async move { d.set_follow(&sh, on).await });
}

/// Meetings · Discord: connect OBS + the bot. Nothing connects outside a session.
pub fn session_start(handle: &tauri::AppHandle) -> Result<(), String> {
    let app = handle.state::<App>();
    if !modules::flag(&app.sh, "discord", "enabled") {
        return Err("Turn on the Discord meetings module first (Settings → Modules)".into());
    }
    if app.sysrec.running() {
        return Err("A Meetings · Any app recording is running - stop it first (both use OBS and the audio devices)".into());
    }
    let mut slot = app.session.lock().unwrap();
    if slot.is_some() { return Ok(()); }
    let (sh, rec, disc, notify) = (app.sh.clone(), app.rec.clone(), app.discord.clone(), app.obs_reconnect.clone());
    let builtin = capture::chosen(&sh);
    sh.update(|s| {
        s.session = true;
        s.obs = Default::default(); s.obs.state = if builtin { "builtin" } else { "connecting" }.into();
        s.discord = Default::default(); s.discord.state = "offline".into(); s.discord.detail = Some("Logging in…".into());
        s.last = Some(if builtin { "Session started - waiting for Discord" } else { "Session started - waiting for OBS and Discord" }.into());
    });
    // a recorder that can't start must not cost the live transcript: its card shows the reason
    *slot = Some(if builtin {
        if let Err(e) = app.capture.session(&sh, obs::Sink::Discord(rec.clone())) { sh.update(|s| s.capture.error = Some(e)); }
        tauri::async_runtime::spawn(async {})
    } else { tauri::async_runtime::spawn(obs::run(sh.clone(), obs::Sink::Discord(rec.clone()), notify)) });
    tauri::async_runtime::spawn(async move { disc.restart(sh, rec).await });
    Ok(())
}

/// End the session: the bot leaves voice and logs out, OBS is disconnected. A recording in progress keeps its tracks.
pub async fn session_stop(handle: tauri::AppHandle) {
    let app = handle.state::<App>();
    let task = app.session.lock().unwrap().take();
    if let Some(t) = task { t.abort(); }
    // Bolo's own recorder saves the video and queues the transcript before it ends
    let (cap, sh) = (app.capture.clone(), app.sh.clone());
    let _ = tokio::task::spawn_blocking(move || cap.close(&sh, true)).await;
    let kept = app.rec.stop(None).map(|d| d.dir.display().to_string());
    app.discord.stop().await;
    app.sh.update(|s| {
        s.session = false;
        s.obs = Default::default(); s.obs.state = "off".into();
        s.discord = Default::default(); s.discord.state = "off".into();
        s.last = Some(match &kept { Some(d) => format!("Session ended during a recording - speaker tracks kept in {d}"), None => "Session ended".into() });
    });
}

#[tauri::command]
fn meeting_start(handle: tauri::AppHandle) -> Result<(), String> { session_start(&handle) }

#[tauri::command]
async fn meeting_stop(handle: tauri::AppHandle) -> Result<(), String> { session_stop(handle).await; Ok(()) }

pub fn toggle_session(handle: &tauri::AppHandle) {
    let h = handle.clone();
    if h.state::<App>().sh.status().session {
        tauri::async_runtime::spawn(session_stop(h));
    } else if let Err(e) = session_start(&h) {
        tray::show(&h, Some("settings"));
        h.state::<App>().sh.update(|s| s.last = Some(e));
    }
}

/// Meetings · Any app. With OBS (default): a session - OBS connects, mic + computer sound are captured with a
/// live transcript, and files are written while OBS records. Audio only: records straight away until Stop.
pub fn recorder_start_inner(handle: &tauri::AppHandle) -> Result<(), String> {
    let app = handle.state::<App>();
    if app.sh.status().session {
        return Err("A Discord session is running - end it first (both use OBS and the audio devices)".into());
    }
    let use_obs = modules::get(&app.sh)["recorder"]["use_obs"].as_bool().unwrap_or(true);
    app.sysrec.open(&app.sh, use_obs)?;
    if use_obs && capture::chosen(&app.sh) {
        if let Err(e) = app.capture.session(&app.sh, obs::Sink::Call(app.sysrec.clone())) { app.sh.update(|s| s.capture.error = Some(e)); }
        app.sh.update(|s| s.last = Some("Session started".into()));
    } else if use_obs {
        let mut slot = app.call_session.lock().unwrap();
        if slot.is_none() {
            app.sh.update(|s| { s.obs = Default::default(); s.obs.state = "connecting".into(); s.last = Some("Session started - waiting for OBS".into()); });
            *slot = Some(tauri::async_runtime::spawn(obs::run(app.sh.clone(), obs::Sink::Call(app.sysrec.clone()), app.obs_reconnect.clone())));
        }
    }
    Ok(())
}

/// End the Any app session / recording. A recording in progress is saved.
pub fn recorder_stop_inner(handle: &tauri::AppHandle, wait: bool) {
    let app = handle.state::<App>();
    let task = app.call_session.lock().unwrap().take();
    let had_obs = task.is_some() || app.sh.status().obs.state == "builtin";
    if let Some(t) = task { t.abort(); }
    if app.capture.running() && !wait {
        // finishing the video takes a moment, and its status updates need the main thread
        let h = handle.clone();
        std::thread::spawn(move || recorder_stop_inner(&h, true));
        return;
    }
    app.capture.close(&app.sh, true);
    app.sysrec.close(wait);
    if had_obs { app.sh.update(|s| { s.obs = Default::default(); s.obs.state = "off".into(); }); }
}

#[tauri::command]
async fn recorder_start(handle: tauri::AppHandle) -> Result<(), String> {
    // opening audio devices can block for a moment: keep it off the UI thread
    tokio::task::block_in_place(|| recorder_start_inner(&handle))
}

#[tauri::command]
fn recorder_stop(handle: tauri::AppHandle) { recorder_stop_inner(&handle, false); }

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

pub fn toggle_recorder(handle: &tauri::AppHandle) {
    let app = handle.state::<App>();
    if app.sysrec.running() { recorder_stop_inner(handle, false); }
    else if let Err(e) = recorder_start_inner(handle) { tray::show(handle, Some("recorder")); app.sh.update(|s| s.last = Some(e)); }
}

#[tauri::command]
fn get_modules(app: tauri::State<App>) -> Value { modules::get(&app.sh) }

#[tauri::command]
async fn set_module(handle: tauri::AppHandle, module: String, patch: Value) -> Result<Value, String> {
    let app = handle.state::<App>();
    let m = modules::set(&app.sh, &module, &patch).map_err(|e| e.to_string())?;
    let on = m["discord"]["enabled"].as_bool().unwrap_or(false);
    app.sh.update(|s| s.discord_module = on);
    if module == "discord" && !on && app.sh.status().session { session_stop(handle.clone()).await; }
    if module == "recorder" && !m["recorder"]["enabled"].as_bool().unwrap_or(false) { recorder_stop_inner(&handle, false); }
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
        .invoke_handler(tauri::generate_handler![get_status, get_settings, save_settings, save_defaults, restart_engine, open_logs, set_discord_connected, meeting_start, meeting_stop, get_modules, set_module, open_url, install_engine_deps, recorder_start, recorder_stop, recorder_devices, open_folder, updates::check_update, updates::install_update, capture::recovered_seen, capture::capture_info, capture::capture_prepare, capture::capture_release, capture::capture_open, capture::capture_record, capture::capture_control, capture::capture_preview, capture::capture_camera, capture::capture_recommend, capture::capture_space])
        .setup(|a| {
            let handle = a.handle().clone();
            let sh = state::Shared::new(handle.clone(), state::find_dirs(&handle));
            init_log(&sh);
            let app = App {
                sh: sh.clone(),
                engine: engine::Engine::default(),
                rec: recorder::Recorder::default(),
                sysrec: Default::default(),
                capture: Default::default(),
                call_session: Default::default(),
                discord: Arc::new(discord::Discord::default()),
                obs_reconnect: Arc::new(tokio::sync::Notify::new()),
                session: Default::default(),
            };
            // Windows and macOS always have a tray. A Linux session may not: Bolo then runs as a plain window.
            let tray = tray::build(&handle);
            if let Err(e) = &tray { if cfg!(target_os = "linux") { tracing::warn!("no system tray: {e}"); } else { tray?; } }
            let eng = app.engine.clone();
            a.manage(app);
            tauri::async_runtime::spawn(eng.run(sh.clone()));
            { let sh = sh.clone(); std::thread::spawn(move || capture::recover(&sh)); } // a long one takes a few seconds
            sh.update(|s| s.discord_module = modules::flag(&sh, "discord", "enabled"));
            // Discord/OBS connect only on Start session, unless "start a session when the app opens" is on
            if modules::flag(&sh, "discord", "enabled") && modules::flag(&sh, "discord", "autostart") {
                let _ = session_start(&handle);
            }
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
        app.capture.close(&app.sh, true);
        let _ = app.rec.stop(None);
        recorder_stop_inner(&h, true);
        app.engine.kill();
        h.exit(0);
    });
}
