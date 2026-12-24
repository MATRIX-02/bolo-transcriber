//! System tray: live status line, quick navigation, quit.
use crate::state::Status;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

pub const ID: &str = "main";

pub fn show(app: &AppHandle, page: Option<&str>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    if let Some(p) = page { let _ = app.emit("navigate", p); }
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "Starting…", false, None::<&str>)?;
    let session = MenuItem::with_id(app, "session", "Start Discord session", true, None::<&str>)?;
    let discord = MenuItem::with_id(app, "discord", "Leave voice channel", false, None::<&str>)?;
    let rec = MenuItem::with_id(app, "recorder", "Record a call (Any app)", true, None::<&str>)?;
    let video = MenuItem::with_id(app, "video", "Start screen recording", false, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause recording", false, None::<&str>)?;
    let menu = Menu::with_items(app, &[
        &status,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "open", "Open Bolo", true, None::<&str>)?,
        &MenuItem::with_id(app, "library", "Library", true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &session,
        &discord,
        &rec,
        &video,
        &pause,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
    ])?;
    TrayIconBuilder::with_id(ID)
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Bolo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app, Some("transcribe")),
            "library" => show(app, Some("library")),
            "session" => crate::toggle_session(app),
            "discord" => crate::toggle_discord(app),
            "recorder" => crate::toggle_recorder(app),
            "video" => crate::capture::tray(app, false),
            "pause" => crate::capture::tray(app, true),
            "quit" => crate::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show(t.app_handle(), None);
            }
        })
        .build(app)?;
    app.manage(TrayMenu(status, session, discord, rec, video, pause));
    Ok(())
}

struct TrayMenu(MenuItem<tauri::Wry>, MenuItem<tauri::Wry>, MenuItem<tauri::Wry>, MenuItem<tauri::Wry>, MenuItem<tauri::Wry>, MenuItem<tauri::Wry>);

pub fn summary(s: &Status) -> String {
    if s.recorder.state == "recording" {
        let t = s.recorder.elapsed as u64;
        return format!("● Recording call {}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60);
    }
    if s.recorder.session {
        return if s.obs.state == "builtin" { "Call session · ready to record".into() } else if s.obs.state == "connected" { "Call session · waiting for OBS to record".into() } else { "Call session · OBS offline".into() };
    }
    if s.obs.recording {
        let t = s.obs.elapsed as u64;
        let who = if s.discord.channel.is_some() { format!(" · {} tracks", s.discord.tracks) } else { " · bot not in voice!".into() };
        return format!("● Recording {}:{:02}:{:02}{who}", t / 3600, t / 60 % 60, t % 60);
    }
    if !s.session {
        return if s.engine.state == "running" { "Ready".into() } else { "Engine starting…".into() };
    }
    let d = if s.discord.paused { "Discord disconnected".to_string() } else { match (&s.discord.channel, s.discord.state.as_str()) {
        (Some(c), _) => format!("#{c}"),
        (None, "online") => "bot online".into(),
        (None, "off") => "Discord off".into(),
        _ => "bot offline".into(),
    } };
    let o = if s.obs.state == "builtin" { "Recorder ready" } else if s.obs.state == "connected" { "OBS ready" } else { "OBS offline" };
    let e = if s.engine.state == "running" { "" } else { " · engine starting" };
    format!("{o} · {d}{e}")
}

pub fn refresh(app: &AppHandle, s: &Status) {
    let text = summary(s);
    if let Some(m) = app.try_state::<TrayMenu>() {
        let _ = m.0.set_text(&text);
        let _ = m.1.set_text(if s.session { "End Discord session" } else { "Start Discord session" });
        let _ = m.1.set_enabled(s.discord_module || s.session);
        let _ = m.2.set_text(if s.discord.paused { "Rejoin voice channel" } else { "Leave voice channel" });
        let _ = m.2.set_enabled(s.session && s.discord.state == "online");
        let _ = m.3.set_text(match s.recorder.state.as_str() {
            "off" | "" => "Record a call (Any app)",
            "saving" => "Saving call recording…",
            _ if s.recorder.session => "End call session",
            _ => "Stop call recording",
        });
        let _ = m.3.set_enabled(s.recorder.state != "saving");
        let cap = s.capture.state.as_str();
        let busy = matches!(cap, "recording" | "paused");
        let _ = m.4.set_text(if busy { "Stop screen recording" } else { "Start screen recording" });
        let _ = m.4.set_enabled(s.obs.state == "builtin" && (busy || matches!(cap, "ready" | "idle")));
        let _ = m.5.set_text(if cap == "paused" { "Resume recording" } else { "Pause recording" });
        let _ = m.5.set_enabled(busy);
    }
    if let Some(t) = app.tray_by_id(ID) { let _ = t.set_tooltip(Some(format!("Bolo - {text}"))); }
}
