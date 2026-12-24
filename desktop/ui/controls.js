"use strict";
// Controls of our own where the system's would look foreign: the select list, and yes/no and text questions.
// The native <select> stays in the page as the value holder, so code keeps using .value, options and onchange.
const icon = name => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("class", "i"); s.setAttribute("aria-hidden", "true");
  s.innerHTML = `<use href="#i-${name}"/>`; return s; };

const selValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
let selCount = 0;
function enhanceSelect(sel) {
  if (sel._btn) return;
  const wrap = document.createElement("span"), btn = document.createElement("button"), text = document.createElement("span");
  wrap.className = "sel" + (sel.classList.contains("grow") ? " grow" : ""); btn.className = "selbtn"; btn.type = "button";
  btn.setAttribute("aria-haspopup", "listbox"); btn.setAttribute("aria-expanded", "false");
  btn.append(text, icon("chevron")); sel._btn = btn; sel._n = ++selCount;
  const label = () => sel.getAttribute("aria-label") || (sel.id && document.querySelector(`label[for="${sel.id}"]`)?.textContent.trim()) || "";
  const paint = () => {
    const o = sel.options[sel.selectedIndex], t = o ? o.textContent : "";
    if (text.textContent !== t) text.textContent = t;
    btn.disabled = sel.disabled; wrap.hidden = sel.hidden; btn.title = t; btn.setAttribute("aria-label", `${label()}: ${t}`);
  };
  sel.before(wrap); wrap.append(btn, sel);
  Object.defineProperty(sel, "value", { configurable: true, get() { return selValue.get.call(this); }, set(v) { selValue.set.call(this, v); paint(); } });
  new MutationObserver(paint).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
  sel.addEventListener("change", paint);
  sel.addEventListener("click", () => btn.focus());   // its <label> was clicked
  btn.onclick = e => { e.preventDefault(); POP?.sel === sel ? closePop() : openPop(sel); };
  btn.onkeydown = e => { if (POP) return; if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); openPop(sel); } };
  paint();
}

let POP = null;
function closePop() { if (!POP) return; const { sel, box } = POP; POP = null; box.remove(); sel._btn.setAttribute("aria-expanded", "false"); sel._btn.removeAttribute("aria-activedescendant"); }
function openPop(sel) {
  closePop(); if (sel.disabled || !sel.options.length) return;
  const box = document.createElement("div"), list = document.createElement("div"); box.className = "pop"; list.className = "poplist";
  list.setAttribute("role", "listbox"); list.id = "pop" + sel._n; sel._btn.setAttribute("aria-controls", list.id);
  let find = null;
  if (sel.options.length > 12) { const f = document.createElement("div"); f.className = "popfind"; find = document.createElement("input"); find.type = "text"; find.placeholder = "Search"; find.setAttribute("aria-label", "Search the list"); f.append(find); box.append(f); }
  box.append(list);
  const p = POP = { sel, box, items: [], at: -1 };
  const draw = q => {
    list.innerHTML = ""; p.items = []; let group = null;
    for (const o of sel.options) {
      if (o.hidden || (q && !o.textContent.toLowerCase().includes(q))) continue;
      const g = o.parentElement.tagName === "OPTGROUP" ? o.parentElement.label : null;
      if (g && g !== group) { const h = document.createElement("div"); h.className = "popgrp"; h.textContent = g; list.append(h); }
      group = g;
      const r = document.createElement("div"), t = document.createElement("span"); r.className = "popopt"; r.setAttribute("role", "option"); r.id = `${list.id}-${p.items.length}`;
      t.textContent = o.textContent; r.append(t);
      if (o.dataset.hint) { const s = document.createElement("small"); s.textContent = o.dataset.hint; r.append(s); }
      const on = o.selected; r.setAttribute("aria-selected", on); if (on) r.append(icon("check"));
      const i = p.items.length; r.onmousemove = () => { if (p.at !== i) move(i, false); }; r.onclick = () => pick(o);
      p.items.push({ r, o }); list.append(r);
    }
    if (!p.items.length) { const n = document.createElement("div"); n.className = "popnone"; n.textContent = "Nothing found"; list.append(n); }
    move(Math.max(0, p.items.findIndex(x => x.o.selected)), true);
  };
  const move = (i, scroll) => {
    if (!p.items.length) { p.at = -1; return; }
    p.items[p.at]?.r.classList.remove("at"); p.at = Math.min(p.items.length - 1, Math.max(0, i));
    const r = p.items[p.at].r; r.classList.add("at"); (find || sel._btn).setAttribute("aria-activedescendant", r.id);
    if (scroll) r.scrollIntoView({ block: "nearest" });
  };
  const pick = o => { closePop(); sel._btn.focus(); if (o.selected) return; sel.value = o.value; sel.dispatchEvent(new Event("change", { bubbles: true })); };
  p.key = e => {
    const n = { ArrowDown: p.at + 1, ArrowUp: p.at - 1, PageDown: p.at + 8, PageUp: p.at - 8, ...(find ? {} : { Home: 0, End: p.items.length - 1 }) }[e.key];
    if (n !== undefined) { e.preventDefault(); move(n, true); }
    else if (e.key === "Enter" || (e.key === " " && !find)) { e.preventDefault(); if (p.items[p.at]) pick(p.items[p.at].o); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePop(); sel._btn.focus(); }
    else if (e.key === "Tab") closePop();
    else if (!find && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {   // type to jump
      clearTimeout(p.t); p.typed = (p.typed || "") + e.key.toLowerCase(); p.t = setTimeout(() => p.typed = "", 700);
      const i = p.items.findIndex(x => x.o.textContent.toLowerCase().startsWith(p.typed)); if (i >= 0) move(i, true);
    }
  };
  // in a dialog, only what is inside it can be used
  (sel.closest("dialog") || document.body).append(box); draw("");
  const b = sel._btn.getBoundingClientRect(); p.top = b.top; box.style.minWidth = b.width + "px"; box.style.maxWidth = Math.max(b.width, 380) + "px";
  const w = box.offsetWidth, h = box.offsetHeight, up = b.bottom + 4 + h > innerHeight - 8 && b.top > innerHeight - b.bottom;
  box.style.left = Math.max(8, Math.min(b.left, innerWidth - w - 8)) + "px"; box.style.setProperty("--from", up ? "4px" : "-4px"); box.style.transformOrigin = up ? "bottom" : "top";
  if (up) box.style.bottom = innerHeight - b.top + 4 + "px"; else box.style.top = b.bottom + 4 + "px";
  box.style.maxHeight = Math.min(360, (up ? b.top : innerHeight - b.bottom) - 14) + "px";
  move(p.at, true); sel._btn.setAttribute("aria-expanded", "true");
  if (find) { find.oninput = () => draw(find.value.trim().toLowerCase()); find.focus(); }
}
document.addEventListener("keydown", e => POP?.key(e), true);
document.addEventListener("pointerdown", e => { if (POP && !POP.box.contains(e.target) && !POP.sel._btn.contains(e.target)) closePop(); }, true);
// the page moved under the list: close it (a scroll that ends as it opens leaves the button where it was)
document.addEventListener("scroll", e => { if (POP && !POP.box.contains(e.target) && Math.abs(POP.sel._btn.getBoundingClientRect().top - POP.top) > 1) closePop(); }, true);
addEventListener("resize", closePop); addEventListener("blur", closePop);
document.querySelectorAll("select").forEach(enhanceSelect);
new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType !== 1) return; if (n.tagName === "SELECT") enhanceSelect(n); else n.querySelectorAll("select").forEach(enhanceSelect); })))
  .observe(document.body, { childList: true, subtree: true });

// ---------------- questions ----------------
// confirmBox("Delete it?", "Delete") -> true/false; textBox("Name", "Untitled") -> text or null
function dialogBox({ title, text, yes, danger, input }) {
  const d = document.getElementById("dlg"), i = document.getElementById("dlgInput"), y = document.getElementById("dlgYes");
  document.getElementById("dlgTitle").textContent = title; const t = document.getElementById("dlgText"); t.textContent = text || ""; t.hidden = !text;
  y.textContent = yes; y.className = danger ? "danger" : "primary"; i.hidden = input === undefined; i.value = input || "";
  d.returnValue = ""; d.showModal(); if (input !== undefined) { i.focus(); i.select(); } else y.focus();
  return new Promise(done => d.addEventListener("close", () => done(d.returnValue === "yes" ? (input === undefined ? true : i.value.trim() || null) : input === undefined ? false : null), { once: true }));
}
const confirmBox = (title, text, yes, danger) => dialogBox({ title, text, yes, danger });
const textBox = (title, value) => dialogBox({ title, yes: "Save", input: value });
document.getElementById("dlgInput").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); document.getElementById("dlgYes").click(); } };
