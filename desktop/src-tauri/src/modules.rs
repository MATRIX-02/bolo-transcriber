//! Module switches (config.json -> "modules"), shared with the engine. The engine reads the same keys.
use crate::settings;
use crate::state::Shared;
use serde_json::{json, Value};

fn defaults() -> Value {
    json!({
        "discord": {"autostart": false},
        // names: how the other people are told apart: voice | one (a single speaker) | discord (each person's own track)
        // preview: show the screen and sound levels on the Record page (on once a screen was chosen there)
        "recorder": {"mic": "", "folder": "", "you_name": "", "others_name": "", "auto_transcribe": true, "names": "voice", "preview": false},
        // the screen. "via": bolo | obs (who records it); "source": screen | window | none (sound only)
        "capture": {"via": "bolo", "source": "screen", "token_screen": "", "token_window": "", "x11_screen": "0", "x11_window": "",
                    "cursor": true, "fps": 30, "height": 0, "format": "mp4", "codec": "h264", "encoder": "auto", "quality": "high",
                    "bitrate": 0, "level": 0, "preset": "", "keyint": 2, "audio_kbps": 192, "name": "Meeting {date} {time}",
                    "camera": {"device": "", "corner": "br", "size": 20}, "recommended": null},
        "watch": {"enabled": false, "active": true},
    })
}

pub fn get(sh: &Shared) -> Value {
    let mut m = defaults();
    let c = settings::load_config(sh);
    if c.get("modules").is_none() {
        // v1 config (same rule as the engine's migrate()): keep what was already in use switched on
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

/// Up to 2.3, recording was split over two modules with OBS as the default. Now there is one recorder and it is
/// Bolo's own. Run once at start; what was set up for it stays.
pub fn migrate(sh: &Shared, builtin: bool) {
    let c = settings::load_config(sh);
    let old = |m: &str, k: &str| c.get("modules").and_then(|x| x.get(m)).and_then(|x| x.get(k)).cloned().unwrap_or(Value::Null);
    if !old("recorder", "names").is_null() { return; }
    let used = |m: &str| old(m, "enabled") == true;
    // no recorder of our own in this package (Windows, for now): whoever recorded with OBS goes on with it
    let obs = !builtin && (used("discord") || used("recorder")) && old("recorder", "use_obs") != false;
    let sound_only = old("recorder", "use_obs") == false && old("capture", "with") != "bolo";
    let one = c.get("defaults").is_some_and(|d| d["speakers"] == false);
    if c.get("modules").is_none() { let _ = set(sh, "watch", &json!({ "enabled": get(sh)["watch"]["enabled"] })); } // v1, see get()
    let _ = set(sh, "recorder", &json!({ "names": if one { "one" } else { "voice" } }));
    let mut cap = json!({ "via": if obs { "obs" } else { "bolo" } });
    if sound_only { cap["source"] = json!("none"); }
    let _ = set(sh, "capture", &cap);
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
