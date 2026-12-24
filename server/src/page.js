// The app's page, as one string so that Cloudflare and Node both load it without a build step.
// Everything that comes from notes is put in as text, never as HTML. NONCE is replaced for each visit.
export default String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Second brain</title>
<script nonce="NONCE" src="https://telegram.org/js/telegram-web-app.js"></script>
<style nonce="NONCE">
/* Colours come from Telegram, so the page follows the owner's theme. The rest is for a plain browser. */
:root {
  --bg: var(--tg-theme-bg-color, #ffffff);
  --text: var(--tg-theme-text-color, #14171a);
  --quiet: var(--tg-theme-subtitle-text-color, var(--tg-theme-hint-color, #6b7680));
  --link: var(--tg-theme-link-color, #1f78c1);
  --fill: var(--tg-theme-secondary-bg-color, #eff2f5);
  --bar: var(--tg-theme-bottom-bar-bg-color, var(--fill));
  --button: var(--tg-theme-button-color, #2481cc);
  --on-button: var(--tg-theme-button-text-color, #ffffff);
  --danger: var(--tg-theme-destructive-text-color, #cc2929);
  --line: var(--tg-theme-section-separator-color, rgba(128, 140, 150, .28));
  --edge: rgba(128, 140, 150, .4); /* around fields, also where the bar has the colour of the page */
  --press: rgba(128, 140, 150, .16);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--tg-theme-bg-color, #17212b);
    --text: var(--tg-theme-text-color, #f5f5f5);
    --quiet: var(--tg-theme-subtitle-text-color, var(--tg-theme-hint-color, #8fa1b0));
    --link: var(--tg-theme-link-color, #6ab3f3);
    --fill: var(--tg-theme-secondary-bg-color, #232e3c);
    --button: var(--tg-theme-button-color, #2f7fc4);
    --danger: var(--tg-theme-destructive-text-color, #f27b7b);
  }
}
/* Telegram's grey is faint on some themes. Mixing it from the text colour keeps small print readable. */
@supports (color: color-mix(in srgb, red, blue)) {
  :root { --quiet: color-mix(in srgb, var(--text) 66%, var(--bg)); }
}
* { box-sizing: border-box; margin: 0; }
[hidden] { display: none !important; }
html, body { height: 100%; overflow: hidden; overscroll-behavior: none; }
/* Line height leaves room for the marks above and below Hindi letters. */
body { background: var(--bg); color: var(--text); -webkit-text-size-adjust: 100%;
  font: 16px/1.5 system-ui, -apple-system, Roboto, "Noto Sans", "Noto Sans Devanagari", "Nirmala UI", sans-serif;
  -webkit-tap-highlight-color: transparent; }
button, input, select, textarea { font: inherit; color: inherit; }
button { border: 0; background: none; cursor: pointer; touch-action: manipulation; }
:focus-visible { outline: 2px solid var(--link); outline-offset: -2px; }
#app { height: var(--tg-viewport-height, 100vh); display: flex; flex-direction: column; }
#stage { flex: 1; min-height: 0; }
.screen { height: 100%; overflow-y: auto; -webkit-overflow-scrolling: touch; padding-bottom: 16px; overflow-wrap: anywhere; }

/* Rows look like Telegram's chat list: title and day on one line, two lines of text below. */
h1 { font-size: 21px; line-height: 1.35; font-weight: 700; padding: 14px 16px 2px; }
h2 { font-size: 15px; line-height: 1.4; font-weight: 600; color: var(--link); padding: 18px 16px 4px; }
.count { padding: 10px 16px 6px; color: var(--quiet); font-size: 14px; }
.row { display: block; width: 100%; padding: 10px 16px; text-align: left; border-bottom: 1px solid var(--line); }
button.row:active { background: var(--press); }
.top { display: flex; gap: 12px; align-items: baseline; }
.name { flex: 1; min-width: 0; font-weight: 600; }
button.row .name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.day { flex: none; color: var(--quiet); font-size: 13px; }
.sub { color: var(--quiet); font-size: 15px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.tags { display: flex; flex-wrap: wrap; gap: 0 12px; color: var(--quiet); font-size: 14px; }
/* The mark printed on food packets in India: a dot for veg, a triangle for non-veg. */
.diet::before { content: ""; display: inline-block; width: 12px; height: 12px; margin-right: 5px; vertical-align: -1px;
  border: 1.5px solid; border-radius: 2px; }
.diet.veg::before { color: #1e8e3e; background: radial-gradient(circle, currentColor 2.6px, transparent 3.1px); }
.diet.non-veg::before { color: #a8432c; background: conic-gradient(from 153deg at 50% 18%, currentColor 54deg, transparent 0) center / 7px 7px no-repeat; }
.side { display: flex; border-bottom: 1px solid var(--line); }
.side .row { border: 0; flex: 1; min-width: 0; }
.open { flex: none; display: flex; align-items: center; padding: 0 16px; color: var(--link); text-decoration: none; min-width: 48px; }

/* What ended is shown the way Telegram quotes an earlier message. */
.quote { margin: 6px 0 4px; padding: 5px 10px; border-left: 3px solid var(--danger); border-radius: 4px; background: var(--press); font-size: 15px; }
.quote b { display: block; font-size: 14px; color: var(--danger); font-weight: 600; }
.quote.note { border-color: var(--link); }
.quote.note b { color: var(--link); }

.text { padding: 8px 16px 0; }
.text p, .text h3 { margin-bottom: 8px; }
.text h3 { font-size: 16px; font-weight: 700; margin-top: 12px; }
.text .item { padding-left: 16px; position: relative; margin-bottom: 4px; }
.text .item + p { margin-top: 8px; }
.text .item::before { content: "\2022"; position: absolute; left: 3px; color: var(--quiet); }
a { color: var(--link); }
.lead { padding: 8px 16px 0; font-size: 17px; }
.info { padding: 2px 16px 4px; }
.links { display: flex; flex-wrap: wrap; gap: 8px; padding: 6px 16px; }
.pill { padding: 7px 14px; min-height: 40px; border-radius: 20px; background: var(--fill); color: var(--link); font-size: 15px; text-align: left; text-decoration: none; }
.pair { display: flex; gap: 8px; margin-top: 8px; }

.message { padding: 18vh 32px 0; text-align: center; color: var(--quiet); }
.message b { display: block; color: var(--text); font-size: 18px; margin-bottom: 4px; }
.message .act { margin-top: 16px; flex: none; }
.act { flex: 1; min-height: 46px; padding: 8px 14px; border-radius: 10px; background: var(--fill); color: var(--link); font-weight: 600; }
.act.main { background: var(--button); color: var(--on-button); }
.act.danger { color: var(--danger); }
.act:disabled { opacity: .5; }
.more { display: block; width: calc(100% - 32px); margin: 14px 16px 0; }
.wait { padding: 14px 16px; border-bottom: 1px solid var(--line); }
.wait::before, .wait::after { content: ""; display: block; height: 13px; border-radius: 6px; background: var(--press); width: 58%; }
.wait::after { width: 88%; margin-top: 11px; }
.wait:nth-child(even)::before { width: 40%; }
@media (prefers-reduced-motion: no-preference) {
  .waiting { animation: breathe 1.4s ease-in-out infinite alternate; }
  @keyframes breathe { to { opacity: .45; } }
}

/* All controls sit at the bottom, in reach of the thumb that holds the phone. */
#bottom { flex: none; background: var(--bar); border-top: 1px solid var(--line);
  padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)); }
.filters { display: flex; gap: 8px; overflow-x: auto; padding: 8px 12px 0; scrollbar-width: none; }
.filters::-webkit-scrollbar { display: none; }
.filters select, .filters button { flex: none; height: 40px; max-width: 168px; padding: 0 12px; border: 1px solid var(--edge);
  border-radius: 20px; background: var(--bg); font-size: 15px; text-overflow: ellipsis; }
.filters select { field-sizing: content; appearance: none; -webkit-appearance: none; padding-right: 26px;
  background: linear-gradient(45deg, transparent 50%, currentColor 0) right 14px top 17px / 5px 5px no-repeat,
    linear-gradient(-45deg, transparent 50%, currentColor 0) right 9px top 17px / 5px 5px no-repeat, var(--bg); }
.filters select.on { background-color: var(--button); color: var(--on-button); border-color: transparent; }
.filters option { background: var(--bg); color: var(--text); }
.filters button { color: var(--link); }
.search { padding: 8px 12px; }
.search input { width: 100%; height: 46px; padding: 0 18px; border: 1px solid var(--edge); border-radius: 23px; background: var(--bg); }
input::placeholder, textarea::placeholder { color: var(--quiet); opacity: 1; }
nav { display: flex; }
nav button { flex: 1; min-height: 50px; color: var(--quiet); font-size: 15px; font-weight: 600; }
nav button[aria-current] { color: var(--link); box-shadow: inset 0 2px var(--link); }
.badge { display: inline-block; min-width: 20px; margin-left: 6px; padding: 0 6px; border-radius: 10px; background: var(--button);
  color: var(--on-button); font-size: 13px; line-height: 20px; }
.actions { display: flex; gap: 8px; padding: 8px 12px; }

dialog { width: 100%; max-width: 560px; margin: auto auto 0; padding: 18px 16px; border: 0; border-radius: 16px 16px 0 0;
  background: var(--bg); color: var(--text); padding-bottom: calc(16px + max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px))); }
dialog::backdrop { background: rgba(0, 0, 0, .45); }
dialog h1 { padding: 0 0 6px; font-size: 18px; overflow-wrap: anywhere; }
dialog p { color: var(--quiet); font-size: 15px; }
dialog p.wrong { color: var(--danger); margin-top: 8px; }
dialog textarea { width: 100%; min-height: 112px; margin-top: 10px; padding: 10px 12px; border: 1px solid var(--edge); border-radius: 10px;
  background: var(--fill); resize: none; }
dialog .pair { margin-top: 14px; }
#toast { position: fixed; left: 16px; right: 16px; bottom: 150px; padding: 11px 16px; border-radius: 10px; text-align: center;
  background: var(--text); color: var(--bg); font-size: 15px; pointer-events: none; }
#toast:empty { display: none; }
</style>
</head>
<body>
<div id="app">
  <main id="stage"></main>
  <div id="bottom"></div>
</div>
<div id="toast" role="status"></div>
<noscript>This page needs JavaScript.</noscript>
<script nonce="NONCE">
"use strict";
const tg = window.Telegram && window.Telegram.WebApp;
const can = (version) => Boolean(tg && tg.isVersionAtLeast(version));
const $ = (id) => document.getElementById(id);

// Builds an element. Words from notes only ever become text.
function el(tag, props, ...kids) {
  const [name, ...classes] = tag.split(".");
  const node = document.createElement(name || "div");
  if (classes.length) node.className = classes.join(" ");
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith("aria-") || key === "role") node.setAttribute(key, value); else node[key] = value;
  }
  node.append(...kids.flat().filter((kid) => kid || kid === 0));
  return node;
}
const button = (tag, text, onclick) => el("button." + tag, { type: "button", onclick }, text);

const DAY = { day: "numeric", month: "short", year: "numeric" };
function day(value) {
  const date = new Date(String(value || "").slice(0, 10) + "T00:00");
  return isNaN(date) ? "" : date.toLocaleDateString("en-GB", DAY);
}
const count = (n, one, many) => n + " " + (n === 1 ? one : many);
const KINDS = { place: "Places", company: "Companies", learning: "Learning", note: "Notes", unread: "Could not be read" };
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
const DIETS = { veg: "Veg", "non-veg": "Non-veg", both: "Veg and non-veg" };

let toasting;
function toast(text) {
  $("toast").textContent = text;
  clearTimeout(toasting);
  toasting = setTimeout(() => { $("toast").textContent = ""; }, 3500);
}

async function api(name, body) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 20000);
  try {
    const response = await fetch("/app/api/" + name, { method: "POST", signal: stop.signal, body: JSON.stringify(body || {}),
      headers: { "content-type": "application/json", authorization: "tma " + (tg ? tg.initData : "") } });
    const data = await response.json();
    if (response.ok) return data;
    throw Object.assign(new Error(data.error), { final: response.status < 500 });
  } catch (error) {
    if (error.final) throw error;
    throw new Error("The server did not answer. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
}

const waiting = (n) => el(".waiting", { "aria-label": "Loading", role: "status" }, Array.from({ length: n }, () => el(".wait")));
const message = (title, text, again) => el(".message", null, el("b", null, title), text,
  again && el("div", null, button("act", "Try again", again)));
const failed = (error, again) => message("This did not load", error.message, error.final ? null : again);

// Fills a box from the server: loading, then the result or what went wrong. A slow older answer never
// replaces a newer one.
async function fill(box, load, draw, rows) {
  const turn = box.turn = (box.turn || 0) + 1;
  box.replaceChildren(waiting(rows || 6));
  let drawn;
  try {
    drawn = draw(await load());
  } catch (error) {
    drawn = failed(error, () => fill(box, load, draw, rows));
  }
  if (turn === box.turn) box.replaceChildren(...[drawn].flat().filter(Boolean));
}

/* Screens. The three tabs stay as they are; a note or a list opens on top and Back returns to the same spot. */
const screens = {}, above = [];
let tab = "search", waitingIssues = 0;

function render() {
  const top = above[above.length - 1];
  const shown = top || screens[tab];
  for (const node of $("stage").children) node.hidden = node !== shown.node;
  $("bottom").replaceChildren(...[shown.bar, !top && tabs()].filter(Boolean));
  if (can("6.1")) top ? tg.BackButton.show() : tg.BackButton.hide();
}
function open(node, bar) {
  const screen = { node, bar: el(".actions") };
  const buttons = (...given) => screen.bar.replaceChildren(
    ...(can("6.1") ? [] : [button("act", "Back", back)]), ...given.filter(Boolean));
  buttons();
  above.push(screen);
  $("stage").append(node);
  render();
  return buttons;
}
function back() {
  const screen = above.pop();
  if (screen) screen.node.remove();
  render();
}
function go(name) {
  while (above.length) above.pop().node.remove();
  tab = name;
  render();
}
function tabs() {
  const one = (name, text, badge) => {
    const node = button("", [text, badge > 0 && el("span.badge", null, badge)], () => {
      if (tab === name) screens[name].node.scrollTop = 0; else go(name);
    });
    if (tab === name) node.setAttribute("aria-current", "page");
    return node;
  };
  return el("nav", { "aria-label": "Sections" }, one("search", "Search"), one("lists", "Lists"), one("issues", "To decide", waitingIssues));
}

function outside(url, text, tag) {
  if (!/^https?:\/\//i.test(url || "")) return null;
  return el(tag || "a", { href: url, target: "_blank", rel: "noopener noreferrer", onclick: (event) => {
    if (!tg || !tg.initData) return;
    event.preventDefault();
    tg.openLink(url);
  } }, text);
}
const tagsOf = (n) => el(".tags", null, n.type && el("span", null, n.type === "unread" ? KINDS.unread : capital(n.type)), n.city && el("span", null, n.city),
  DIETS[n.diet] && el("span.diet." + (n.diet === "both" ? "veg" : n.diet), null, DIETS[n.diet]));

/* Search */
const field = el("input", { type: "search", placeholder: "Search your notes", "aria-label": "Search your notes",
  enterKeyHint: "search", autocomplete: "off" });
const filters = {};
const chips = el(".filters");
const results = el(".screen");
let typing;

const daysAgo = (n) => {
  const date = new Date();
  date.setDate(date.getDate() - n);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};
function filter(name, all, options) {
  const chosen = filters[name] ? filters[name].value : "";
  const node = el("select", { "aria-label": all, onchange: () => { mark(); search(); } },
    el("option", { value: "" }, all), options.map(([value, text]) => el("option", { value }, text)));
  node.value = chosen;
  if (node.selectedIndex < 0) node.value = "";
  filters[name] = node;
  return node;
}
const clear = button("", "Clear", () => { clearFilters(); search(); });
function clearFilters() { for (const node of Object.values(filters)) node.value = ""; mark(); }
function mark() {
  for (const node of Object.values(filters)) node.classList.toggle("on", node.value !== "");
  clear.hidden = !Object.values(filters).some((node) => node.value);
}
function drawFilters(known) {
  chips.replaceChildren(clear, filter("type", "Any kind", known.types.map((t) => [t, KINDS[t] || capital(t)])),
    filter("city", "Any city", known.cities.map((c) => [c, c])),
    filter("list", "Any list", known.lists.map((l) => [l.key, l.name])),
    filter("diet", "Veg or not", [["veg", "Veg"], ["non-veg", "Non-veg"]]),
    filter("from", "Any time", [[daysAgo(7), "Last 7 days"], [daysAgo(30), "Last 30 days"], [daysAgo(365), "Last year"]]));
  mark();
}

const noteRow = (n) => el("button.row", { type: "button", onclick: () => openNote(n.path) },
  el(".top", null, el("span.name", null, n.title), el("span.day", null, day(n.saved))),
  n.summary && el(".sub", null, n.summary), tagsOf(n));

// Rows with a "Show more" button until all are there.
function paged(first, row, load) {
  const box = el("div", null, first.rows.map(row));
  let shown = first.rows.length;
  const more = button("act.more", "", async () => {
    more.disabled = true;
    try {
      const next = await load(shown);
      box.append(...next.rows.map(row));
      shown += next.rows.length;
      if (!next.rows.length) shown = first.total;
    } catch (error) {
      toast(error.message);
    }
    more.disabled = false;
    label();
  });
  const label = () => {
    more.hidden = shown >= first.total;
    more.textContent = "Show more (" + shown + " of " + first.total + ")";
  };
  label();
  return [box, more];
}

function search() {
  clearTimeout(typing);
  const asked = { words: field.value.trim() };
  for (const [name, node] of Object.entries(filters)) asked[name] = node.value;
  const narrowed = Object.values(asked).some(Boolean);
  results.scrollTop = 0;
  return fill(results, () => api("search", asked), (found) => {
    if (!found.total) {
      return narrowed ? message("Nothing found", "Try fewer words" + (clear.hidden ? "." : ", or clear the filters."))
        : message("No notes yet", "Send your bot a link, a photo or a thought. It shows up here once your PC has read it.");
    }
    return [el(".count", null, narrowed ? count(found.total, "note found", "notes found") : count(found.total, "note, newest first", "notes, newest first")),
      ...paged(found, noteRow, (offset) => api("search", { ...asked, offset }))];
  });
}
function searchFor(words) {
  clearFilters();
  field.value = words;
  go("search");
  search();
}
field.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(search, 450); });
field.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) { field.blur(); search(); } });
screens.search = { node: results, bar: el("div", null, chips, el(".search", null, field)) };

/* Lists */
screens.lists = { node: el(".screen") };
function drawLists({ lists }) {
  if (!lists.length) return message("No lists yet", "Tell your bot something like: add Growth Memo to my marketing websites.");
  return [el("h1", null, "Lists"), ...lists.map((l) => el("button.row", { type: "button", onclick: () => openList(l) },
    el(".top", null, el("span.name", null, l.name), el("span.day", null, l.count))))];
}
function openList({ key, name }) {
  const now = el("div"), node = el(".screen", null, el("h1", null, name), now);
  const buttons = open(node);
  fill(now, () => api("list", { key }), (list) => {
    const dropped = el("h2", null, "Dropped");
    if (list.ended.length) buttons(button("act", "What was dropped (" + list.ended.length + ")", () => dropped.scrollIntoView({ block: "start" })));
    return [
      el(".count", null, count(list.current.length, "thing in it now", "things in it now")),
      ...list.current.map((i) => el(".side", null,
        el("button.row", { type: "button", onclick: () => searchFor(i.name) }, el(".name", null, i.name), el(".sub", null, "Since " + day(i.since))),
        outside(i.url, "Open", "a.open"))),
      list.ended.length > 0 && dropped,
      ...list.ended.map((i) => el(".row", null, el(".name", null, i.name), ended(i),
        el(".sub", null, "In the list since " + day(i.since)))),
    ];
  });
}
const ended = (f) => el(".quote", null, el("b", null, "Dropped " + day(f.until)), f.reason && el("div", null, f.reason),
  f.replaced_by && el("div", null, "Now: " + f.replaced_by));

/* A note */
// The few parts of Markdown that notes use. Unknown marks stay visible as they are.
function inline(text) {
  const parts = [], marks = /!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>]+)|\*\*([^*]+)\*\*/g;
  let at = 0;
  for (const m of text.matchAll(marks)) {
    parts.push(text.slice(at, m.index), m[1] ? (m[2] || m[1].split("/").pop()) : m[4] ? outside(m[4], m[3])
      : m[5] ? outside(m[5], m[5]) : el("b", null, m[6]));
    at = m.index + m[0].length;
  }
  return [...parts, text.slice(at)];
}
function body(text, title) {
  return String(text || "").split(/\r?\n/).filter((line) => line.trim() && line.trim() !== "# " + title).map((line) => {
    const heading = line.match(/^#{1,6}\s+(.*)/), item = line.match(/^\s*[-*]\s+(.*)/);
    return heading ? el("h3", null, inline(heading[1])) : item ? el(".item", null, inline(item[1])) : el("p", null, inline(line));
  });
}
const nameOf = (value) => (typeof value === "string" ? value : value.name);

function openNote(path) {
  const box = el(".screen"), buttons = open(box);
  fill(box, () => api("note", { path }), (note) => {
    const archived = note.status === "archived";
    buttons(button("act", "Correct", () => correct(note)),
      button("act", archived ? "Bring back" : "Archive", (event) => archive(event.target, note, !archived)),
      button("act.danger", "Forget", () => forget(note)));
    const topics = (note.topics || []).map(nameOf), facts = note.facts || [], issues = note.issues || [];
    return [
      el("h1", null, note.title), el(".info", null, tagsOf(note), el(".tags", null, note.saved && "Saved " + day(note.saved))),
      archived && el(".info", null, el(".quote.note", null, el("b", null, "Archived"), "Kept, but not used in answers.")),
      ...issues.map((i) => el(".info", null, issue(i))),
      note.summary && el("p.lead", null, note.summary),
      el(".links", null, outside(note.url, "Open the original", "a.pill")),
      el(".text", null, body(note.body, note.title)),
      facts.length > 0 && el("h2", null, "What it says"),
      ...facts.map((f) => el(".row", null, el("div", null, [f.from, f.rel, f.to].join(" ")),
        f.until ? ended(f) : el(".sub", null, "Since " + day(f.since)))),
      topics.length > 0 && el("h2", null, "Topics"),
      topics.length > 0 && el(".links", null, topics.map((t) => button("pill", t, () => searchFor(t)))),
    ];
  }, 5);
}

const refresh = () => { search(); first(); fill(screens.issues.node, () => api("issues"), drawIssues); };

async function archive(pressed, note, archived) {
  pressed.disabled = true;
  try {
    await api("archive", { path: note.path, archived });
    toast(archived ? "Archived. It is kept, but not used in answers." : "Back in use.");
    back();
    refresh();
  } catch (error) {
    toast(error.message);
    pressed.disabled = false;
  }
}

function sheet(title, text, content, yes, tag, act) {
  const wrong = el("p.wrong", { role: "alert" });
  const go = button(tag, yes, async () => {
    go.disabled = true;
    wrong.textContent = "";
    try {
      await act();
      box.close();
    } catch (error) {
      wrong.textContent = error.message;
    }
    go.disabled = false;
  });
  const box = el("dialog", { "aria-label": title, onclose: () => box.remove() }, el("h1", null, title), el("p", null, text), content, wrong,
    el(".pair", null, button("act", "Cancel", () => box.close()), go));
  document.body.append(box);
  box.showModal();
  if (content) content.focus();
}
function correct(note) {
  const words = el("textarea", { "aria-label": "What should change", maxLength: 4000, placeholder: "For example: the city is Jaipur, not Jodhpur" });
  sheet("Correct this note", "Write what is wrong and what is right, in your own words.", words, "Send correction", "act.main", async () => {
    if (!words.value.trim()) throw new Error("Write what should change.");
    await api("correct", { path: note.path, words: words.value });
    toast("Correction sent. Your PC changes the note on its next run.");
  });
}
function forget(note) {
  sheet("Forget \u201c" + note.title + "\u201d?", "It is deleted here now, and from your PC on its next run, together with its files and every message it was made from. "
    + "This cannot be undone. Old backups, and a 7-day history if the server is at Cloudflare, keep a copy for a while.", null, "Forget", "act.danger", async () => {
    await api("forget", { path: note.path });
    toast("Forgotten here. Your PC deletes it on its next run.");
    back();
    refresh();
  });
}

/* To decide */
screens.issues = { node: el(".screen") };
const issue = (i) => el(".quote.note", null, el("b", null, i.ask ? "Question for you" : "Warning"), i.text);
let decided = 0;
function drawIssues(found) {
  decided = 0;
  if (!found.total) return message("Nothing to decide", "Warnings and questions about your notes show up here.");
  return [el("h1", null, "To decide"), el(".count", null, "Keep leaves the note as it is. Archive takes it out of answers."),
    ...paged(found, issueRow, (offset) => api("issues", { offset: offset - decided }))];
}
function issueRow(i) {
  const row = el(".row");
  const choose = (archive) => async () => {
    for (const b of pair.children) b.disabled = true;
    try {
      await api("decide", { id: i.id, archive });
      decided++;
      waitingIssues = Math.max(0, waitingIssues - 1);
      row.replaceChildren(el(".sub", null, (archive ? "Archived: " : "Kept: ") + i.title));
      render();
      if (archive) search();
    } catch (error) {
      toast(error.message);
      for (const b of pair.children) b.disabled = false;
    }
  };
  const pair = el(".pair", null, button("act", "Read", () => openNote(i.path)), button("act", "Keep", choose(false)), button("act", "Archive", choose(true)));
  row.append(el(".name", null, i.title), issue(i), pair);
  return row;
}

function first() {
  return fill(screens.lists.node, () => api("start"), (known) => {
    drawFilters(known);
    waitingIssues = known.issues;
    render();
    return drawLists(known);
  });
}

$("stage").append(...Object.values(screens).map((s) => s.node));
if (tg) {
  const colours = () => { document.documentElement.style.colorScheme = tg.colorScheme; };
  colours();
  tg.onEvent("themeChanged", colours);
  if (can("6.1")) tg.BackButton.onClick(back);
  if (can("7.7")) tg.disableVerticalSwipes(); // a scroll must not close the app
  tg.ready();
  tg.expand();
}
if (tg && tg.initData) {
  drawFilters({ types: [], cities: [], lists: [] });
  render();
  refresh();
} else {
  $("bottom").hidden = true;
  results.append(message("Open this from Telegram", "Go to your bot and press Browse, next to the message field."));
  render();
}
</script>
</body>
</html>
`;
