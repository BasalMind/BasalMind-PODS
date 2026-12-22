// The own-AI chat ENGINE strip (the BasalMind iframe at /chat, one line above the chat box; FRAME-CONTRACT.md). Unlock with the pod's passkey, run every turn, and keep the
// checked message channel to BasalMind's page. It draws only the lock line (height 56) or, unlocked, Clear chat + Lock (height 32). The replies are drawn by /chat/bubble frames.
// Same rules as panel.js: the token lives in a module variable only (never browser storage), every stored value is rendered with textContent, postMessage goes to APP_ORIGIN only.
import { APP_ORIGIN } from "/assets/config.js";
import { toB64u, fromB64u } from "/assets/b64u.js";
import { makeChat, parseIn } from "/assets/chat_view.js";
import { engineBus } from "/assets/chat_bus.js";

const FRAMED = window.parent !== window;
const TIMEOUT_MS = 5000;
const H_UNLOCKED = 32, H_LOCKED = 56;      // ENGINE_HEIGHTS (schema/postmessage.js): a height that followed the conversation would tell the page about it
const NO_KEY_HERE = "This device has no key for your pod yet. Use a device that has one.";
const EVENT_TEXT = { passkey_added: "A device was added.", passkey_removed: "A device was removed.", recovery_used: "Recovery was used.", code_changed: "Your space was updated to a new version." };

let token = null;
let view = "locked";      // locked | summary | chat
let msg = "";
let summary = null;
let lastHeight = 0;
let readMode = null;      // marked_only | all_but_off_limits; null until read
let picking = false;      // the read-mode choice line is open (56 px)
let readMsg = "";

const send = (m) => { if (FRAMED) window.parent.postMessage(m, APP_ORIGIN); };

class ApiError extends Error {
  constructor(status) { super("api"); this.status = status; }
}
async function api(path, { method = "POST", body, auth = false, timeout = TIMEOUT_MS } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const headers = {};
  if (method !== "GET") headers["content-type"] = "application/json";
  if (auth && token) headers.authorization = "Bearer " + token;
  try {
    const res = await fetch(path, { method, headers, credentials: "omit", body: method === "GET" ? undefined : JSON.stringify(body || {}), signal: ctl.signal });
    if (res.ok) return await res.json();
    if (res.status === 401 && auth) dropToken();
    throw new ApiError(res.status);
  } finally {
    clearTimeout(timer);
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

const app = document.getElementById("app");
const chat = makeChat({
  el, btn, send, api, render: () => render(), bus: engineBus(window),
  unlocked: () => token !== null,
  isLost: (e) => e instanceof ApiError && e.status === 401,
});

function render() {
  app.textContent = "";
  const ends = el("span", { class: "strip-ends" }, btn("What my AI reads", () => { picking = true; readMsg = ""; render(); }, "link", { id: "read-mode-open" }), btn("Lock", lock, "link", { id: "lock" }));
  app.append(view === "chat" ? (picking ? readModeLine() : chat.strip(ends)) : view === "summary" ? summaryLine() : lockedLine());
  const h = view === "chat" && !picking ? H_UNLOCKED : H_LOCKED;
  if (h !== lastHeight) { lastHeight = h; send({ type: "height", px: h }); }
}
// One line, 56 px: what the person needs to do. A message that is waiting is not named or counted here.
function lockedLine() {
  return el("div", { class: "strip strip-lock" }, el("span", { class: "strip-note" + (msg ? " error" : ""), role: msg ? "alert" : null, text: msg || "Unlock your AI" }), btn("Unlock", unlock, "primary", { id: "unlock" }));
}
// What the person's own AI may read: a POD-drawn choice that needs a fresh passkey tap bound to the chosen mode (PODS /panel/api/ai-read-mode). BasalMind's page never draws or
// submits it, and nothing it sends can change it.
function readModeLine() {
  const now = readMode === "all_but_off_limits" ? "Now: everything except Off-limits." : "Now: only entries I mark.";
  return el("div", { class: "strip strip-lock" }, el("span", { class: "strip-note" + (readMsg ? " error" : ""), role: readMsg ? "alert" : null, text: readMsg || "My AI may read: " + now }),
    btn("All but Off-limits", () => chooseReadMode("all_but_off_limits"), "link", { id: "read-all" }), btn("Only marked", () => chooseReadMode("marked_only"), "link", { id: "read-marked" }),
    btn("Back", () => { picking = false; readMsg = ""; render(); }, "link", { id: "read-back" }));
}
async function loadReadMode() {
  try { readMode = (await api("/panel/api/ai-read-mode", { method: "GET", auth: true })).mode; } catch (e) { /* the line says "only entries I mark" until it is known */ }
}
async function chooseReadMode(mode) {
  readMsg = "";
  try {
    const begin = await api("/panel/api/ai-read-mode/begin", { auth: true, body: { mode } });
    const out = await api("/panel/api/ai-read-mode", { auth: true, body: { mode, assertion: await assertion(begin) } });
    readMode = out.mode;
    picking = false;
  } catch (e) {
    readMsg = e && e.name === "NotAllowedError" ? NO_KEY_HERE : "That didn't work. Try again.";
  }
  render();
}
async function assertion(begin) {
  const cred = await navigator.credentials.get({ publicKey: { challenge: fromB64u(begin.challenge), rpId: begin.rp_id, userVerification: "required", allowCredentials: [], timeout: begin.timeout_ms,
    hints: ["client-device", "hybrid"] } });
  const r = cred.response;
  return { challenge: begin.challenge, credential_id: toB64u(cred.rawId), client_data_json: toB64u(r.clientDataJSON), authenticator_data: toB64u(r.authenticatorData), signature: toB64u(r.signature) };
}

// Shown only when something happened since the last unlock.
function summaryLine() {
  const bits = [];
  if (summary.failed_unlocks > 0) bits.push(summary.failed_unlocks + " failed unlock " + (summary.failed_unlocks === 1 ? "try" : "tries") + " since last time.");
  for (const ev of (summary.events || []).slice(0, 2)) bits.push(EVENT_TEXT[ev.kind] || "Something changed.");
  if ((summary.events || []).length > 2) bits.push("More changed.");
  return el("div", { class: "strip strip-lock" }, el("span", { class: "strip-note", text: bits.join(" ") }), btn("OK", enter, "primary", { id: "ack" }));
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
  send({ type: "state", state: "unlocked" });
  if (summary.failed_unlocks > 0 || (summary.events || []).length) {
    view = "summary";
    return render();
  }
  return enter();
}

function dropToken() {
  const was = token !== null;
  token = null;
  summary = null;
  chat.reset();
  picking = false;
  readMode = null;
  view = "locked";
  if (was) send({ type: "state", state: "locked" });
  render();
}
async function lock() {
  msg = "";
  if (token) await api("/panel/api/lock", { auth: true }).catch(() => {});
  dropToken();
}

window.addEventListener("message", (event) => {
  if (!FRAMED || event.origin !== APP_ORIGIN || event.source !== window.parent) return;
  const m = parseIn(event.data);
  if (!m) return;
  if (m.type === "lock") lock();
  else if (m.type === "turn") chat.turn(m);
  else if (token) chat.rules(m);
});

render();
send({ type: "state", state: "locked" });      // every load starts locked: no token survives a reload
