"use strict";
// AI page: providers (keys, base URL, models, test), default, max tokens, saved actions.
let AI = null;                 // /ai/settings
const aiModels = {};           // provider -> [{id, name, context}]
async function loadAI() {
  try { AI = await api("/ai/settings"); } catch { return; }
  renderProviders(); renderDefault(); renderActionEditor();
  $("#aiMax").value = AI.max_tokens;
  $$("select.aipick, #aiPick, #askPick, #stAi").forEach(s => fillAiPick(s));
  if (V) renderActions();
}
/// "Default (…)" + each configured provider's chosen model. Value = "provider|model" ("" = default).
function fillAiPick(sel) {
  if (!AI) return;
  const cur = sel.value; sel.innerHTML = "";
  const ready = AI.catalog.filter(p => p.has_key || (p.id === "custom" && AI.providers.custom.model));
  const d = AI.default || {};
  const label = p => AI.catalog.find(c => c.id === p)?.label.replace(/ \(.*/, "") || p;
  if (!ready.length) { sel.append(new Option("No AI set up - open the AI page", "")); sel.disabled = true; return; }
  sel.disabled = false;
  sel.append(new Option(d.provider ? `Default · ${label(d.provider)} · ${d.model}` : "Default", ""));
  ready.forEach(p => {
    const mm = AI.providers[p.id].model;
    if (mm && !(p.id === d.provider && mm === d.model)) sel.append(new Option(`${label(p.id)} · ${mm}`, `${p.id}|${mm}`));
  });
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}
function renderProviders() {
  const box = $("#aiProviders"); box.innerHTML = "";
  AI.catalog.forEach(p => {
    const pr = AI.providers[p.id];
    const c = el("div", "card prov" + (p.has_key ? " ready" : ""));
    c.innerHTML = `<div class="head"><h2>${esc(p.label)}</h2><span class="pstate"></span></div>
      <div class="grid">
        <label class="field"><span class="fl">${p.needs_key ? "API key" : "API key (optional)"} ${p.key_url ? `<a href="#" class="keylink">Get a key ↗</a>` : ""}</span><input type="password" class="key" autocomplete="off" placeholder="${p.has_key ? esc(p.key_hint) + " (saved - type to replace)" : "Paste key"}"></label>
        <label class="field">Model<select class="model"></select></label>
        <label class="field urlf" ${["custom", "openrouter", "openai"].includes(p.id) ? "" : "hidden"}>Base URL<input class="url" value="${esc(pr.base_url)}"></label>
      </div>
      <div class="row"><button class="test">Test &amp; load models</button><button class="mkdef">Make default</button>${p.has_key ? '<button class="ghost rmkey">Remove key</button>' : ""}<span class="meta out"></span></div>`;
    const ms = $(".model", c);
    const fill = () => { ms.innerHTML = ""; const list = aiModels[p.id] || [];
      if (pr.model && !list.some(m => m.id === pr.model)) ms.append(new Option(pr.model, pr.model));
      if (!list.length && !pr.model) ms.append(new Option("Click Test to load models", ""));
      list.forEach(m => ms.append(new Option(m.name !== m.id ? `${m.name} (${m.id})` : m.id + (m.context ? `  ·  ${Math.round(m.context / 1000)}k context` : ""), m.id)));
      ms.value = pr.model || ""; };
    fill();
    $(".pstate", c).textContent = p.has_key ? "✓ key saved" : p.needs_key ? "no key" : "";
    $(".pstate", c).className = "pstate " + (p.has_key ? "ok" : "");
    if (p.key_url) $(".keylink", c).onclick = e => { e.preventDefault(); openUrl(p.key_url); };
    ms.onchange = () => saveAI({ providers: { [p.id]: { model: ms.value } } }, true);
    $(".url", c).onchange = () => saveAI({ providers: { [p.id]: { base_url: $(".url", c).value.trim() } } }, true);
    $(".test", c).onclick = async () => {
      const k = $(".key", c).value.trim(), b = $(".test", c), out = $(".out", c);
      if (k) await saveAI({ keys: { [p.id]: k }, providers: { [p.id]: { base_url: $(".url", c).value.trim() } } }, true);
      busy(b, true, "Testing…"); out.textContent = ""; out.className = "meta out";
      try {
        const r = await api("/ai/test", { provider: p.id, model: ms.value || null });
        if (r.ok) {
          aiModels[p.id] = r.models; fill();
          out.textContent = `✓ Works · ${r.models.length} models` + (r.reply ? ` · ${r.model_used} replied "${r.reply}"` : " · pick a model and Test again to try it");
          out.className = "meta out ok";
          if (!ms.value && r.models[0]) { ms.value = r.models[0].id; await saveAI({ providers: { [p.id]: { model: ms.value } } }, true); }
        } else { out.textContent = "✕ " + r.error; out.className = "meta out err"; }
      } catch (e) { out.textContent = "✕ " + e.message; out.className = "meta out err"; }
      busy(b, false);
    };
    $(".mkdef", c).onclick = async () => {
      if (!ms.value) return toast("Pick a model first (click Test to load the list)");
      await saveAI({ default: { provider: p.id, model: ms.value } }); toast(`Default: ${p.label} · ${ms.value}`);
    };
    const rm = $(".rmkey", c); if (rm) rm.onclick = async () => { if (confirm(`Remove the ${p.label} key from this computer?`)) await saveAI({ keys: { [p.id]: "" } }); };
    box.append(c);
  });
}
function renderDefault() {
  const ps = $("#aiDefProv"), mm = $("#aiDefModel"), d = AI.default || {};
  ps.innerHTML = ""; ps.append(new Option("— choose —", ""));
  AI.catalog.forEach(p => ps.append(new Option(p.label + (p.has_key || p.id === "custom" ? "" : " (no key)"), p.id)));
  ps.value = d.provider || "";
  const fillM = () => { mm.innerHTML = ""; const pid = ps.value; if (!pid) return;
    const list = aiModels[pid] || [], chosen = pid === d.provider ? d.model : AI.providers[pid].model;
    if (chosen && !list.some(m => m.id === chosen)) mm.append(new Option(chosen, chosen));
    list.forEach(m => mm.append(new Option(m.id, m.id))); mm.value = chosen || ""; };
  fillM();
  ps.onchange = () => { fillM(); if (mm.value) saveAI({ default: { provider: ps.value, model: mm.value } }); };
  mm.onchange = () => saveAI({ default: { provider: ps.value, model: mm.value } });
}
$("#aiMax").onchange = () => saveAI({ max_tokens: +$("#aiMax").value || 16000 }, true);
async function saveAI(patch, quiet) {
  try { AI = await api("/ai/settings", patch); if (!quiet) { renderProviders(); renderDefault(); }
    $$("#aiPick, #askPick, #stAi").forEach(s => fillAiPick(s)); if (V) renderActions(); }
  catch (e) { toast("Could not save: " + e.message, 4000); }
}
function openUrl(u) { invoke("open_url", { url: u }).catch(() => { navigator.clipboard?.writeText(u); toast("Link copied: " + u, 4000); }); }

// ---------------- saved actions ----------------
function renderActionEditor() {
  const box = $("#aiActionList"); box.innerHTML = "";
  if (!AI.actions.length) box.append(el("div", "meta", "No actions yet. Example: name \"Study notes\", prompt \"Make study notes for {my_name} with a part per topic, the teacher's examples, and a homework list at the end.\""));
  AI.actions.forEach((a, i) => {
    const r = el("div", "actionrow");
    const n = el("input", "aname"); n.value = a.name; n.placeholder = "Button name";
    const p = el("textarea", "aprompt"); p.value = a.prompt; p.rows = 3; p.placeholder = "What should the AI do with the transcript?";
    const x = el("button", "ghost", "Delete"); x.onclick = () => { AI.actions.splice(i, 1); renderActionEditor(); $("#aiMsg").textContent = "Unsaved"; };
    n.oninput = () => { a.name = n.value; $("#aiMsg").textContent = "Unsaved"; }; p.oninput = () => { a.prompt = p.value; $("#aiMsg").textContent = "Unsaved"; };
    r.append(n, p, x); box.append(r);
  });
}
$("#aiAddAction").onclick = () => { AI.actions.push({ name: "", prompt: "" }); renderActionEditor(); $$(".aname").pop()?.focus(); };
$("#aiSave").onclick = async () => {
  const bad = AI.actions.filter(a => !a.name.trim() || !a.prompt.trim());
  if (bad.length && !confirm("Actions without a name or prompt will be dropped. Save anyway?")) return;
  await saveAI({ actions: AI.actions }, true); renderActionEditor(); $("#aiMsg").textContent = "Saved ✓"; setTimeout(() => $("#aiMsg").textContent = "", 2000);
};
on("page:ai", loadAI);
on("engine-open", loadAI);
