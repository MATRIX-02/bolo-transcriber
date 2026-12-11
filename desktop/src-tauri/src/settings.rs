//! Settings live where the engine already keeps them: config.json plus one small text file per secret.
use crate::state::Shared;
use serde_json::{json, Map, Value};
use std::fs;

const SECRETS: &[(&str, &str)] = &[
    ("bot_token", "discord_bot_token.txt"),
    ("obs_password", "obs_password.txt"),
    ("hf_token", "hf_token.txt"),
];

pub fn load_config(sh: &Shared) -> Map<String, Value> {
    fs::read_to_string(sh.file("config.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// Atomic write, merging onto the current file so keys the engine owns (watch, history) are never lost.
pub fn update_config(sh: &Shared, f: impl FnOnce(&mut Map<String, Value>)) -> anyhow::Result<()> {
    let mut c = load_config(sh);
    f(&mut c);
    let path = sh.file("config.json");
    let tmp = path.with_extension("json.tmp-app");
    fs::write(&tmp, serde_json::to_string_pretty(&Value::Object(c))?)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

pub fn secret(sh: &Shared, file: &str) -> String {
    fs::read_to_string(sh.file(file)).map(|s| s.trim().to_string()).unwrap_or_default()
}

pub fn agent(sh: &Shared) -> Value {
    load_config(sh).get("agent").cloned().unwrap_or_else(|| json!({}))
}

pub fn owner_ids(agent: &Value) -> Vec<u64> {
    match agent.get("owner_id") {
        Some(Value::Array(a)) => a.iter().filter_map(|v| v.as_str().map(String::from).or(v.as_u64().map(|n| n.to_string()))).collect(),
        Some(Value::String(s)) => s.split(',').map(|x| x.trim().to_string()).collect(),
        Some(Value::Number(n)) => vec![n.to_string()],
        _ => vec![],
    }
    .into_iter()
    .filter_map(|s| s.trim().parse().ok())
    .collect()
}

pub fn app_setting(sh: &Shared, key: &str) -> Option<Value> {
    load_config(sh).get("app").and_then(|a| a.get(key)).cloned()
}

pub fn live_model(sh: &Shared) -> String {
    let c = load_config(sh);
    c.get("engine").and_then(|e| e.get("live_model")).or_else(|| c.get("live_model"))
        .and_then(|v| v.as_str()).unwrap_or("small").to_string()
}

/// Python interpreter for the engine: Settings value, else the one Transcriber.bat uses, else `python`.
pub fn python(sh: &Shared) -> String {
    if let Some(p) = app_setting(sh, "python").and_then(|v| v.as_str().map(String::from)) {
        if !p.trim().is_empty() { return p; }
    }
    if let Ok(bat) = fs::read_to_string(sh.file("Transcriber.bat")) {
        for part in bat.split('"') {
            if part.to_lowercase().ends_with("python.exe") && std::path::Path::new(part).exists() {
                return part.to_string();
            }
        }
    }
    // Installed app: the newest python.org install for this user, else the `py` launcher
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        for v in ["312", "311", "310", "313"] {
            let p = std::path::Path::new(&local).join("Programs").join("Python").join(format!("Python{v}")).join("python.exe");
            if p.exists() { return p.to_string_lossy().to_string(); }
        }
    }
    if std::path::Path::new(r"C:\Windows\py.exe").exists() { return "py".into(); }
    "python".into()
}

/// Everything the Settings page edits, flattened.
pub fn get(sh: &Shared, autostart: bool) -> Value {
    let c = load_config(sh);
    let app = c.get("app").cloned().unwrap_or_else(|| json!({}));
    let agent = c.get("agent").cloned().unwrap_or_else(|| json!({}));
    let mut v = json!({
        "my_name": c.get("my_name").cloned().unwrap_or(json!("")),
        "autostart": autostart,
        "close_to_tray": app.get("close_to_tray").cloned().unwrap_or(json!(true)),
        "notify": app.get("notify").cloned().unwrap_or(json!(true)),
        "python": python(sh),
        "owner_ids": owner_ids(&agent).iter().map(|n| n.to_string()).collect::<Vec<_>>(),
        "agent": agent,
        "defaults": c.get("defaults").cloned().unwrap_or_else(|| json!({})),
    });
    for (k, f) in SECRETS {
        v[*k] = json!(secret(sh, f));
    }
    v
}

pub fn save(sh: &Shared, v: &Value) -> anyhow::Result<()> {
    for (k, f) in SECRETS {
        if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
            let path = sh.file(f);
            if s.trim().is_empty() {
                let _ = fs::remove_file(path);
            } else {
                fs::write(path, s.trim())?;
            }
        }
    }
    update_config(sh, |c| {
        if let Some(n) = v.get("my_name") { c.insert("my_name".into(), n.clone()); }
        let mut app = c.get("app").cloned().unwrap_or_else(|| json!({}));
        for k in ["close_to_tray", "notify", "python"] {
            if let Some(x) = v.get(k) { app[k] = x.clone(); }
        }
        c.insert("app".into(), app);
        if let Some(a) = v.get("agent") {
            let mut a = a.clone();
            if let Some(ids) = v.get("owner_ids") { a["owner_id"] = ids.clone(); }
            c.insert("agent".into(), a);
        }
    })
}

pub fn save_defaults(sh: &Shared, d: Value) -> anyhow::Result<()> {
    update_config(sh, |c| { c.insert("defaults".into(), d); })
}
