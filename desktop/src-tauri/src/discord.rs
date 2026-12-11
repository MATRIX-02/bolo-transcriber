//! Discord bot: follows the owner into voice channels (muted) and hands each person's decoded audio to the
//! recorder every 20 ms. Uses songbird, which supports Discord's DAVE end-to-end voice encryption.
use crate::recorder::{self, Recorder};
use crate::settings;
use crate::state::{Person, Shared};
use serenity::all::{ChannelId, Context, EventHandler as SerenityHandler, GatewayIntents, GuildId, Ready, UserId, VoiceState};
use serenity::async_trait;
use songbird::driver::{Channels, DecodeConfig, DecodeMode, SampleRate};
use songbird::events::{CoreEvent, Event, EventContext, EventHandler as VoiceHandler};
use songbird::SerenityInit;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Clone)]
struct Bot {
    sh: Shared,
    rec: Recorder,
    owners: Vec<u64>,
    live: bool,
    http: reqwest::Client,
    names: Arc<Mutex<HashMap<u64, String>>>,
    ssrc: Arc<Mutex<HashMap<u32, u64>>>,
    /// Live transcript while OBS is not recording (no files written).
    cutter: Arc<Mutex<recorder::LiveCutter>>,
    current: Arc<Mutex<Option<(GuildId, ChannelId)>>>,
    ctx: Arc<Mutex<Option<Context>>>,
    joining: Arc<tokio::sync::Mutex<()>>,
    follow: Arc<AtomicBool>, // false = user clicked Disconnect: stay out of voice
}

#[derive(Default)]
pub struct Discord {
    running: Mutex<Option<(Arc<serenity::gateway::ShardManager>, tokio::task::JoinHandle<()>)>>,
    follow: Arc<AtomicBool>,
    bot: Mutex<Option<Bot>>,
}

impl Discord {
    pub async fn restart(&self, sh: Shared, rec: Recorder) {
        self.stop().await;
        let agent = settings::agent(&sh);
        let token = settings::secret(&sh, "discord_bot_token.txt");
        if !sh.status().session { return; } // only inside a meeting session
        let owners = settings::owner_ids(&agent);
        let follow = agent.get("follow").and_then(|v| v.as_bool()).unwrap_or(true);
        self.follow.store(follow, Ordering::SeqCst);
        sh.update(|s| s.discord.paused = !follow);
        let detail = if token.is_empty() { Some("Add the bot token in Meetings · Discord → Setup") }
            else if owners.is_empty() { Some("Add your Discord user ID in Meetings · Discord → Setup") } else { None };
        if let Some(d) = detail {
            sh.update(|s| { s.discord = Default::default(); s.discord.paused = !follow; s.discord.state = "offline".into(); s.discord.detail = Some(d.into()); });
            return;
        }
        let bot = Bot {
            sh: sh.clone(), rec, owners, live: settings::live_model(&sh) != "off",
            http: reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap(),
            names: Default::default(), ssrc: Default::default(), cutter: Default::default(), current: Default::default(), ctx: Default::default(),
            joining: Default::default(), follow: self.follow.clone(),
        };
        *self.bot.lock().unwrap() = Some(bot.clone());
        let voice_cfg = songbird::Config::default()
            .decode_mode(DecodeMode::Decode(DecodeConfig::new(Channels::Mono, SampleRate::Hz48000)));
        let intents = GatewayIntents::GUILDS | GatewayIntents::GUILD_VOICE_STATES;
        let client = serenity::Client::builder(&token, intents).event_handler(bot).raw_event_handler(RawLog).register_songbird_from_config(voice_cfg).await;
        let mut client = match client {
            Ok(c) => c,
            Err(e) => { sh.update(|s| { s.discord.state = "offline".into(); s.discord.error = Some(format!("Bot login failed: {e}")); }); return; }
        };
        if !sh.status().session { return; } // session ended while logging in
        let mgr = client.shard_manager.clone();
        let sh2 = sh.clone();
        let task = tokio::spawn(async move {
            if let Err(e) = client.start().await {
                sh2.update(|s| { s.discord.state = "offline".into(); s.discord.error = Some(format!("Bot stopped: {e}")); });
            }
        });
        *self.running.lock().unwrap() = Some((mgr, task));
    }

    /// Connect / Disconnect from the Home card or tray. Remembered in config.json (agent.follow).
    pub async fn set_follow(&self, sh: &Shared, on: bool) {
        self.follow.store(on, Ordering::SeqCst);
        let _ = settings::update_config(sh, |c| {
            if let Some(a) = c.get_mut("agent").and_then(|a| a.as_object_mut()) { a.insert("follow".into(), on.into()); }
        });
        sh.update(|s| s.discord.paused = !on);
        let bot = self.bot.lock().unwrap().clone();
        if let Some(bot) = bot {
            let ctx = bot.ctx.lock().unwrap().clone();
            if let Some(ctx) = ctx { bot.follow(&ctx).await; }
        }
    }

    pub async fn stop(&self) {
        // leave voice cleanly first, so the bot doesn't linger in the channel after the session
        let bot = self.bot.lock().unwrap().take();
        if let Some(bot) = bot {
            let ctx = bot.ctx.lock().unwrap().clone();
            let cur = bot.current.lock().unwrap().take();
            if let (Some(ctx), Some((gid, _))) = (ctx, cur) {
                if let Some(m) = songbird::get(&ctx).await { let _ = tokio::time::timeout(Duration::from_secs(5), m.remove(gid)).await; }
            }
        }
        let r = self.running.lock().unwrap().take();
        if let Some((mgr, task)) = r {
            mgr.shutdown_all().await;
            let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
        }
    }
}

impl Bot {
    fn name_of(&self, id: u64) -> String {
        self.names.lock().unwrap().get(&id).cloned().unwrap_or_else(|| id.to_string())
    }

    fn remember(&self, vs: &VoiceState) {
        if let Some(m) = &vs.member {
            if !m.user.bot { self.names.lock().unwrap().insert(m.user.id.get(), m.display_name().to_string()); }
        }
    }

    /// The voice channel one of the owners is in, if the bot can see it.
    fn owner_channel(&self, ctx: &Context) -> Option<(GuildId, ChannelId)> {
        if !self.follow.load(Ordering::SeqCst) { return None; }
        for o in &self.owners {
            for gid in ctx.cache.guilds() {
                if let Some(g) = ctx.cache.guild(gid) {
                    if let Some(cid) = g.voice_states.get(&UserId::new(*o)).and_then(|v| v.channel_id) { return Some((gid, cid)); }
                }
            }
        }
        None
    }

    fn refresh_people(&self, ctx: &Context) {
        let cur = *self.current.lock().unwrap();
        let mut people = vec![];
        if let Some((gid, cid)) = cur {
            if let Some(g) = ctx.cache.guild(gid) {
                for vs in g.voice_states.values().filter(|v| v.channel_id == Some(cid)) {
                    self.remember(vs);
                    let bot = vs.member.as_ref().map(|m| m.user.bot).unwrap_or(false);
                    if !bot { people.push(Person { id: vs.user_id.get().to_string(), name: self.name_of(vs.user_id.get()) }); }
                }
            }
        }
        people.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        self.sh.update(|s| s.discord.people = people);
    }

    /// Boxed so the retry paths can schedule ollow again (recursive async needs an explicit Send future).
    fn follow<'a>(&'a self, ctx: &'a Context) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(self.follow_inner(ctx))
    }

    async fn follow_inner(&self, ctx: &Context) {
        let _guard = self.joining.lock().await; // one join/leave at a time
        let target = self.owner_channel(ctx);
        let cur = *self.current.lock().unwrap();
        tracing::info!(?target, ?cur, guilds = ctx.cache.guilds().len(), "follow");
        let Some(manager) = songbird::get(ctx).await else { return };
        if target == cur && target.is_some() {
            if manager.get(target.unwrap().0).is_some() { self.refresh_people(ctx); return; }
        }
        if let Some((g, _)) = cur {
            if target.map(|t| t.0) != Some(g) || target.is_none() { let _ = manager.remove(g).await; }
            *self.current.lock().unwrap() = None;
        }
        let Some((gid, cid)) = target else {
            self.sh.update(|s| { s.discord.channel = None; s.discord.guild = None; s.discord.joining = None; s.discord.people.clear(); s.discord.error = None; });
            return;
        };
        // Discord silently ignores a join without these permissions: report instead of timing out.
        let (cname, gname, missing) = {
            let Some(g) = ctx.cache.guild(gid) else { return };
            let me = ctx.cache.current_user().id;
            let ch = g.channels.get(&cid);
            let cname = ch.map(|c| c.name.clone()).unwrap_or_else(|| "voice".into());
            let mut missing = vec![];
            if let (Some(ch), Some(m)) = (ch, g.members.get(&me)) {
                let p = g.user_permissions_in(ch, m);
                if !p.view_channel() { missing.push("View Channel"); }
                if !p.connect() { missing.push("Connect"); }
            }
            (cname, g.name.clone(), missing)
        };
        if !missing.is_empty() {
            let err = format!("Bot needs {} permission on #{cname}", missing.join(" + "));
            self.sh.update(|s| { s.discord.error = Some(err); s.discord.channel = None; s.discord.joining = None; });
            let (me, c) = (self.clone(), ctx.clone());
            tokio::spawn(async move { tokio::time::sleep(Duration::from_secs(15)).await; me.follow(&c).await; });
            return;
        }
        self.sh.update(|s| { s.discord.joining = Some(cname.clone()); s.discord.channel = None; s.discord.error = None; });
        tracing::info!(%gid, %cid, "joining voice");
        // Attach handlers BEFORE joining: Discord announces each person's audio stream (SSRC -> user) right as
        // we connect, and missing that means their audio can't be attributed.
        {
            let call = manager.get_or_insert(gid);
            let mut c = call.lock().await;
            c.remove_all_global_events();
            for ev in [CoreEvent::VoiceTick, CoreEvent::SpeakingStateUpdate, CoreEvent::DriverDisconnect] {
                c.add_global_event(ev.into(), Receiver { bot: self.clone(), at: (gid, cid) });
            }
        }
        match tokio::time::timeout(Duration::from_secs(20), manager.join(gid, cid)).await {
            Ok(Ok(call)) => {
                { let _ = call.lock().await.mute(true).await; }
                *self.current.lock().unwrap() = Some((gid, cid));
                self.sh.update(|s| { s.discord.channel = Some(cname.clone()); s.discord.guild = Some(gname.clone()); s.discord.joining = None; s.discord.error = None; });
                self.refresh_people(ctx);
            }
            Ok(Err(e)) => self.join_failed(ctx, &manager, gid, &cname, e.to_string()).await,
            Err(_) => self.join_failed(ctx, &manager, gid, &cname, "timed out".into()).await,
        }
    }

    async fn join_failed(&self, ctx: &Context, manager: &songbird::Songbird, gid: GuildId, cname: &str, why: String) {
        tracing::warn!(%gid, cname, why, "voice join failed");
        let _ = manager.remove(gid).await;
        self.sh.update(|s| { s.discord.joining = None; s.discord.channel = None; s.discord.error = Some(format!("Could not connect to #{cname} ({why}) - retrying")); });
        let (me, c) = (self.clone(), ctx.clone());
        tokio::spawn(async move { tokio::time::sleep(Duration::from_secs(15)).await; me.follow(&c).await; });
    }
}

#[async_trait]
impl SerenityHandler for Bot {
    async fn ready(&self, ctx: Context, ready: Ready) {
        *self.ctx.lock().unwrap() = Some(ctx.clone());
        let name = ready.user.name.clone();
        self.sh.update(|s| { s.discord.state = "online".into(); s.discord.bot = Some(name); s.discord.error = None; s.discord.detail = None; });
        // guild data (voice states) arrives just after READY
        let me = self.clone();
        tokio::spawn(async move { tokio::time::sleep(Duration::from_secs(2)).await; me.follow(&ctx).await; });
    }

    async fn voice_state_update(&self, ctx: Context, _old: Option<VoiceState>, new: VoiceState) {
        self.remember(&new);
        if self.owners.contains(&new.user_id.get()) {
            self.follow(&ctx).await;
        } else {
            self.refresh_people(&ctx);
        }
    }
}

/// Diagnostics: voice-related gateway events go to logs\\app.log.
struct RawLog;

#[async_trait]
impl serenity::all::RawEventHandler for RawLog {
    async fn raw_event(&self, _ctx: Context, ev: serenity::all::Event) {
        match &ev {
            serenity::all::Event::VoiceServerUpdate(e) => tracing::info!(endpoint = ?e.endpoint, guild = ?e.guild_id, "gateway VOICE_SERVER_UPDATE"),
            serenity::all::Event::VoiceStateUpdate(e) => tracing::info!(user = %e.voice_state.user_id, channel = ?e.voice_state.channel_id, "gateway VOICE_STATE_UPDATE"),
            _ => {}
        }
    }
}

struct Receiver {
    bot: Bot,
    at: (GuildId, ChannelId), // the call these events belong to
}

#[async_trait]
impl VoiceHandler for Receiver {
    async fn act(&self, ev: &EventContext<'_>) -> Option<Event> {
        let b = &self.bot;
        match ev {
            EventContext::SpeakingStateUpdate(sp) => {
                if let Some(u) = sp.user_id { b.ssrc.lock().unwrap().insert(sp.ssrc, u.0); }
            }
            EventContext::VoiceTick(tick) => {
                let map = b.ssrc.lock().unwrap().clone();
                let mut audio = vec![];
                let mut talking = HashSet::new();
                for (ssrc, data) in &tick.speaking {
                    let (Some(uid), Some(pcm)) = (map.get(ssrc), data.decoded_voice.as_ref()) else { continue };
                    if data.packet.is_some() { talking.insert(uid.to_string()); }
                    audio.push((*uid, b.name_of(*uid), pcm.clone()));
                }
                let quiet: Vec<u64> = tick.silent.iter().filter_map(|s| map.get(s).copied()).collect();
                if b.rec.active() {
                    b.cutter.lock().unwrap().reset();
                    for u in b.rec.tick(audio, &quiet) {
                        if b.live { recorder::send_live(&b.http, u); }
                    }
                } else if b.live {
                    // OBS is not recording: still show the live transcript, just keep no tracks
                    let utts = b.cutter.lock().unwrap().tick(audio, &quiet);
                    for u in utts { recorder::send_live(&b.http, u); }
                }
                let mut talking: Vec<String> = talking.into_iter().collect();
                talking.sort();
                let tracks = b.rec.tracks();
                b.sh.update(|s| { s.discord.speaking = talking; s.discord.tracks = tracks; });
            }
            EventContext::DriverDisconnect(_) => {
                {
                    let mut cur = b.current.lock().unwrap();
                    if *cur != Some(self.at) { return None; } // an old call we already left
                    *cur = None;
                }
                b.sh.update(|s| { s.discord.channel = None; s.discord.speaking.clear(); });
                if let Some(ctx) = b.ctx.lock().unwrap().clone() {
                    let me = b.clone();
                    tokio::spawn(async move { tokio::time::sleep(Duration::from_secs(3)).await; me.follow(&ctx).await; });
                }
            }
            _ => {}
        }
        None
    }
}
