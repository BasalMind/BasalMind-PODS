// Pod holder proof page (top-level /prove, BL#20357): one Face ID (or fingerprint) tap with this pod's FIRST passkey, so BasalMind
// knows the device that set up the pod is the one asking for its first certificate. The pod signs a statement over BasalMind's own
// nonce with its service key; BasalMind checks it against the pod's DID document.
import { fromB64u, toB64u } from "/assets/b64u.js";

const TIMEOUT_MS = 3000;
const app = document.getElementById("app");

// Read the BasalMind nonce from the fragment, then remove it from the URL at once.
const m = /(?:^#|&)n=([A-Za-z0-9_.-]{20,4096})(?:&|$)/.exec(location.hash);
const nonceParam = m ? m[1] : null;
history.replaceState(null, "", location.pathname);

class ApiError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
class NetError extends Error {}

async function post(path, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, credentials: "omit", body: JSON.stringify(body), signal: ctl.signal });
  } catch (e) {
    throw new NetError("net");
  } finally {
    clearTimeout(timer);
  }
  let json = null;
  try {
    json = await res.json();
  } catch (e) {
    json = null;
  }
  if (!res.ok) throw new ApiError((json && json.error) || "error", res.status);
  return json;
}

function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  if (props) for (const k of Object.keys(props)) {
    if (k === "text") n.textContent = props[k];
    else if (k === "class") n.className = props[k];
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), props[k]);
    else n.setAttribute(k, props[k]);
  }
  for (const c of kids) if (c) n.append(c);
  return n;
}

function errorText(e) {
  if (e instanceof NetError) return "Your private space isn't answering right now.";
  if (e instanceof ApiError && (e.code === "bad_holder_nonce" || e.code === "challenge_expired")) return "This link has expired. Go back to BasalMind and try again.";
  if (e instanceof ApiError && e.code === "assertion_failed") return "Use the device you set up your pod with, then try again.";
  if (e && (e.name === "NotAllowedError" || e.name === "AbortError")) return "That didn't finish. Try again.";
  return "Something went wrong. Try again.";
}

const status = el("p", { role: "status", "aria-live": "polite", class: "muted" });
const alertEl = el("p", { role: "alert", "aria-live": "assertive", class: "error" });
const button = el("button", { type: "button", class: "primary", text: "Confirm with Face ID", onclick: confirm });

function setMsg(ok, text) {
  status.textContent = ok ? text : "";
  alertEl.textContent = ok ? "" : text;
}

async function confirm() {
  button.disabled = true;
  setMsg(true, "Confirming...");
  try {
    const begin = await post("/prove/api/begin", { nonce: nonceParam });
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: fromB64u(begin.challenge),
        rpId: begin.rp_id,
        userVerification: "required",
        allowCredentials: [{ type: "public-key", id: fromB64u(begin.credential_id) }],
        timeout: begin.timeout_ms,
      },
    });
    const r = cred.response;
    const out = await post("/prove/api/finish", {
      nonce: nonceParam,
      assertion: {
        challenge: begin.challenge,
        credential_id: toB64u(cred.rawId),
        client_data_json: toB64u(r.clientDataJSON),
        authenticator_data: toB64u(r.authenticatorData),
        signature: toB64u(r.signature),
      },
    });
    button.remove();
    setMsg(true, "Confirmed. Taking you back to BasalMind...");
    setTimeout(() => location.assign(out.return_url), 800);
  } catch (e) {
    button.disabled = false;
    setMsg(false, errorText(e));
  }
}

app.textContent = "";
if (!nonceParam) {
  app.append(el("div", { class: "setup" }, el("h1", { text: "Confirm it's you" }), el("p", { text: "Open this page from BasalMind's Claim your pod step." })));
} else {
  app.append(el("div", { class: "setup" }, el("h1", { text: "Confirm it's you" }),
    el("p", { text: "One Face ID (or fingerprint) check with the device you set up your pod on. It proves this device holds your pod's first key." }),
    button, status, alertEl));
}
