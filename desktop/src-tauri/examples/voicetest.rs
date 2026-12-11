//! Standalone check: can songbird join the owner's voice channel and receive audio? (no Tauri)
//! cargo run --example voicetest
use serenity::all::{Context, EventHandler, GatewayIntents, Ready, UserId};
use serenity::async_trait;
use songbird::driver::{Channels, DecodeConfig, DecodeMode, SampleRate};
use songbird::events::{CoreEvent, Event, EventContext, EventHandler as VoiceHandler};
use songbird::SerenityInit;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

struct H { owner: u64 }
struct Rx { ticks: Arc<AtomicUsize>, voiced: Arc<AtomicUsize> }

#[async_trait]
impl VoiceHandler for Rx {
    async fn act(&self, ev: &EventContext<'_>) -> Option<Event> {
        match ev {
            EventContext::VoiceTick(t) => {
                self.ticks.fetch_add(1, Ordering::Relaxed);
                if t.speaking.values().any(|d| d.decoded_voice.is_some()) { self.voiced.fetch_add(1, Ordering::Relaxed); }
            }
            EventContext::SpeakingStateUpdate(s) => println!("speaking ssrc={} user={:?}", s.ssrc, s.user_id),
            _ => {}
        }
        None
    }
}

#[async_trait]
impl EventHandler for H {
    async fn ready(&self, ctx: Context, r: Ready) {
        println!("ready as {}", r.user.name);
        tokio::time::sleep(Duration::from_secs(2)).await;
        let mut target = None;
        for g in ctx.cache.guilds() {
            if let Some(gg) = ctx.cache.guild(g) {
                if let Some(c) = gg.voice_states.get(&UserId::new(self.owner)).and_then(|v| v.channel_id) { target = Some((g, c)); }
            }
        }
        let Some((g, c)) = target else { println!("owner not in voice"); std::process::exit(1) };
        println!("joining {g} {c}");
        let m = songbird::get(&ctx).await.unwrap();
        let t0 = std::time::Instant::now();
        let (ticks, voiced) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        {
            let call = m.get_or_insert(g);
            let mut cl = call.lock().await;
            for e in [CoreEvent::VoiceTick, CoreEvent::SpeakingStateUpdate] {
                cl.add_global_event(e.into(), Rx { ticks: ticks.clone(), voiced: voiced.clone() });
            }
        }
        match tokio::time::timeout(Duration::from_secs(20), m.join(g, c)).await {
            Ok(Ok(_call)) => {
                println!("JOINED in {:?}", t0.elapsed());
                tokio::time::sleep(Duration::from_secs(10)).await;
                println!("ticks={} ticks_with_voice={}", ticks.load(Ordering::Relaxed), voiced.load(Ordering::Relaxed));
                let _ = m.remove(g).await;
            }
            Ok(Err(e)) => println!("JOIN ERROR {e:?}"),
            Err(_) => println!("JOIN TIMED OUT"),
        }
        std::process::exit(0);
    }
}

#[tokio::main]
async fn main() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    tracing_subscriber::fmt().with_env_filter(std::env::var("RUST_LOG").unwrap_or("warn".into())).init();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let token = std::fs::read_to_string(root.join("discord_bot_token.txt")).unwrap().trim().to_string();
    let cfg: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root.join("config.json")).unwrap()).unwrap();
    let owner: u64 = cfg["agent"]["owner_id"].as_str().unwrap().split(',').next().unwrap().trim().parse().unwrap();
    let vc = songbird::Config::default().decode_mode(DecodeMode::Decode(DecodeConfig::new(Channels::Mono, SampleRate::Hz48000)));
    let mut c = serenity::Client::builder(&token, GatewayIntents::GUILDS | GatewayIntents::GUILD_VOICE_STATES)
        .event_handler(H { owner }).register_songbird_from_config(vc).await.unwrap();
    c.start().await.unwrap();
}
