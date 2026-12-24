//! For people who prefer OBS for the screen (Settings → Recording): over obs-websocket, OBS starting, pausing and
//! stopping a recording drives the sound recorder, and Bolo's buttons drive OBS.
use crate::sysrec::SysRec;
use crate::settings;
use crate::state::Shared;
use futures_util::StreamExt;
use obws::events::{Event, OutputState};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc::UnboundedReceiver;

/// What Bolo's buttons ask of OBS.
#[derive(Clone, Copy)]
pub enum Cmd { Start, Stop, Pause, Resume }

pub async fn run(sh: Shared, rec: Arc<SysRec>, reconnect: Arc<tokio::sync::Notify>, mut cmd: UnboundedReceiver<Cmd>) {
    loop {
        let agent = settings::agent(&sh);
        let host = agent.get("obs_host").and_then(|v| v.as_str()).unwrap_or("localhost").to_string();
        let port = agent.get("obs_port").and_then(|v| v.as_u64()).unwrap_or(4455) as u16;
        let pw = settings::secret(&sh, "obs_password.txt");
        let pw = if pw.is_empty() { None } else { Some(pw) };
        match tokio::time::timeout(Duration::from_secs(5), obws::Client::connect(&host, port, pw)).await {
            Ok(Ok(client)) => {
                sh.update(|s| { s.obs.state = "connected".into(); s.obs.error = None; });
                while cmd.try_recv().is_ok() {} // pressed while OBS was away
                session(&sh, &rec, &client, &reconnect, &mut cmd).await;
                sh.update(|s| { s.obs.state = "offline".into(); });
            }
            Ok(Err(e)) => {
                let msg = e.to_string();
                let auth = msg.to_lowercase().contains("auth");
                sh.update(|s| {
                    s.obs.state = if auth { "error" } else { "offline" }.into();
                    s.obs.error = Some(if auth { "Wrong OBS WebSocket password (Settings → Recording)".into() } else { "OBS not running or WebSocket server off".into() });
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

async fn session(sh: &Shared, rec: &SysRec, client: &obws::Client, reconnect: &tokio::sync::Notify, cmd: &mut UnboundedReceiver<Cmd>) {
    let Ok(events) = client.events() else { return };
    tokio::pin!(events);
    let record_dir = || async { client.config().record_directory().await.ok().map(PathBuf::from) };

    // Already recording when we connected (app restarted mid-session)?
    if let Ok(st) = client.recording().status().await {
        if st.active && !rec.writing() {
            rec.begin(record_dir().await, st.duration.whole_milliseconds() as f64);
            if st.paused { rec.pause(true); }
        }
    }
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            ev = events.next() => {
                let Some(ev) = ev else { return }; // OBS closed
                if let Event::RecordStateChanged { state, path, .. } = ev {
                    match state {
                        OutputState::Started => rec.begin(record_dir().await, 0.0),
                        OutputState::Paused => rec.pause(true),
                        OutputState::Resumed => rec.pause(false),
                        OutputState::Stopped => rec.end(path),
                        _ => {}
                    }
                }
            }
            Some(c) = cmd.recv() => {
                let r = client.recording();
                let r = match c { Cmd::Start => r.start().await, Cmd::Stop => r.stop().await.map(|_| ()), Cmd::Pause => r.pause().await, Cmd::Resume => r.resume().await };
                if let Err(e) = r { sh.update(|s| s.recorder.error = Some(format!("OBS refused: {e}"))); }
            }
            _ = tick.tick() => {
                if client.general().version().await.is_err() { return; }
            }
            _ = reconnect.notified() => return,
        }
    }
}
