"use strict";
// Meetings · Discord: start/end the OBS + bot session, live transcript, setup.
on("status", s => {
  const o = s.obs || {}, d = s.discord || {};
  const ses = !!s.session, own = ses ? o.state === "builtin" : builtin(), where = own ? "below" : "in OBS";
  $("#sesBody").hidden = !ses;
  label($("#sesBtn"), ses ? "End session" : "Start session");
  $("#sesBtn").className = ses ? "big danger" : "primary big";
  $("#sesTitle").textContent = !ses ? "No session" : o.recording ? `● Recording ${clock(o.elapsed)}` : d.channel ? `Ready in #${d.channel}` : "Session running";
  $("#sesSub").textContent = !ses ? `Start a session to connect ${own ? "" : "OBS and "}the Discord bot. Nothing ${own ? "is shared or recorded" : "connects"} until you do.`
    : o.recording ? `Capturing ${d.tracks || 0} speaker track(s). Stop recording ${where} to transcribe.`
    : d.paused ? "The bot is set to stay out of voice - click Rejoin on the Discord card to let it follow you."
    : d.channel ? "Live transcript is on. To also save each person's audio and get the full transcript, start recording " + where + (own || o.state === "connected" ? "." : " (OBS isn't connected yet).")
    : "Join a voice channel in Discord - the bot follows you and the live transcript starts." + (own ? " Press Record below to save the recording." : " OBS is only needed to save the recording.");
  $("#hObs").closest(".card").hidden = own; $("#hObs").closest(".cards3").classList.toggle("two", own);
  if (!ses) return;
  const hv = (id, text, cls, sub) => { const v = $("#" + id); v.textContent = text; v.className = "v " + (cls || ""); $("#" + id + "Sub").textContent = sub || ""; };
  hv("hObs", o.recording ? (o.paused ? "Paused" : "● Recording") : o.state === "connected" ? "Connected" : o.state === "connecting" ? "Connecting…" : "Not connected",
     o.recording ? "rec" : o.state === "connected" ? "ok" : "bad",
     o.recording ? clock(o.elapsed) : o.state === "connected" ? "Waiting for you to start recording" : (o.error ? o.error + " - only needed to save the recording" : "Optional - only needed to save the recording"));
  const tg = $("#dToggle");
  tg.hidden = !(d.state === "online" || d.paused);
  tg.textContent = d.paused ? "Rejoin" : "Leave voice";
  tg.className = "mini " + (d.paused ? "on" : "off");
  tg.title = d.paused ? "Let the bot follow you into voice channels again" : "Bot leaves voice and stops following you, but the session stays on";
  if (d.paused) hv("hDiscord", "Left voice", "", "The bot won't join. OBS recordings get no per-person names.");
  else hv("hDiscord", d.channel ? "#" + d.channel : d.joining ? "Joining…" : d.state === "online" ? "Not in voice" : "Logging in…",
    d.channel ? "ok" : "bad",
    d.error ? "⚠ " + d.error : d.channel ? `${d.people.length} ${d.people.length === 1 ? "person" : "people"}${d.guild ? " · " + d.guild : ""}`
      : d.state === "online" ? `${d.bot || "Bot"} is online - join a voice channel, it follows you` : (d.detail || ""));
  hv("hTracks", o.recording ? String(d.tracks || 0) : "—", o.recording && d.tracks ? "ok" : "", o.recording ? "one audio file per person" : "starts with the recording");
  const note = $("#agentNote");
  note.hidden = !(o.recording && !d.channel && !d.paused);
  note.textContent = "Recording, but the bot is not in your voice channel - nobody is being captured.";
  renderPeople(d, o);
});
$("#sesBtn").onclick = async () => {
  const b = $("#sesBtn");
  if (status.session) {
    if (status.obs?.recording && !confirm(status.obs.state === "builtin" ? "This stops the recording and saves it. End the session?" : "OBS is still recording. Ending the session stops capturing per-person audio (what's recorded so far is kept). End it?")) return;
    busy(b, true, "Ending…"); await invoke("meeting_stop").catch(e => toast(String(e), 4000)); busy(b, false);
  } else {
    if (!SETTINGS.bot_token || !(SETTINGS.owner_ids || []).length) { $("#discordSetup").open = true; toast("Fill in Setup first: bot token and your Discord user ID", 4000); return; }
    busy(b, true, "Starting…"); await invoke("meeting_start").catch(e => toast(String(e), 4000)); busy(b, false);
  }
};
$("#dToggle").onclick = async () => {
  const on = !!status.discord?.paused;
  if (!on && status.obs?.recording && !confirm("A recording is running. Leaving voice stops capturing per-person audio for the rest of this recording. Leave?")) return;
  await invoke("set_discord_connected", { on });
};
function renderPeople(d, o) {
  const box = $("#people"); box.innerHTML = "";
  (d.people || []).forEach(p => { const e = el("div", "person" + ((d.speaking || []).includes(p.id) ? " talking" : ""));
    e.style.setProperty("--c", color(p.name)); e.append(el("i"), el("span", null, p.name)); box.append(e); });
  $("#liveMeta").textContent = o.recording ? `Recording ${clock(o.elapsed)}${d.channel ? " · #" + d.channel : ""}` : d.channel ? "Live - not recording" : "";
}
let liveCount = 0;
on("live", ev => {
  if (ev.source && ev.source !== "discord") return;
  const box = $("#liveLines"); if (!liveCount) box.innerHTML = ""; liveCount++;
  const scroller = box.parentElement, stick = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8;
  const last = box.lastElementChild, cont = last && last._spk === ev.speaker;
  const r = el("div", "lline" + (cont ? " cont" : "")); r._spk = ev.speaker; r.append(el("span", "t", clock(ev.start)), chip(ev.speaker), el("span", null, ev.text)); box.append(r);
  if (stick) scroller.scrollTop = scroller.scrollHeight;
  if (page !== "discord") $("#liveBadge").hidden = false;
});
on("page:discord", () => { $("#liveBadge").hidden = true; fillDiscordSetup(); });

// ---------------- setup ----------------
const S = id => $("#s_" + id);
function fillDiscordSetup() {
  const a = SETTINGS.agent || {}, as = a.settings || {};
  S("bot_token").value = SETTINGS.bot_token || ""; S("owner_ids").value = (SETTINGS.owner_ids || []).join(", ");
  S("obs_host").value = a.obs_host || "localhost"; S("obs_port").value = a.obs_port || 4455; S("obs_password").value = SETTINGS.obs_password || "";
  fillModels(S("a_model"), as.model || MODELS?.default); fillLangs(S("a_language"), as.language || "");
  S("a_auto").checked = a.auto_transcribe !== false; S("keep_tracks").checked = a.keep_tracks !== false;
  $("#m_discord_autostart").checked = !!MODULES.discord?.autostart;
  if (!SETTINGS.bot_token || !(SETTINGS.owner_ids || []).length) $("#discordSetup").open = true;
}
$("#dSetSave").onclick = async () => {
  const a = SETTINGS.agent || {};
  const out = { ...SETTINGS, bot_token: S("bot_token").value.trim(), owner_ids: S("owner_ids").value.split(/[\s,]+/).filter(Boolean),
    obs_password: S("obs_password").value,
    agent: { ...a, auto_transcribe: S("a_auto").checked, keep_tracks: S("keep_tracks").checked,
      obs_host: S("obs_host").value.trim() || "localhost", obs_port: +S("obs_port").value || 4455,
      settings: { ...(a.settings || {}), model: S("a_model").value, language: S("a_language").value } } };
  delete out.agent.settings.summarize;
  try {
    await invoke("save_settings", { settings: out }); SETTINGS = out;
    await setModule("discord", { autostart: $("#m_discord_autostart").checked });
    $("#dSetMsg").textContent = "Saved ✓" + (status.session ? " - reconnecting" : ""); setTimeout(() => $("#dSetMsg").textContent = "", 2500);
  } catch (e) { $("#dSetMsg").textContent = "Save failed: " + e; }
};
