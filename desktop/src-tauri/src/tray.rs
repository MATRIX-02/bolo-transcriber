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
    let rec = MenuItem::with_id(app, "record", "Start recording", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause recording", false, None::<&str>)?;
    let discord = MenuItem::with_id(app, "discord", "Connect Discord names", false, None::<&str>)?;
    let menu = Menu::with_items(app, &[
        &status,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "open", "Open Bolo", true, None::<&str>)?,
        &MenuItem::with_id(app, "library", "Library", true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &rec,
        &pause,
        &discord,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
    ])?;
    TrayIconBuilder::with_id(ID)
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Bolo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app, None),
            "library" => show(app, Some("library")),
            "record" => crate::tray_record(app, false),
            "pause" => crate::tray_record(app, true),
            "discord" => crate::toggle_discord(app),
            "quit" => crate::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show(t.app_handle(), None);
            }
        })
        .build(app)?;
    app.manage(TrayMenu { status, rec, pause, discord });
    Ok(())
}

struct TrayMenu { status: MenuItem<tauri::Wry>, rec: MenuItem<tauri::Wry>, pause: MenuItem<tauri::Wry>, discord: MenuItem<tauri::Wry> }

pub fn summary(s: &Status) -> String {
    let r = &s.recorder;
    let t = r.elapsed as u64;
    match r.state.as_str() {
        "recording" => format!("● Recording {}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60),
        "paused" => format!("Paused at {}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60),
        "saving" => "Saving the recording…".into(),
        "live" => "Live transcript, not recording".into(),
        _ if s.engine.state == "running" => "Ready".into(),
        _ if s.engine.state == "error" => "The transcription engine needs attention".into(),
        _ => "Getting the transcription engine ready…".into(),
    }
}

pub fn refresh(app: &AppHandle, s: &Status) {
    let text = summary(s);
    if let Some(m) = app.try_state::<TrayMenu>() {
        let _ = m.status.set_text(&text);
        let state = s.recorder.state.as_str();
        let rec = matches!(state, "recording" | "paused");
        let _ = m.rec.set_text(if rec { "Stop and transcribe" } else { "Start recording" });
        let _ = m.rec.set_enabled(state != "saving");
        let _ = m.pause.set_text(if state == "paused" { "Resume recording" } else { "Pause recording" });
        let _ = m.pause.set_enabled(rec);
        let _ = m.discord.set_text(if s.discord_on { "Disconnect Discord names" } else { "Connect Discord names" });
        let _ = m.discord.set_enabled(s.discord_names || s.discord_on);
    }
    if let Some(t) = app.tray_by_id(ID) { let _ = t.set_tooltip(Some(format!("Bolo - {text}"))); }
}
