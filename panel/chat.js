// The own-AI chat FRAME (the BasalMind iframe at /chat, FRAME-CONTRACT.md v2): the whole conversation and the box the person types in, at a fixed size set by BasalMind's page.
// Unlock with the pod's passkey, run every turn, and keep the checked message channel to BasalMind's page. When locked it draws one line, "Unlock your Cloudflare AI", instead of the box: there is
// nothing to type, so no turn can wait. Same rules as panel.js: the token lives in a module variable only (never browser storage), every stored value is rendered with textContent,
// postMessage goes to APP_ORIGIN only. The frame sends the page only what the person's own tap causes (chat_view.js).
import { APP_ORIGIN } from "/assets/config.js";
import { toB64u, fromB64u } from "/assets/b64u.js";
import { makeChat, parseIn, TEXT_MAX } from "/assets/chat_view.js";

const FRAMED = window.parent !== window;
const TIMEOUT_MS = 5000;
const NO_KEY_HERE = "This device has no key for your pod yet. Use a device that has one.";
const EVENT_TEXT = { passkey_added: "A device was added.", passkey_removed: "A device was removed.", recovery_used: "Recovery was used.", code_changed: "Your space was updated to a new version." };

let token = null;
let view = "locked";      // locked | summary | chat
let msg = "";
let summary = null;
let lockedBecause = "";      // "" (the page just opened) | "you" | "ended": why the lock line is showing
let readMode = null;      // marked_only | all_but_off_limits; null = not known
let picking = false;      // the read-mode line is open
let readMsg = "";
let readBusy = false;
const inflight = new Set();      // the requests running now; a lock aborts them all

const send = (m) => { if (FRAMED) window.parent.postMessage(m, APP_ORIGIN); };

class ApiError extends Error {
  constructor(status) { super("api"); this.status = status; }
}
async function api(path, { method = "POST", body, auth = false, timeout = TIMEOUT_MS } = {}) {
  const ctl = new AbortController();
  inflight.add(ctl);
  const timer = setTimeout(() => ctl.abort(), timeout);
  const headers = {};
  if (method !== "GET") headers["content-type"] = "application/json";
  const bearer = typeof auth === "string" ? auth : token;      // a lock tells the pod with the token it held before the frame dropped it
  if (auth && bearer) headers.authorization = "Bearer " + bearer;
  try {
    const res = await fetch(path, { method, headers, credentials: "omit", body: method === "GET" ? undefined : JSON.stringify(body || {}), signal: ctl.signal });
    if (res.ok) return await res.json();
    if (res.status === 401 && auth && typeof auth !== "string") dropToken("ended");      // a lock call carries the OLD token: its 401 must not drop a newer session
    throw new ApiError(res.status);
  } finally {
    clearTimeout(timer);
    inflight.delete(ctl);
  }
}

function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "text") n.textContent = v;
    else if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) n.append(c);
  return n;
}
const btn = (text, onclick, cls, extra) => el("button", { type: "button", text, onclick, class: cls || "", ...(extra || {}) });
const nonce = () => toB64u(crypto.getRandomValues(new Uint8Array(16)));      // 22 characters

const app = document.getElementById("app");
let inView = true;      // the frame is on screen (IntersectionObserver where there is one)
let freshView = null;
const chat = makeChat({
  el, btn, send, api, render: () => render(), nonce,
  unlocked: () => token !== null,
  abort: () => { for (const c of [...inflight]) c.abort(); },
  visible: () => document.visibilityState !== "hidden" && inView,
  strictView: () => freshView !== null,
  fresh: () => (freshView ? freshView() : Promise.resolve(document.visibilityState !== "hidden" && inView)),
  rand: () => crypto.getRandomValues(new Uint8Array(1))[0],
  isLost: (e) => e instanceof ApiError && e.status === 401,
});

// The box is built once and kept, so a draft survives every redraw.
const box = el("textarea", { id: "chat-box", rows: 2, maxlength: TEXT_MAX, placeholder: "Ask your Cloudflare AI...", "aria-label": "Message to your Cloudflare AI", enterkeyhint: "send" });
const sendBtn = btn("Send", () => submitBox(), "primary", { id: "chat-send" });
const form = el("form", { class: "composer", id: "chat-form" }, box, sendBtn);
form.addEventListener("submit", (e) => { e.preventDefault(); submitBox(); });
box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitBox(); } });
async function submitBox() {
  if (!(await chat.submit(box.value))) return;
  box.value = "";
  render();
}

document.addEventListener("visibilitychange", () => chat.visibilityChanged());
window.addEventListener("resize", () => chat.visibilityChanged());      // a resized frame starts the Report hold again
// IntersectionObserver v2 where supported (trackVisibility): "visible" then also means not covered, not transparent, not filtered. Elsewhere plain intersection is all there is.
if (typeof IntersectionObserver === "function") {
  const v2 = typeof IntersectionObserverEntry === "function" && "isVisible" in IntersectionObserverEntry.prototype;
  if (v2) inView = false;      // not shown until the observer says so
  const opts = v2 ? { threshold: [0.5], trackVisibility: true, delay: 100 } : { threshold: [0.5] };
  let waiters = [];
  const io = new IntersectionObserver((entries) => {
    const e = entries[entries.length - 1];
    const next = !!e && e.isIntersecting && (!v2 || e.isVisible === true);
    const w = waiters; waiters = [];
    for (const f of w) f(next);
    if (next !== inView) { inView = next; chat.visibilityChanged(); }
  }, opts);
  io.observe(app);
  // At click time: ask the observer again (a fresh first entry arrives after a re-observe) and require it to say truly visible. Without v2 there is nothing more to ask.
  if (v2) freshView = () => new Promise((res) => { waiters.push(res); io.unobserve(app); io.observe(app); setTimeout(() => res(false), 1500); });
}
const shell = el("div", { class: "chat-frame" });
const threadHost = el("div", { class: "thread-host" });
const lowHost = el("div", { class: "low-host" });
shell.append(threadHost, form, lowHost);
app.append(shell);

function render() {
  const log = threadHost.firstChild;
  const atEnd = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  threadHost.textContent = "";
  lowHost.textContent = "";
  const chatting = view === "chat";
  form.hidden = !chatting || picking;
  box.disabled = sendBtn.disabled = !chat.canType();
  if (chatting) {
    threadHost.append(chat.thread());
    const ends = el("span", { class: "strip-ends" }, btn("What my Cloudflare AI reads", () => { picking = true; readMsg = ""; render(); }, "link", { id: "read-mode-open" }), btn("Lock", lock, "link", { id: "lock" }));
    lowHost.append(picking ? readModeLine() : chat.controls(ends));
  } else if (view === "summary") {
    lowHost.append(summaryLine());
  } else {
    lowHost.append(lockedLine());
  }
  const t = threadHost.firstChild;
  const rp = threadHost.querySelector ? threadHost.querySelector(".report") : null;
  // opened centred by arithmetic on the thread's own scrollTop. scrollIntoView would scroll BasalMind's page too, across the origin boundary.
  if (rp && t && chat.takeCentre()) {
    const top = rp.offsetTop || 0, h = rp.offsetHeight || 0, vh = t.clientHeight || 0;
    t.scrollTop = Math.max(0, h > vh ? top + h - vh : top - Math.round((vh - h) / 2));      // centred when it fits; taller than the thread: the bottom (the Send/Cancel grid) stays in view
  }
  else if (t && atEnd && !rp) t.scrollTop = t.scrollHeight;
}
// The lock line: what the person needs to do, and why it is locked when that was not their own tap.
function lockedLine() {
  const why = msg || (lockedBecause === "ended" ? "Your Cloudflare AI locked after a while. Unlock it to keep chatting." : lockedBecause === "you" ? "Your Cloudflare AI is locked." : "Unlock your Cloudflare AI to chat.");
  return el("div", { class: "strip strip-lock" }, el("span", { class: "strip-note" + (msg ? " error" : ""), role: msg ? "alert" : null, text: why }), btn("Unlock", unlock, "primary", { id: "unlock" }));
}
// Shown only when something happened since the last unlock.
function summaryLine() {
  const bits = [];
  if (summary.failed_unlocks > 0) bits.push(summary.failed_unlocks + " failed unlock " + (summary.failed_unlocks === 1 ? "try" : "tries") + " since last time.");
  for (const ev of (summary.events || []).slice(0, 2)) bits.push(EVENT_TEXT[ev.kind] || "Something changed.");
  if ((summary.events || []).length > 2) bits.push("More changed.");
  return el("div", { class: "strip strip-lock" }, el("span", { class: "strip-note", text: bits.join(" ") }), btn("OK", enter, "primary", { id: "ack" }));
}

// What the person's own AI may read. NARROWING (to only the entries they mark) is a pod-drawn choice here that needs a fresh passkey tap bound to the mode (PODS /panel/api/ai-read-mode).
// WIDENING (to everything except Off-limits) is never done inside this frame: a frame tap could be overlaid by the page around it. The strip only asks the page to open the pod's own
// top-level space (open_pod_tab, no words); the tap that widens happens there. Nothing BasalMind sends can change the mode.
// DRAFT words, including the mixed line.
function readModeLine() {
  const wide = readMode === "all_but_off_limits", mixed = readMode === "mixed";
  const now = readMode === null ? "What my Cloudflare AI reads: not known right now." : mixed ? "My Cloudflare AI reads a mix: some of everything, some only marked entries." : wide ? "My Cloudflare AI reads everything except Off-limits." : "My Cloudflare AI reads only the entries I mark.";
  return el("div", { class: "strip strip-lock" }, el("span", { class: "strip-note" + (readMsg ? " error" : ""), role: readMsg ? "alert" : null, text: readMsg || now }),
    wide || mixed ? btn("Only marked", () => chooseReadMode("marked_only"), "link", { id: "read-marked", disabled: readBusy }) : null,
    !wide ? btn("Change in my space", () => { picking = false; send({ type: "open_pod_tab", facet: "journal" }); render(); }, "link", { id: "read-widen" }) : null,
    btn("Back", () => { picking = false; readMsg = ""; render(); }, "link", { id: "read-back" }));
}
async function loadReadMode() {
  readMode = null;
  try { readMode = (await api("/panel/api/ai-read-mode", { method: "GET", auth: true })).mode; } catch (e) { /* the line says "not known" until it is */ }
}
async function chooseReadMode(mode) {
  if (readBusy) return;
  readBusy = true;
  readMsg = "";
  render();
  try {
    const begin = await api("/panel/api/ai-read-mode/begin", { auth: true, body: { mode } });
    const out = await api("/panel/api/ai-read-mode", { auth: true, body: { mode, assertion: await assertion(begin) } });
    readMode = out.mode;
    picking = false;
  } catch (e) {
    readMsg = e && e.name === "NotAllowedError" ? NO_KEY_HERE : "That didn't work. Try again.";
  }
  readBusy = false;
  render();
}
async function assertion(begin) {
  const cred = await navigator.credentials.get({ publicKey: { challenge: fromB64u(begin.challenge), rpId: begin.rp_id, userVerification: "required", allowCredentials: [], timeout: begin.timeout_ms,
    hints: ["client-device", "hybrid"] } });
  const r = cred.response;
  return { challenge: begin.challenge, credential_id: toB64u(cred.rawId), client_data_json: toB64u(r.clientDataJSON), authenticator_data: toB64u(r.authenticatorData), signature: toB64u(r.signature) };
}

async function enter() {
  view = "chat";
  render();
  await api("/panel/api/summary/ack", { auth: true }).catch(() => {});
  if (token) { await loadReadMode(); await chat.open(); }
}

async function unlock() {
  const b = document.getElementById("unlock");
  if (b) b.disabled = true;
  msg = "";
  try {
    const begin = await api("/panel/api/unlock/begin");
    const cred = await navigator.credentials.get({ publicKey: { challenge: fromB64u(begin.challenge), rpId: begin.rp_id, userVerification: "required", allowCredentials: [], timeout: begin.timeout_ms,
      hints: ["client-device", "hybrid"] } });
    const r = cred.response;
    const out = await api("/panel/api/unlock/finish", { body: { challenge: begin.challenge, credential_id: toB64u(cred.rawId), client_data_json: toB64u(r.clientDataJSON),
      authenticator_data: toB64u(r.authenticatorData), signature: toB64u(r.signature) } });
    token = out.token;
    summary = out.summary || {};
  } catch (e) {
    msg = e && e.name === "NotAllowedError" ? NO_KEY_HERE : "That didn't work. Try again.";
    return render();
  }
  if (summary.failed_unlocks > 0 || (summary.events || []).length) {
    view = "summary";
    return render();
  }
  return enter();
}

// why: "you" = the person tapped Lock, "ended" = the session ran out or the pod refused the token. A lock in the middle of a turn drops it and shows nothing of its reply.
function dropToken(why) {
  token = null;
  summary = null;
  picking = false;
  readMode = null;
  readBusy = false;
  chat.reset();
  view = "locked";
  lockedBecause = why;
  render();
}
async function lock() {
  msg = "";
  const held = token;
  dropToken("you");      // the frame locks FIRST; the pod is told after, with the token captured before it was dropped
  if (held) api("/panel/api/lock", { auth: held }).catch(() => {});
}

window.addEventListener("message", (event) => {
  if (!FRAMED || event.origin !== APP_ORIGIN || event.source !== window.parent) return;
  const m = parseIn(event.data);
  if (!m) return;
  if (m.type === "lock") lock();
  else if (m.type === "say") chat.say(m);
  else if (m.type === "turn") chat.turn(m);
  else if (token) chat.rules(m);
});

render();
