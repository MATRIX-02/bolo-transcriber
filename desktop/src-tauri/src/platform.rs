//! What differs between Windows, Linux and macOS: opening things, finding Python, and child process setup.
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

/// A command for a helper process (Python, pip, the file manager): no console window on Windows, and without the
/// AppImage's own library/Python paths on Linux, which would otherwise break programs that aren't part of it.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
    #[cfg(target_os = "linux")]
    if let Ok(appdir) = std::env::var("APPDIR") {
        for (k, v) in std::env::vars_os() {
            let Some(v) = v.to_str() else { continue };
            match without_dir(v, &appdir) {
                Some(rest) if rest.is_empty() => { cmd.env_remove(&k); }
                Some(rest) => { cmd.env(&k, rest); }
                None => {}
            }
        }
        for k in ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GDK_BACKEND", "GTK_THEME"] { cmd.env_remove(k); }
    }
    #[cfg(target_os = "macos")]
    {
        // Apps opened from Finder get a bare PATH: add where Homebrew and python.org put ffmpeg and python3
        let path = std::env::var("PATH").unwrap_or_default();
        cmd.env("PATH", format!("{path}:/opt/homebrew/bin:/usr/local/bin"));
    }
    cmd
}

/// `list` (colon separated) without the entries inside `dir`; None when it has none.
#[cfg(any(target_os = "linux", test))]
fn without_dir(list: &str, dir: &str) -> Option<String> {
    let inside = |p: &&str| Path::new(p).starts_with(dir);
    if !list.split(':').any(|p| inside(&p)) { return None; }
    Some(list.split(':').filter(|p| !p.is_empty() && !inside(p)).collect::<Vec<_>>().join(":"))
}

/// Open a folder, file or https link with the system's default program.
pub fn open(target: impl AsRef<OsStr>) -> Result<(), String> {
    let opener = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    let mut child = command(opener).arg(target).spawn().map_err(|e| format!("could not run {opener}: {e}"))?;
    std::thread::spawn(move || { let _ = child.wait(); }); // reap it
    Ok(())
}

/// Where recordings go unless a folder is chosen: <Videos>/Bolo.
pub fn videos_dir() -> PathBuf {
    #[cfg(windows)]
    { std::env::var("USERPROFILE").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(".")).join("Videos") }
    #[cfg(not(windows))]
    {
        dirs::video_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
            .join(if cfg!(target_os = "macos") { "Movies" } else { "Videos" }))
    }
}

/// The sound library sends PulseAudio's "cookie" file when it connects, and looks for it only in the home folder.
/// PipeWire turns a client without one away, and then the computer's sound can't be recorded. A new system, or one
/// with its own XDG_CONFIG_HOME, has no file there: point to the right one, or to an empty one of the right size
/// (both sound servers accept programs of the same user whatever is in it). Call before any thread starts.
#[cfg(target_os = "linux")]
pub fn sound_cookie() {
    let home = dirs::home_dir().unwrap_or_default();
    let known = std::env::var_os("PULSE_COOKIE").map(PathBuf::from).into_iter().chain([home.join(".config/pulse/cookie"), home.join(".pulse-cookie")]);
    if known.into_iter().any(|p| p.is_file()) { return; }
    let Some(real) = dirs::config_dir().map(|d| d.join("pulse/cookie")) else { return };
    let file = if real.is_file() { real } else {
        let Some(dir) = data_dir() else { return };
        let own = dir.join("sound-cookie");
        if !own.is_file() && (std::fs::create_dir_all(&dir).is_err() || std::fs::write(&own, [0u8; 256]).is_err()) { return; }
        own
    };
    std::env::set_var("PULSE_COOKIE", file);
}

/// The per-user data folder of an installed app: %APPDATA%\Transcriber, ~/.local/share/Transcriber or
/// ~/Library/Application Support/Transcriber.
pub fn data_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let base = std::env::var("APPDATA").ok().map(PathBuf::from);
    #[cfg(not(windows))]
    let base = dirs::data_dir();
    base.map(|b| b.join("Transcriber"))
}

/// The Python this system provides. On Windows: the newest python.org install for this user, else the `py` launcher.
#[cfg(windows)]
pub fn system_python() -> String {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        for v in ["312", "311", "310", "313"] {
            let p = Path::new(&local).join("Programs").join("Python").join(format!("Python{v}")).join("python.exe");
            if p.exists() { return p.to_string_lossy().to_string(); }
        }
    }
    if Path::new(r"C:\Windows\py.exe").exists() { return "py".into(); }
    "python".into()
}

/// The Python this system provides: a version the engine's packages support if there is one, else `python3`.
#[cfg(not(windows))]
pub fn system_python() -> String {
    let path = std::env::var("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    for v in ["3.12", "3.11", "3.10", "3.13"] {
        let framework = PathBuf::from(format!("/Library/Frameworks/Python.framework/Versions/{v}/bin"));
        for d in dirs.iter().chain([&framework]) {
            let p = d.join(format!("python{v}"));
            if p.is_file() { return p.to_string_lossy().to_string(); }
        }
    }
    "python3".into()
}

/// The engine's own Python environment. Linux and macOS (Homebrew) refuse `pip install` into the system Python,
/// so "Install engine requirements" creates this in the data folder. Not used on Windows.
pub fn venv_python(data: &Path) -> Option<PathBuf> {
    (!cfg!(windows)).then(|| data.join("venv").join("bin").join("python"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn appimage_paths_are_dropped() {
        assert_eq!(without_dir("/tmp/.mount_x/usr/lib:/usr/lib", "/tmp/.mount_x").as_deref(), Some("/usr/lib"));
        assert_eq!(without_dir("/tmp/.mount_x/usr/", "/tmp/.mount_x").as_deref(), Some("")); // PYTHONHOME
        assert_eq!(without_dir("/usr/bin:/bin", "/tmp/.mount_x"), None);
        assert_eq!(without_dir("/tmp/.mount_xy/lib", "/tmp/.mount_x"), None); // another app's mount
    }
}
