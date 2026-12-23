//! Runs the Python engine (app.py, headless) as a hidden child process and keeps it alive.
use crate::{platform, settings};
use crate::state::Shared;
use std::fs::OpenOptions;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const PORT: u16 = 8765;

#[derive(Clone, Default)]
pub struct Engine {
    child: Arc<Mutex<Option<Child>>>,
}

impl Engine {
    pub fn url(path: &str) -> String {
        format!("http://127.0.0.1:{PORT}{path}")
    }

    pub fn kill(&self) {
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    fn spawn(&self, sh: &Shared) -> Result<(), String> {
        let logs = sh.file("logs");
        let _ = std::fs::create_dir_all(&logs);
        let log = OpenOptions::new().create(true).append(true).open(logs.join("engine.log")).map_err(|e| e.to_string())?;
        let mut cmd = platform::command(settings::python(sh));
        cmd.arg("-u")
            .arg(sh.code.join("app.py"))
            .current_dir(&sh.code)
            .env("TRANSCRIBER_DATA", &sh.root)
            .env("TRANSCRIBER_HEADLESS", "1")
            .env("TRANSCRIBER_PORT", PORT.to_string())
            .env("TRANSCRIBER_PARENT_PID", std::process::id().to_string())
            .env("PYTHONIOENCODING", "utf-8")
            // never write __pycache__ next to the installed code (read-only on Linux, part of the signed app on macOS)
            .env("PYTHONPYCACHEPREFIX", sh.file("pycache"))
            .stdin(Stdio::null())
            .stdout(log.try_clone().map_err(|e| e.to_string())?)
            .stderr(log);
        let child = cmd.spawn().map_err(|e| format!("could not start Python ({}): {e}", settings::python(sh)))?;
        *self.child.lock().unwrap() = Some(child);
        Ok(())
    }

    /// Supervisor loop: start, health-check every 2 s, restart when it exits.
    pub async fn run(self, sh: Shared) {
        let http = reqwest::Client::builder().timeout(Duration::from_secs(3)).build().unwrap();
        let mut backoff = 0u64;
        loop {
            // Something already on the port? (an old Transcriber.bat window)
            if let Ok(r) = http.get(Engine::url("/health")).send().await {
                let pid = r.json::<serde_json::Value>().await.ok().and_then(|v| v["pid"].as_u64());
                let ours = self.child.lock().unwrap().as_ref().map(|c| c.id() as u64);
                if pid.is_some() && pid != ours {
                    sh.update(|s| {
                        s.engine.state = "error".into();
                        s.engine.error = Some("Another Transcriber is running (Transcriber.bat window) - close it".into());
                    });
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    continue;
                }
            }
            let running = self.child.lock().unwrap().as_mut().map(|c| matches!(c.try_wait(), Ok(None))).unwrap_or(false);
            if !running {
                sh.update(|s| { s.engine.state = "starting".into(); s.engine.port = PORT; });
                if backoff > 0 { tokio::time::sleep(Duration::from_secs(backoff)).await; }
                if let Err(e) = self.spawn(&sh) {
                    sh.update(|s| { s.engine.state = "error".into(); s.engine.error = Some(e); });
                    backoff = 10;
                    continue;
                }
                backoff = 5;
                // first start imports torch/whisper: give it time
                for _ in 0..90 {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    if http.get(Engine::url("/health")).send().await.is_ok() { break; }
                    if !matches!(self.child.lock().unwrap().as_mut().map(|c| c.try_wait()), Some(Ok(None))) { break; }
                }
            }
            let ok = http.get(Engine::url("/health")).send().await.map(|r| r.status().is_success()).unwrap_or(false);
            sh.update(|s| {
                if ok {
                    s.engine.state = "running".into();
                    s.engine.error = None;
                } else if s.engine.state == "running" {
                    s.engine.state = "starting".into();
                }
                if !ok && !matches!(self.child.lock().unwrap().as_mut().map(|c| c.try_wait()), Some(Ok(None))) {
                    s.engine.state = "error".into();
                    s.engine.error = Some("Engine stopped - restarting. If it keeps failing: About → Install engine requirements, or open the logs".into());
                }
            });
            if ok { backoff = 0; }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }
}
