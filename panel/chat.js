// The page around the own-AI chat screen (chat_view.js): unlock with the pod's passkey, the checked message channel to BasalMind's page, and the pod's own API.
// Same rules as panel.js: the token lives in a module variable only, every stored value is rendered with textContent, postMessage goes to APP_ORIGIN only.
import { APP_ORIGIN } from "/assets/config.js";
import { toB64u, fromB64u } from "/assets/b64u.js";
import { makeChat, parseIn } from "/assets/chat_view.js";

const FRAMED = window.parent !== window;
const TIMEOUT_MS = 5000;
const HEIGHT = 560;      // one height: a height that followed the conversation would tell the page about it
const NO_KEY_HERE = "This device has no key for your pod yet. Use a device that has one.";
const EVENT_TEXT = { passkey_added: "A device was added.", passkey_removed: "A device was removed.", recovery_used: "Recovery was used.", code_changed: "Your space was updated to a new version." };

let token = null;
let view = "locked";      // locked | summary | chat
let msg = "";
let summary = null;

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
  el, btn, send, api, render: () => render(),
  isLost: (e) => e instanceof ApiError && e.status === 401,
  footer: () => el("div", { class: "footer" }, btn("Lock", lock, "link", { id: "lock" })),
});

function render() {
  app.textContent = "";
  app.append(view === "chat" ? chat.view() : view === "summary" ? summaryView() : lockedView());
  const log = document.getElementById("chat-log");
  if (log) log.scrollTop = log.scrollHeight;
}
function lockedView() {
  return el("div", { class: "panel centered" }, el("h1", { text: "Unlock your own AI chat" }), chat.helpBox(),
    msg ? el("p", { class: "error", role: "alert", text: msg }) : null, btn("Unlock", unlock, "primary", { id: "unlock" }),
    btn("Ask BasalMind instead", () => send({ type: "ask_basalmind" }), "link", { id: "ask-basalmind" }));
}
// Shown only when something happened since the last unlock.
function summaryView() {
  const box = el("div", { class: "panel centered" }, el("h1", { text: "Welcome back" }));
  if (summary.failed_unlocks > 0) box.append(el("p", { text: summary.failed_unlocks + " failed unlock " + (summary.failed_unlocks === 1 ? "try" : "tries") + " since last time." }));
  for (const ev of summary.events || []) box.append(el("p", { text: EVENT_TEXT[ev.kind] || "Something changed." }));
  box.append(btn("OK", enter, "primary", { id: "ack" }));
  return box;
}

async function enter() {
  view = "chat";
  render();
  await api("/panel/api/summary/ack", { auth: true }).catch(() => {});
  if (token) await chat.open();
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
send({ type: "height", px: HEIGHT });
send({ type: "state", state: "locked" });      // every load starts locked: no token survives a reload
