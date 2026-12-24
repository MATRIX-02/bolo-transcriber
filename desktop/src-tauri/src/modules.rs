//! Module switches (config.json -> "modules"), shared with the engine. The engine reads the same keys.
use crate::settings;
use crate::state::Shared;
use serde_json::{json, Value};

fn defaults() -> Value {
    json!({
        "discord": {"enabled": false, "autostart": false},
        "recorder": {"enabled": false, "mic": "", "folder": "", "you_name": "", "others_name": "", "auto_transcribe": true, "use_obs": true},
        // the screen recorder used by both Meetings modules; "with": obs | bolo (capture.rs)
        "capture": {"with": "obs", "source": "screen", "token_screen": "", "token_window": "", "x11_screen": "0", "x11_window": "",
                    "cursor": true, "fps": 30, "height": 0, "format": "mp4", "codec": "h264", "encoder": "auto", "quality": "high",
                    "bitrate": 0, "level": 0, "preset": "", "keyint": 2, "audio_kbps": 192, "name": "Meeting {date} {time}",
                    "camera": {"device": "", "corner": "br", "size": 20}, "recommended": null},
        "watch": {"enabled": false, "active": true},
        "ask": {"enabled": false},
        "study": {"enabled": false},
        "urlimport": {"enabled": true},
    })
}

pub fn get(sh: &Shared) -> Value {
    let mut m = defaults();
    let c = settings::load_config(sh);
    if c.get("modules").is_none() {
        // v1 config (same rule as the engine's migrate()): keep what was already in use switched on
        let a = c.get("agent").cloned().unwrap_or(Value::Null);
        m["discord"]["enabled"] = json!(a["enabled"].as_bool().unwrap_or(false) && !settings::owner_ids(&a).is_empty());
        m["watch"]["enabled"] = json!(c.get("watch").and_then(|w| w.as_array()).map(|w| !w.is_empty()).unwrap_or(false));
    }
    if let Some(Value::Object(saved)) = c.get("modules") {
        for (k, v) in saved {
            if let (Some(dst), Value::Object(src)) = (m.get_mut(k).and_then(|d| d.as_object_mut()), v) {
                for (kk, vv) in src { dst.insert(kk.clone(), vv.clone()); }
            }
        }
    }
    m
}

pub fn flag(sh: &Shared, module: &str, key: &str) -> bool {
    get(sh)[module][key].as_bool().unwrap_or(false)
}

/// Merge `patch` (e.g. {"enabled": true}) into one module's settings.
pub fn set(sh: &Shared, module: &str, patch: &Value) -> anyhow::Result<Value> {
    if defaults().get(module).is_none() { anyhow::bail!("unknown module {module}"); }
    settings::update_config(sh, |c| {
        let mods = c.entry("modules").or_insert_with(|| json!({}));
        if !mods.is_object() { *mods = json!({}); }
        let m = mods.as_object_mut().unwrap().entry(module).or_insert_with(|| json!({}));
        if let (Some(dst), Some(src)) = (m.as_object_mut(), patch.as_object()) {
            for (k, v) in src { dst.insert(k.clone(), v.clone()); }
        }
    })?;
    Ok(get(sh))
}
