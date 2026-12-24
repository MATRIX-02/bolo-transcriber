//! About → Updates: installs new versions from this project's GitHub releases. A release carries `latest.json`
//! (written by desktop/scripts/latest-json.mjs) and packages signed with the key whose public half is in
//! tauri.conf.json; the plugin refuses anything else. Nothing is installed without a click.
use crate::App;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

#[derive(Serialize)]
pub struct Info {
    current: String,
    /// The newer version, if there is one.
    version: Option<String>,
    notes: Option<String>,
    /// False for a copy that no installer or AppImage put here (a source build): it can't replace itself.
    installable: bool,
}

#[derive(Clone, Serialize)]
struct Progress { done: u64, total: Option<u64> }

/// Installed by the Arch package (desktop/scripts/arch-package.sh)? Its program is the .deb's, so the updater plugin
/// would take it for one and call dpkg.
fn pacman(handle: &AppHandle) -> bool {
    cfg!(target_os = "linux") && handle.path().resource_dir().ok()
        .and_then(|d| std::fs::read_to_string(d.join("installer")).ok()).is_some_and(|s| s.trim() == "pacman")
}

/// Asks for the administrator password in a window. `bytes` were checked against the signature by the download.
fn pacman_install(dir: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let file = dir.join("bolo-update.pkg.tar.zst");
    std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
    let r = crate::platform::command("pkexec").args(["pacman", "-U", "--noconfirm"]).arg(&file).output();
    let _ = std::fs::remove_file(&file);
    let r = r.map_err(|e| format!("could not run pkexec: {e}"))?;
    match r.status.code() {
        Some(0) => Ok(()),
        Some(126 | 127) => Err("the administrator password was not given".into()),
        _ => Err(String::from_utf8_lossy(&r.stderr).trim().to_string()),
    }
}

fn installable() -> bool { !cfg!(debug_assertions) && tauri::utils::platform::bundle_type().is_some() }

async fn find(handle: &AppHandle) -> Result<Option<Update>, String> {
    let h = handle.clone();
    // Windows only: the installer replaces the running app, which exits here
    let mut builder = handle.updater_builder().timeout(std::time::Duration::from_secs(20))
        .on_before_exit(move || { h.state::<App>().engine.kill(); h.cleanup_before_exit(); });
    if pacman(handle) { builder = builder.target(format!("linux-{}-pacman", std::env::consts::ARCH)); }
    let updater = builder.build().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| match e {
        Error::ReleaseNotFound => "The latest release has no update information. Try again later, or look on GitHub.".into(),
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => "The latest release has no package for this system yet.".into(),
        e => format!("Could not check for updates: {e}"),
    })
}

#[tauri::command]
pub async fn check_update(handle: AppHandle) -> Result<Info, String> {
    let u = find(&handle).await?;
    Ok(Info {
        current: handle.package_info().version.to_string(),
        notes: u.as_ref().and_then(|u| u.body.clone()),
        version: u.map(|u| u.version),
        installable: installable(),
    })
}

/// A session or recording must not be cut off by the restart.
fn in_use(handle: &AppHandle) -> Result<(), String> {
    let app = handle.state::<App>();
    if app.sh.status().session || app.rec.active() || app.sysrec.running() || app.capture.recording(&app.sh) {
        return Err("A meeting session is running - end it first, then update".into());
    }
    Ok(())
}

/// Download (progress goes out as "update_progress"), verify, install and restart. Returns only on failure.
#[tauri::command]
pub async fn install_update(handle: AppHandle) -> Result<(), String> {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if !installable() { return Err("This copy was not installed from a release, so it can't update itself".into()); }
    in_use(&handle)?;
    if RUNNING.swap(true, Ordering::SeqCst) { return Err("The update is already running".into()); }
    let r = install(&handle).await;
    RUNNING.store(false, Ordering::SeqCst);
    r
}

async fn install(handle: &AppHandle) -> Result<(), String> {
    let mut update = find(handle).await?.ok_or("You already have the latest version")?;
    update.timeout = None; // the 20 s are for checking, not for downloading ~100 MB
    let (mut done, mut shown) = (0u64, 0u64);
    let bytes = update.download(|n, total| {
        done += n as u64;
        if done - shown > 500_000 || Some(done) == total { shown = done; let _ = handle.emit("update_progress", Progress { done, total }); }
    }, || {}).await.map_err(|e| format!("The download failed: {e}"))?;
    in_use(handle)?; // one may have been started meanwhile
    // Linux packages ask for the administrator password here, so this can take a while
    let arch = pacman(handle).then(|| handle.state::<App>().sh.file(""));
    tauri::async_runtime::spawn_blocking(move || match arch {
        Some(dir) => pacman_install(&dir, &bytes),
        None => update.install(bytes).map_err(|e| e.to_string()),
    }).await.map_err(|e| e.to_string())?
        .map_err(|e| format!("Could not install the update: {e}"))?;
    handle.state::<App>().engine.kill();
    handle.restart()
}
