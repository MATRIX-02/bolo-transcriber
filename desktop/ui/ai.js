"use strict";
// Settings → AI, and the AI choices elsewhere: providers (keys, base URL, models, test), default, max tokens, saved actions.
let AI = null;                 // /ai/settings
const aiModels = {};           // provider -> [{id, name, context}]
async function loadAI() {
  try { AI = await api("/ai/settings"); } catch { return; }
  renderProviders(); renderDefault(); renderActionEditor();
  $("#aiMax").value = AI.max_tokens;
  $$("#aiPick, #stAi").forEach(s => fillAiPick(s));
  if (V) { renderActions(); renderChat(); } emit("ai");
}
/// "Default (…)" + each configured provider's chosen model. Value = "provider|model" ("" = default).
function fillAiPick(sel) {
  if (!AI) return;
  const cur = sel.value; sel.innerHTML = "";
  const ready = AI.catalog.filter(p => p.has_key || (p.id === "custom" && AI.providers.custom.model));
  const d = AI.default || {};
  const label = p => AI.catalog.find(c => c.id === p)?.label.replace(/ \(.*/, "") || p;
  if (!ready.length) { sel.append(new Option("No AI set up yet", "")); sel.disabled = true; return; }
  sel.disabled = false;
  sel.append(new Option(d.provider ? `${label(d.provider)}, ${d.model}` : "Default", ""));
  ready.forEach(p => {
    const mm = AI.providers[p.id].model;
    if (mm && !(p.id === d.provider && mm === d.model)) sel.append(new Option(`${label(p.id)}, ${mm}`, `${p.id}|${mm}`));
  });
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}
const aiReady = () => !!AI?.default?.provider || !!AI?.catalog.some(p => p.has_key || (p.id === "custom" && AI.providers.custom.model));
function renderProviders() {
  const box = $("#aiProviders"), open = $$("details[open]", box).map(d => d.dataset.id); box.innerHTML = "";
  AI.catalog.forEach(p => {
    const pr = AI.providers[p.id], c = el("details", "panel prov"); c.dataset.id = p.id; c.open = open.includes(p.id);
    c.innerHTML = `<summary>${esc(p.label)}<span class="meta ${p.has_key ? "ok" : ""}">${p.has_key ? "Key saved" : p.needs_key ? "" : "No key needed"}</span></summary><div class="opts">
      <div class="opt"><div><label>API key</label><p class="kp"></p></div><input type="password" class="key" autocomplete="off" aria-label="${esc(p.label)} API key" placeholder="${p.has_key ? "Saved. Paste to replace" : "Paste the key"}"></div>
      ${["custom", "openrouter", "openai"].includes(p.id) ? `<div class="opt"><div><label>Address</label></div><input type="text" class="url" aria-label="${esc(p.label)} address" value="${esc(pr.base_url)}"></div>` : ""}
      <div class="opt"><div><label>Model</label></div><select class="model" aria-label="${esc(p.label)} model"></select></div></div>
      <div class="formend"><span class="meta out"></span>${p.has_key ? '<button class="ghost rmkey">Remove key</button>' : ""}<button class="test">Test</button><button class="mkdef">Use as default</button></div>`;
    $("summary", c).append(icon("next"));
    if (p.key_url) $(".kp", c).append(linkTo("Get a key", () => openUrl(p.key_url))); else $(".kp", c).textContent = p.needs_key ? "" : "Only if yours asks for one";
    const ms = $(".model", c), url = $(".url", c), out = $(".out", c), isDef = AI.default?.provider === p.id;
    $(".mkdef", c).hidden = isDef && AI.default.model === pr.model;
    const fill = () => { ms.innerHTML = ""; const list = aiModels[p.id] || [];
      if (pr.model && !list.some(m => m.id === pr.model)) ms.append(new Option(pr.model, pr.model));
      if (!list.length && !pr.model) ms.append(new Option("Press Test to load them", ""));
      list.forEach(m => { const o = new Option(m.name || m.id, m.id); const h = [m.name !== m.id && m.id, m.context && `${Math.round(m.context / 1000)}k context`].filter(Boolean).join(" · "); if (h) o.dataset.hint = h; ms.append(o); });
      ms.value = pr.model || ""; };
    fill();
    ms.onchange = () => { pr.model = ms.value; $(".mkdef", c).hidden = false; saveAI({ providers: { [p.id]: { model: ms.value } } }, true); };
    if (url) url.onchange = () => saveAI({ providers: { [p.id]: { base_url: url.value.trim() } } }, true);
    $(".test", c).onclick = async () => {
      const k = $(".key", c).value.trim(), b = $(".test", c);
      if (k) await saveAI({ keys: { [p.id]: k }, ...(url ? { providers: { [p.id]: { base_url: url.value.trim() } } } : {}) }, true);
      busy(b, true, "Testing…"); out.textContent = ""; out.className = "meta out";
      try {
        const r = await api("/ai/test", { provider: p.id, model: ms.value || null });
        if (r.ok) {
          aiModels[p.id] = r.models; fill(); out.textContent = `Works, ${r.models.length} models`; out.className = "meta out ok"; $("summary .meta", c).textContent = k || p.has_key ? "Key saved" : "Works"; $("summary .meta", c).classList.add("ok");
          if (!ms.value && r.models[0]) { ms.value = pr.model = r.models[0].id; await saveAI({ providers: { [p.id]: { model: ms.value } } }, true); }
          if (!AI.default?.provider && ms.value) { await saveAI({ default: { provider: p.id, model: ms.value } }, true); renderDefault(); $(".mkdef", c).hidden = true; }
        } else { out.textContent = r.error; out.className = "meta out err"; }
      } catch (e) { out.textContent = e.message; out.className = "meta out err"; }
      busy(b, false);
    };
    $(".key", c).onchange = () => $(".test", c).click();
    $(".mkdef", c).onclick = async () => { if (!ms.value) return toast("Press Test first, then pick a model"); await saveAI({ default: { provider: p.id, model: ms.value } }); };
    const rm = $(".rmkey", c); if (rm) rm.onclick = async () => { if (await confirmBox(`Remove the ${p.label} key?`, "It is deleted from this computer.", "Remove", true)) await saveAI({ keys: { [p.id]: "" } }); };
    box.append(c);
  });
}
function renderDefault() {
  const ps = $("#aiDefProv"), mm = $("#aiDefModel"), d = AI.default || {};
  ps.innerHTML = ""; ps.append(new Option("Not chosen", ""));
  AI.catalog.forEach(p => ps.append(new Option(p.label + (p.has_key || p.id === "custom" ? "" : " (no key yet)"), p.id)));
  ps.value = d.provider || "";
  const fillM = () => { mm.innerHTML = ""; const pid = ps.value; mm.disabled = !pid; if (!pid) return mm.append(new Option("Choose a provider first", ""));
    const list = aiModels[pid] || [], chosen = pid === d.provider ? d.model : AI.providers[pid].model;
    if (chosen && !list.some(m => m.id === chosen)) mm.append(new Option(chosen, chosen));
    list.forEach(m => mm.append(new Option(m.id, m.id))); mm.value = chosen || ""; if (!mm.options.length) { mm.append(new Option("Press Test on the provider below", "")); mm.disabled = true; } };
  fillM();
  ps.onchange = () => { fillM(); if (mm.value) saveAI({ default: { provider: ps.value, model: mm.value } }); };
  mm.onchange = () => saveAI({ default: { provider: ps.value, model: mm.value } });
}
$("#aiMax").onchange = () => saveAI({ max_tokens: +$("#aiMax").value || 16000 }, true);
async function saveAI(patch, quiet) {
  try { AI = await api("/ai/settings", patch); if (!quiet) { renderProviders(); renderDefault(); }
    $$("#aiPick, #stAi").forEach(s => fillAiPick(s)); if (V) renderActions(); saved(); emit("ai"); }
  catch (e) { saved(e); }
}
function openUrl(u) { invoke("open_url", { url: u }).catch(() => { navigator.clipboard?.writeText(u); toast("Link copied: " + u, 4000); }); }

// ---------------- one-click prompts ----------------
function renderActionEditor() {
  const box = $("#aiActionList"); box.innerHTML = "";
  if (!AI.actions.length) box.append(el("p", "hint", "None yet. For example \"Study notes\": make study notes with a part per topic, the teacher's examples, and a homework list at the end."));
  AI.actions.forEach((a, i) => {
    const r = el("div", "actionrow"), n = el("input"), p = el("textarea"), x = el("button", "iconbtn"); n.type = "text"; n.value = a.name; n.placeholder = "Name on the button"; n.className = "aname";
    p.value = a.prompt; p.rows = 3; p.placeholder = "What should the AI do with the transcript?"; x.append(icon("trash")); x.setAttribute("aria-label", "Delete this prompt");
    const save = () => { a.name = n.value; a.prompt = p.value; saveActions(); }; n.onchange = p.onchange = save;
    x.onclick = async () => { if ((a.name || a.prompt) && !await confirmBox(`Delete "${a.name || "this prompt"}"?`, "", "Delete", true)) return; AI.actions.splice(i, 1); renderActionEditor(); saveActions(); };
    r.append(n, x, p); box.append(r);
  });
}
async function saveActions() {   // unfinished ones stay on the page and are saved once they are complete
  const all = AI.actions, whole = all.filter(a => a.name.trim() && a.prompt.trim()); await saveAI({ actions: whole }, true); if (whole.length < all.length) AI.actions = all;
}
$("#aiAddAction").onclick = () => { AI.actions.push({ name: "", prompt: "" }); renderActionEditor(); $$(".aname").pop()?.focus(); };
on("stab:ai", loadAI);
on("engine-open", loadAI);
