// Pod panel (runs in the BasalMind iframe at /panel/<facet> and top-level at /open/<facet>).
// Security rules: token in a module variable only; every stored value is rendered with
// textContent / input.value; postMessage goes out only through send() to APP_ORIGIN.
import { APP_ORIGIN, UNDO_WINDOW_MS } from "/assets/config.js";
import { FACETS } from "/assets/facets.js";
import { LABELS } from "/assets/labels.js";
import { makeJournal, PRIVATE_INPUT, VOICE_TIP, VOICE_WHO, MARK_LABEL, markSwitch, visibleFlags, formSaveBody, OFF_LIMITS_LABEL, READ_MODE_CHANGED, READ_MODE_LOADING, READ_MODE_UNKNOWN, READ_MODE_TEXT } from "/assets/journal.js";
import { toB64u, fromB64u } from "/assets/b64u.js";
import { makePlans } from "/assets/plans.js";

const FRAMED = window.parent !== window;
const TIMEOUT_MS = 3000;
const ERASE_TIMEOUT_MS = 15000;
const HEIGHTS = { locked: 320, list: 560, form: 720 };
// cutback-journal-1: facets whose saves BasalMind's page is never told about (when and how often someone writes is theirs alone).
const QUIET_FACETS = ["journal", "plans"];
const NAME_RE = /^[a-z][a-z0-9_]{1,31}$/;
const FIELD_RE = /^[a-z][a-z0-9_]{0,63}$/;
const EVENT_TEXT = {
  passkey_added: "A device was added.",
  passkey_removed: "A device was removed.",
  recovery_used: "Recovery was used.",
  code_changed: "Your space was updated to a new version.",
};

// Medical statements shown inside the pod (BasalMind medical_statements.py S3 first sentence, S5; Fable medical policy rows 2 + 4). Fixed text only.
// Release 1 (medical-safety-fixes-1): the pod's lists change nothing outside the pod. An empty list is never shown as a claim of having none.
export const S3_POD = "This list does not change your meal ideas or vendor meals.";
export const S5 = "Your own notes. They may be incomplete and are not a medical record. An empty list does not mean no allergies.";
export const S5_MEDICATIONS = "Your own notes. They may be incomplete and are not a medical record. An empty list does not mean no medications.";
const LIST_NOTES = { health: { allergies: [S3_POD, S5], medications: [S5_MEDICATIONS] } };

let token = null; // session token: this variable only
const S = {
  view: "locked", // locked | summary | list | form | devices | down
  facet: facetFromPath(),
  list: null,
  data: null,
  summary: null,
  passkeys: null,
  receipt: null,
  form: null,
  retry: null,
  msg: "",
};
let lastHeight = null;
let undoTimer = null;

function facetFromPath() {
  const seg = location.pathname.split("/").filter(Boolean).pop() || "";
  return FACETS[seg] ? seg : Object.keys(FACETS)[0];
}

// ---------- messages out / in ----------
function send(msg) {
  if (!FRAMED) return;
  if ((msg.type === "saved" || msg.type === "undone") && QUIET_FACETS.includes(msg.facet)) return;
  if (msg.type === "add_device" && QUIET_FACETS.includes(S.facet)) return;
  window.parent.postMessage(msg, APP_ORIGIN);
}
function sendHeight(px) {
  if (px === lastHeight) return;
  lastHeight = px;
  send({ type: "height", px });
}

const isStr = (v, min, max) => typeof v === "string" && v.length >= min && v.length <= max;
function keysAre(o, keys) {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => k.includes(x));
}
function parseIn(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  if (d.type === "show") {
    const keys = "list" in d ? ["type", "facet", "list"] : ["type", "facet"];
    if (!keysAre(d, keys)) return null;
    if (!isStr(d.facet, 2, 32) || !NAME_RE.test(d.facet)) return null;
    if ("list" in d && (!isStr(d.list, 1, 64) || !FIELD_RE.test(d.list))) return null;
    return { type: "show", facet: d.facet, list: d.list };
  }
  if (d.type === "lock") return keysAre(d, ["type"]) ? { type: "lock" } : null;
  if (d.type === "smart_search_ok") {
    if (!keysAre(d, ["type", "nonce", "version"]) || !isStr(d.nonce, 36, 36) || !isStr(d.version, 1, 40)) return null;
    return { type: "smart_search_ok", nonce: d.nonce, version: d.version };
  }
  return null;
}

window.addEventListener("message", (event) => {
  if (!FRAMED) return;
  if (event.origin !== APP_ORIGIN || event.source !== window.parent) return;
  const m = parseIn(event.data);
  if (!m) return;
  // Release 1 (medical-safety-fixes-1): no inbound text at all -- the old text-filling message is removed (no live sender); only show and lock come in.
  if (m.type === "show") onShow(m);
  else if (m.type === "lock") doLock();
  else if (m.type === "smart_search_ok") smartAgreed(m);
});

function onShow(m) {
  if (!FACETS[m.facet]) return;
  if (QUIET_FACETS.includes(m.facet) && m.facet === S.facet && S.form) return;      // an unsaved entry is never dropped by the host asking again
  const changed = m.facet !== S.facet;
  if (changed) { E.asking = false; E.error = ""; }      // a "delete all?" question about one facet never follows the person to another
  S.facet = m.facet;
  journal.reset();
  plans.reset();
  smartReset();
  const lists = Object.keys(FACETS[m.facet].lists);
  S.list = m.list && lists.includes(m.list) ? m.list : lists[0];
  S.form = null;
  S.receipt = null;
  if (token) {
    if (changed || !S.data || S.data.facet !== m.facet) loadFacet();
    else setView("list");
  } else render();
}

// ---------- network ----------
class ApiError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
class NetError extends Error {}

async function api(path, { method = "POST", body, auth = false, timeout = TIMEOUT_MS, raw = false } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const headers = {};
  if (method !== "GET") headers["content-type"] = "application/json";
  if (auth && token) headers.authorization = "Bearer " + token;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: "omit",
      body: method === "GET" ? undefined : JSON.stringify(body === undefined ? {} : body),
      signal: ctl.signal,
    });
  } catch (e) {
    throw new NetError("net");
  } finally {
    clearTimeout(timer);
  }
  if (raw && res.ok) return await res.text();      // the export download: a JSONL file, not JSON
  let json = null;
  try {
    json = await res.json();
  } catch (e) {
    json = null;
  }
  if (!res.ok) {
    if (res.status === 401 && auth) dropToken();
    throw new ApiError((json && json.error) || "error", res.status);
  }
  return json;
}

function dropToken() {
  const was = token !== null;
  exportDone();      // a ready-but-unsaved export file is released on lock (R2)
  X.error = "";
  E.asking = false;      // an open "delete all?" question does not survive a lock
  E.error = "";
  journal.reset();
  plans.reset();
  smartReset();
  token = null;
  S.data = null;
  if (!QUIET_FACETS.includes(S.facet)) S.form = null;      // an unsaved journal entry stays in memory and comes back after unlock
  if (S.form) S.form.saving = false;
  S.receipt = null;
  S.passkeys = null;
  S.summary = null;
  if (was) send({ type: "state", state: "locked" });
  setView("locked");
}

// Run fn; map failures to views. retry re-runs the same action.
async function guarded(fn, retry) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return undefined; // dropToken already ran
    if (e instanceof NetError) {
      S.retry = retry;
      setView("down");
      return undefined;
    }
    throw e;
  }
}

// ---------- tiny DOM helper ----------
function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  if (props) {
    for (const k of Object.keys(props)) {
      const v = props[k];
      if (k === "text") n.textContent = v;
      else if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, "");
      else if (v !== false && v != null) n.setAttribute(k, String(v));
    }
  }
  for (const c of kids) if (c) n.append(c);
  return n;
}
const btn = (text, onclick, cls, extra) => el("button", { type: "button", text, onclick, class: cls || "", ...(extra || {}) });

// ---------- labels ----------
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const facetLabels = () => LABELS[S.facet] || { title: cap(S.facet), lists: {} };
const facetTitle = () => facetLabels().title || cap(S.facet);
const noun = () => facetTitle().toLowerCase();
const listLabels = (l) => (facetLabels().lists || {})[l] || {};
const listTitle = (l) => listLabels(l).title || cap(l.replace(/_/g, " "));
const fieldLabel = (l, f) => (listLabels(l).fields || {})[f] || cap(f.replace(/_/g, " "));
const currentLists = () => Object.keys(FACETS[S.facet].lists);
const specFields = (l) => FACETS[S.facet].lists[l].fields;

// ---------- views ----------
const app = document.getElementById("app");
const receiptEl = el("div", { class: "receipt", role: "status", "aria-live": "polite" });

function viewHeight() {
  // one height for the journal: a height that followed the view would tell the host when someone starts writing
  if (QUIET_FACETS.includes(S.facet)) return HEIGHTS.form;
  if (S.view === "form") return HEIGHTS.form;
  if (S.view === "list" || S.view === "devices") return HEIGHTS.list;
  return HEIGHTS.locked;
}
function setView(v) {
  S.view = v;
  render();
}
function render() {
  app.textContent = "";
  const list = S.facet === "journal" ? () => journal.view() : S.facet === "plans" ? () => plans.view(S.list) : viewList;
  const fn = { locked: viewLocked, summary: viewSummary, list, form: viewForm, devices: viewDevices, down: viewDown }[S.view];
  app.append(fn());
  sendHeight(viewHeight());
}

function viewLocked() {
  return el(
    "div",
    { class: "panel centered" },
    el("h1", { text: "Unlock your " + facetTitle().toLowerCase() }),
    S.form ? el("p", { class: "journal-note", text: "Your unsaved entry is safe. Unlock to keep writing." }) : null,
    S.facet === "journal" ? journal.flagBox() : S.facet === "plans" ? plans.flagBox() : null,
    S.msg ? el("p", { class: "error", role: "alert", text: S.msg }) : null,
    btn("Unlock", doUnlock, "primary", { id: "unlock" })
  );
}

function viewDown() {
  return el(
    "div",
    { class: "panel centered" },
    el("p", { role: "alert", text: "Your private space isn't answering right now." }),
    S.facet === "journal" ? journal.flagBox() : S.facet === "plans" ? plans.flagBox() : null,
    btn("Try again", () => {
      const r = S.retry;
      S.retry = null;
      if (r) r();
      else setView(token ? "list" : "locked");
    }, "primary")
  );
}

function fmtTime(at) {
  const d = new Date(typeof at === "number" && at < 1e12 ? at * 1000 : at);
  return isNaN(d.getTime()) ? "" : d.toLocaleString();
}
function viewSummary() {
  const s = S.summary || {};
  const box = el("div", { class: "panel centered" }, el("h1", { text: "Welcome back" }));
  if (S.facet === "journal") box.append(journal.flagBox());
  if (S.facet === "plans") box.append(plans.flagBox());
  if (s.last_opened_at) box.append(el("p", { class: "muted", text: "Last opened " + fmtTime(s.last_opened_at) + "." }));
  if (s.failed_unlocks > 0) box.append(el("p", { text: s.failed_unlocks + " failed unlock " + (s.failed_unlocks === 1 ? "try" : "tries") + " since then." }));
  for (const ev of s.events || []) {
    const t = EVENT_TEXT[ev.kind] || "Something changed.";
    box.append(el("p", { text: t + (ev.at ? " " + fmtTime(ev.at) : "") }));
  }
  box.append(btn("OK", doAck, "primary", { id: "ack" }));
  return box;
}

function viewList() {
  const l = S.list;
  const wrap = el("div", { class: "panel" });
  wrap.append(tabsEl(), receiptEl);
  const area = el("div", { class: "list-area" });
  const items = S.data && S.data.lists ? S.data.lists[l] || [] : [];
  const note = LIST_NOTES[S.facet] && LIST_NOTES[S.facet][l];
  if (note) for (const line of note) area.append(el("p", { class: "list-note", text: line }));
  if (!items.length) area.append(el("div", { class: "empty", text: "Nothing here yet." }));
  const fields = specFields(l);
  const mainF = (fields.find((f) => f.required && f.type === "text") || fields.find((f) => f.type === "text") || fields[0]).name;
  for (const it of items) {
    const sub = fields
      .filter((f) => f.name !== mainF && it[f.name])
      .map((f) => String(it[f.name]))
      .join(" - ");
    const label = String(it[mainF] || "");
    area.append(
      el(
        "div",
        { class: "item" },
        el("div", { class: "text" }, el("div", { class: "main", text: label }), sub ? el("div", { class: "sub", text: sub }) : null),
        el(
          "div",
          { class: "actions" },
          btn("Edit", () => openForm(l, "set", it), "", { "aria-label": "Edit " + label }),
          btn("Remove", () => doRemove(l, it), "", { "aria-label": "Remove " + label })
        )
      )
    );
  }
  wrap.append(area, el("div", { class: "row" }, btn(listLabels(l).add_label || "Add", () => openForm(l, "add", null), "primary", { id: "add" })), footerEl());
  renderReceipt();
  return wrap;
}

function tabsEl() {
  const t = el("div", { class: "tabs", role: "tablist", "aria-label": facetTitle() });
  for (const l of currentLists()) {
    t.append(
      el("button", {
        type: "button",
        class: "pill",
        role: "tab",
        "aria-selected": l === S.list ? "true" : "false",
        text: listTitle(l),
        onclick: () => {
          S.list = l;
          setView("list");
        },
      })
    );
  }
  return t;
}

// ---------- delete all of a facet (plans, health; the journal has its own in journal.js) -- BL#22532 ----------
// A fresh passkey tap bound to purpose "erase", ONLY in the pod's own tab (a tap in BasalMind's frame, or one with no crossOrigin field, is refused by the pod). In the frame the person is sent to the pod's tab.
const E = { asking: false, error: "" };
const ERASE_COPY = {
  names: { plans: "plans", health: "health notes", journal: "journal entries" },
  button: (f) => "Delete all my " + (ERASE_COPY.names[f] || "entries"),
  ask: (f) => "Delete all your " + (ERASE_COPY.names[f] || "entries") + "? This cannot be undone here. Cloudflare keeps recovery copies for up to 30 days. Your settings (for example what your Cloudflare AI may read) are kept. Your own chat messages that mention them stay; the AI replies built on them are removed.",
  yes: "Delete all",
  no: "Keep them",
  fail: "Nothing was deleted. Try again.",
  unsure: "We could not confirm it was deleted. Look at your list, then try again.",
  open_tab: "To delete everything here, open your pod in its own tab.",
  open_btn: "Open my pod",
};
async function doEraseFacet() {
  E.error = "";
  try {
    await eraseAll();
    E.asking = false;
  } catch (e) {
    E.error = e && e.unconfirmed ? ERASE_COPY.unsure : ERASE_COPY.fail;
  }
  render();
}
function eraseBlock() {
  if (S.facet === "journal" || !ERASE_COPY.names[S.facet]) return [];      // the journal's own Delete all lives in its list
  if (FRAMED) return [el("span", { class: "note", text: ERASE_COPY.open_tab }), btn(ERASE_COPY.open_btn, () => send({ type: "open_pod_tab", facet: S.facet }), "link", { id: "erase-open-tab" })];
  if (!E.asking) return [btn(ERASE_COPY.button(S.facet), () => { E.asking = true; E.error = ""; render(); }, "link", { id: "erase" })];
  return [
    el("p", { class: "note", id: "erase-ask", text: ERASE_COPY.ask(S.facet) }),
    el("span", { class: "row" }, btn(ERASE_COPY.yes, doEraseFacet, "danger", { id: "erase-yes" }), btn(ERASE_COPY.no, () => { E.asking = false; E.error = ""; render(); }, "", { id: "erase-no" })),
  ];
}

function footerEl() {
  return el(
    "div",
    { class: "footer" },
    btn("Lock", doLock, "link"),
    btn("Devices", doDevices, "link"),
    FRAMED && QUIET_FACETS.includes(S.facet) ? null : btn("Add a device", doAddDevice, "link"),
    FRAMED ? null : btn(X.busy ? EXPORT_COPY.busy : EXPORT_COPY.button, doExport, "link", { id: "download-all", disabled: X.busy }),
    FRAMED ? null : el("span", { class: "note", text: EXPORT_COPY.undo_note }),
    !FRAMED && X.error ? el("span", { class: "error", role: "alert", id: "export-error", text: X.error }) : null,
    ...eraseBlock(),
    !FRAMED && E.error ? el("span", { class: "error", role: "alert", id: "erase-error", text: E.error }) : null,
    !FRAMED && X.url ? el("span", { class: "row", id: "export-ready" }, el("span", { text: EXPORT_COPY.ready }), el("a", { id: "export-save", class: "link", href: X.url, download: "my-pod-data.jsonl", text: EXPORT_COPY.save, onclick: () => setTimeout(exportDone, 60000) })) : null
  );
}

// ---------- receipts ----------
const HOURS = Math.round(UNDO_WINDOW_MS / 3600000);
function receiptText(r) {
  // an undone new entry or edit: the words taken back are still in the Undo copy
  if (r.undone && QUIET_FACETS.includes(S.facet) && r.kind !== "remove") return r.forgotten ? "Undone. It can't be brought back here." : "Undone. A copy is kept for " + HOURS + " hours.";
  if (r.undone) return "Undone.";
  if (r.kind === "remove" && QUIET_FACETS.includes(S.facet)) return r.forgotten ? "Deleted. It can't be brought back here." : "Deleted. A copy is kept for " + HOURS + " hours.";
  if (r.kind === "set" && QUIET_FACETS.includes(S.facet)) return r.forgotten ? "Saved. The earlier wording can't be brought back here." : "Saved. The earlier wording is kept for " + HOURS + " hours.";
  return "Saved to your " + noun() + ".";
}
function renderReceipt() {
  receiptEl.textContent = "";
  const r = S.receipt;
  if (!r) return;
  receiptEl.classList.toggle("error", !!r.error);
  if (r.error) {
    receiptEl.textContent = r.error;
    return;
  }
  receiptEl.append(document.createTextNode(receiptText(r) + " "));
  if (r.expired || r.forgotten) return;
  const quiet = QUIET_FACETS.includes(S.facet);
  if (r.undone) {
    if (quiet && r.kind !== "remove") receiptEl.append(btn("Delete now", doForget, "link", { id: "forget" }));
    return;
  }
  receiptEl.append(btn("Undo", doUndo, "link", { id: "undo" }));
  if (quiet && r.kind !== "add") receiptEl.append(btn(r.kind === "remove" ? "Delete now" : "Delete the old wording now", doForget, "link", { id: "forget" }));
}
function setReceipt(r) {
  clearTimeout(undoTimer);
  S.receipt = r;
  if (r && !r.error && Number.isFinite(UNDO_WINDOW_MS)) {
    undoTimer = setTimeout(() => {
      if (S.receipt === r) {
        r.expired = true;
        renderReceipt();
      }
    }, UNDO_WINDOW_MS);
  }
  renderReceipt();
}

// ---------- unlock / lock ----------
const NO_KEY_HERE = "This device has no key for your pod yet. On a device that has one, use Add a device.";
// BL#22206: the browser answers NotAllowedError when this device holds no pod key (or the sheet was closed; it does not say which), so point to Add a device,
// which is started on a device that already has a key (the pod key is bound to this pod's own host, not to BasalMind sign-in)
function keyFailMsg(e) {
  return e && e.name === "NotAllowedError" ? NO_KEY_HERE : "That didn't work. Try again.";
}
async function assertion(begin) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: fromB64u(begin.challenge),
      rpId: begin.rp_id,
      userVerification: "required",
      allowCredentials: [],
      timeout: begin.timeout_ms,
      // BL#22206: offer this device's own key first, then a phone by QR; a browser that does not know hints ignores them
      hints: ["client-device", "hybrid"],
    },
  });
  const r = cred.response;
  return {
    challenge: begin.challenge,
    credential_id: toB64u(cred.rawId),
    client_data_json: toB64u(r.clientDataJSON),
    authenticator_data: toB64u(r.authenticatorData),
    signature: toB64u(r.signature),
  };
}

async function doUnlock() {
  S.msg = "";
  const b = document.getElementById("unlock");
  if (b) b.disabled = true;
  let begin;
  try {
    begin = await api("/panel/api/unlock/begin");
  } catch (e) {
    return fail(e, doUnlock);
  }
  let a;
  try {
    a = await assertion(begin);
  } catch (e) {
    S.msg = keyFailMsg(e);
    return setView("locked");
  }
  let out;
  try {
    out = await api("/panel/api/unlock/finish", { body: a });
  } catch (e) {
    if (e instanceof ApiError) {
      S.msg = "That didn't work. Try again.";
      return setView("locked");
    }
    return fail(e, doUnlock);
  }
  token = out.token;
  S.summary = out.summary || null;
  send({ type: "state", state: "unlocked" });
  setView("summary");
}

function fail(e, retry) {
  if (e instanceof NetError) {
    S.retry = retry;
    return setView("down");
  }
  S.msg = "Something went wrong. Try again.";
  setView(token ? "list" : "locked");
}

async function doAck() {
  await guarded(async () => {
    await api("/panel/api/summary/ack", { auth: true, body: {} });
  }, doAck);
  if (token) loadFacet();
}

async function doLock() {
  if (token) {
    try {
      await api("/panel/api/lock", { auth: true, body: {} });
    } catch (e) {
      /* drop the token anyway */
    }
  }
  S.msg = "";
  token ? dropToken() : setView("locked");
}

// ---------- facet data ----------
async function loadFacet() {
  const r = await guarded(() => api("/panel/api/facet/" + S.facet, { method: "GET", auth: true }), loadFacet);
  if (!r) return;
  S.data = r;
  if (S.facet === "journal") smartLoad();
  if (S.facet === "journal" || S.facet === "plans") readModeLoad();
  const lists = currentLists();
  if (!S.list || !lists.includes(S.list)) S.list = lists[0];
  setView(S.form ? "form" : "list");
}

// ---------- add / edit form ----------
function newForm(list, mode, item) {
  const values = {};
  if (!item && S.facet === "journal") values.day = journal.today();
  if (item) for (const f of specFields(list)) if (item[f.name] != null) values[f.name] = f.name === "ai_may_read" || f.name === "ai_off_limits" ? !!item[f.name] : String(item[f.name]);
  const stored = { ai_may_read: !!(item && item.ai_may_read), ai_off_limits: !!(item && item.ai_off_limits) };
  return { list, mode, itemId: item ? item.id : crypto.randomUUID(), values, stored, error: "", saving: false, attempt: null };
}
function openForm(list, mode, item) {
  S.list = list;
  S.form = newForm(list, mode, item);
  setView("form");
  if (READ_MODE_FACETS.includes(S.facet)) readModeLoad();      // another device may have changed it (R1 H2)
}

function viewForm() {
  const F = S.form;
  const l = F.list;
  const isJournal = S.facet === "journal";
  const wrap = el("div", { class: isJournal ? "panel journal-form" : "panel" });
  if (!isJournal) wrap.append(el("h2", { text: (F.mode === "add" ? listLabels(l).add_label || "Add" : "Edit") + " - " + listTitle(l) }));
  const form = el("form", { class: "form", novalidate: true });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    doSave();
  });
  const err = el("div", { class: "error", role: "alert", "aria-live": "assertive" });
  err.textContent = F.error;
  const prompts = isJournal ? journal.promptField(F) : null;
  // The person's own yes for any AI, per entry, first in the form so it is on screen without scrolling. Shown where the pod has an AI at all.
  // R1 H1/H2/N4: a journal or plans form waits for the pod's mode (every save names it), with or without an AI. "mixed" must be chosen again first.
  if (READ_MODE_FACETS.includes(S.facet) && (!readMode.loaded || readMode.mode === "mixed")) {
    const failed = readMode.failed || readMode.mode === "mixed";
    form.append(el("p", { class: "journal-note", role: failed ? "alert" : "status", id: "read-mode-wait",
      text: readMode.mode === "mixed" ? READ_MODE_TEXT.mixed : readMode.failed ? READ_MODE_UNKNOWN : READ_MODE_LOADING }),
      readMode.failed ? btn("Try again", readModeLoad, "link", { id: "read-mode-retry" }) : null);
    wrap.append(form);
    return wrap;
  }
  if (isJournal && smart.available) {
    for (const field of visibleFlags(readMode.mode)) {
      const mark = markSwitch(el, field === "ai_off_limits" ? OFF_LIMITS_LABEL : MARK_LABEL, !!F.values[field], (on) => { F.values[field] = on; }, field);
      form.append(el("div", { class: "journal-markrow" }, mark));
    }
  }
  for (const f of specFields(l)) {
    if (f.name === "ai_may_read" || f.name === "ai_off_limits") continue;      // the switch above
    if (prompts && f.name === "prompt") {
      form.append(prompts.node);
      continue;
    }
    const label = fieldLabel(l, f.name);
    const id = "f_" + f.name;
    if (f.type === "enum") {
      const group = el("div", { class: "field", role: "group", "aria-labelledby": id + "_l" }, el("span", { class: "lbl", id: id + "_l", text: label + (f.required ? "" : " (optional)") }));
      const pills = el("div", { class: "pills" });
      for (const v of [...f.values].sort()) {
        pills.append(
          el("button", {
            type: "button",
            class: "pill",
            "data-field": f.name,
            "data-value": v,
            "aria-pressed": F.values[f.name] === v ? "true" : "false",
            text: cap(v.replace(/_/g, " ")),
            onclick: () => {
              F.values[f.name] = F.values[f.name] === v && !f.required ? "" : v;
              for (const p of pills.children) p.setAttribute("aria-pressed", p.getAttribute("data-value") === F.values[f.name] ? "true" : "false");
              if (prompts && f.name === "thing") prompts.draw();
            },
          })
        );
      }
      group.append(pills);
      form.append(group);
    } else {
      const long = f.max > 500;
      const quiet = S.facet === "journal" ? PRIVATE_INPUT : { autocomplete: "off" };
      const inp = long ? el("textarea", { id, "data-field": f.name, maxlength: f.max, rows: 8, ...quiet })
        : el("input", { type: "text", id, "data-field": f.name, maxlength: f.max, ...quiet });
      inp.value = F.values[f.name] || "";
      const count = isJournal && long ? el("p", { class: "journal-note journal-count" }) : null;
      const counted = () => {
        if (!count) return;
        const left = Math.max(0, f.max - inp.value.length);
        count.setAttribute("aria-live", left % 100 === 0 && left < f.max ? "polite" : "off");      // a screen reader hears each hundred, not each key
        count.textContent = left + " characters left";
      };
      // compositionend too: some phone keyboards and dictation finish their words without a last "input".
      for (const type of ["input", "compositionend"]) inp.addEventListener(type, () => {
        F.values[f.name] = inp.value;
        counted();
      });
      counted();
      // With a phone's keyboard open the frame is short: the text box comes into view, Save stays pinned above it.
      if (isJournal && long) inp.addEventListener("focus", () => setTimeout(() => { if (document.activeElement === inp && !F.error) inp.scrollIntoView({ block: "nearest" }); }, 300));      // never over an error message
      const cls = !isJournal ? "field" : long ? "field journal-textfield" : f.name === "day" ? "field journal-day" : "field";
      const lab = el("label", { for: id, text: label + (f.required ? "" : " (optional)") });
      form.append(el("div", { class: cls }, count ? el("div", { class: "journal-labelrow" }, lab, count) : lab, inp,
        isJournal && long ? el("p", { class: "journal-note", text: VOICE_TIP }) : null, isJournal && long ? el("p", { class: "journal-note", text: VOICE_WHO }) : null));
    }
  }
  const save = el("button", { type: "submit", class: "primary", id: "save", text: "Save", disabled: F.saving });
  const cancel = btn("Cancel", () => {
    S.form = null;
    setView("list");
  });
  if (isJournal) {      // Save and Cancel stay at the top, so neither the phone's keyboard nor a long entry hides them
    form.prepend(el("div", { class: "journal-formbar" }, cancel, el("h2", { text: F.mode === "add" ? "Write an entry" : "Edit entry" }), save), err, journal.flagBox());
    wrap.append(form, receiptEl, journal.formFoot(F));
  } else {
    form.append(err, el("div", { class: "row" }, save, cancel));
    wrap.append(form, receiptEl);
  }
  renderReceipt();
  queueMicrotask(() => {
    if (F.error) return err.scrollIntoView({ block: "center" });
    const first = form.querySelector("textarea, input[type=text]");
    if (first && !first.value) first.focus();
  });
  return wrap;
}

async function doSave() {
  const F = S.form;
  if (!F || F.saving) return;
  const l = F.list;
  if (S.facet === "journal") journal.submitted(F.values.text || "");
  const value = {};
  for (const f of specFields(l)) {
    if (f.name === "ai_may_read" || f.name === "ai_off_limits") {
      value[f.name] = !!F.values[f.name];
      continue;
    }
    const v = (F.values[f.name] || "").trim();
    if (!v) {
      if (f.required) {
        F.error = "Fill in: " + fieldLabel(l, f.name);
        const bad = document.querySelector('[data-field="' + f.name + '"]');
        document.querySelector(".error[role=alert]").textContent = F.error;
        if (bad && (bad.tagName === "INPUT" || bad.tagName === "TEXTAREA")) bad.focus({ preventScroll: true });
        const jf = document.querySelector(".panel.journal-form");
        if (jf) jf.scrollTop = 0;      // the error and the safety box lead the form: both are on screen, under Save and over the 911 line
        return;
      }
      continue;
    }
    value[f.name] = v;
  }
  if (S.facet === "journal" && !/^\d{4}-\d{2}-\d{2}$/.test(value.day)) {
    F.error = "Use the date as YYYY-MM-DD.";
    document.querySelector(".error[role=alert]").textContent = F.error;
    document.querySelector('[data-field="day"]').focus({ preventScroll: true });
    document.querySelector(".panel.journal-form").scrollTop = 0;
    return;
  }
  const flagged = READ_MODE_FACETS.includes(S.facet);
  let body;
  if (flagged) {
    const text = Object.fromEntries(Object.entries(value).filter(([k]) => k !== "ai_may_read" && k !== "ai_off_limits"));
    const b = formSaveBody({ add: F.mode === "add", list: l, id: F.itemId, value: text, stored: F.stored, now: F.values, mode: readMode.loaded ? readMode.mode : null });
    if (!b) return;      // the form drew no Save for this (above)
    body = { receipt_id: "", ...b };
  } else {
    body = { receipt_id: "", ops: [F.mode === "add" ? { op: "add", list: l, id: F.itemId, value } : { op: "set", list: l, id: F.itemId, value }] };
  }
  const key = JSON.stringify(body);
  if (!F.attempt || F.attempt.key !== key) F.attempt = { key, receipt_id: crypto.randomUUID() };
  body.receipt_id = F.attempt.receipt_id;
  F.saving = true;
  F.error = "";
  const sb = document.getElementById("save");
  if (sb) sb.disabled = true;
  let out;
  try {
    out = await api("/panel/api/facet/" + S.facet + "/ops", { auth: true, body });
  } catch (e) {
    F.saving = false;
    if (e instanceof ApiError && e.status === 401) return;
    if (e instanceof ApiError && e.status === 409 && e.code === "mode_changed") {      // drawn for another mode: show the right switches, keep the words
      F.error = READ_MODE_CHANGED;
      await readModeLoad();
      return render();
    }
    F.error = e instanceof NetError ? "Your private space isn't answering right now." : "Couldn't save. Try again.";
    return render();
  }
  S.form = null;
  const r = { kind: F.mode === "add" ? "add" : "set", receipt_id: out.receipt_id, op_id: out.op_ids[0], undone: false, expired: false };
  setReceipt(r);
  send({ type: "saved", facet: S.facet, op_id: out.op_ids[0] });
  await refreshQuiet();
}

async function refreshQuiet() {
  try {
    S.data = await api("/panel/api/facet/" + S.facet, { method: "GET", auth: true });
    setView("list");
  } catch (e) {
    if (e instanceof NetError) {
      S.retry = loadFacet;
      setView("down");
    } else if (token) setView("list");
  }
}

async function doRemove(list, item) {
  const body = { receipt_id: crypto.randomUUID(), ops: [{ op: "remove", list, id: item.id }] };
  let out;
  try {
    out = await api("/panel/api/facet/" + S.facet + "/ops", { auth: true, body });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return false;
    setReceipt({ error: e instanceof NetError ? "Your private space isn't answering right now." : "Couldn't remove. Try again." });
    return false;
  }
  setReceipt({ kind: "remove", receipt_id: out.receipt_id, op_id: out.op_ids[0], undone: false, expired: false });
  send({ type: "saved", facet: S.facet, op_id: out.op_ids[0] });
  await refreshQuiet();
  return true;
}

async function doUndo() {
  const r = S.receipt;
  if (!r || r.undone || !r.receipt_id) return;
  let out;
  try {
    out = await api("/panel/api/facet/" + S.facet + "/undo", { auth: true, body: { receipt_id: r.receipt_id } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    if (e instanceof ApiError && e.status === 410) r.expired = true;
    setReceipt(
      Object.assign({}, r, {
        error: e instanceof ApiError && e.code === "not_latest" ? "Can't undo: that was changed again." : e instanceof ApiError && e.status === 410 ? "It's too late to undo that." : e instanceof NetError ? "Your private space isn't answering right now." : "Couldn't undo. Try again.",
      })
    );
    return;
  }
  const opId = (out.op_ids && out.op_ids[0]) || r.op_id;
  r.undone = true;
  if (out.receipt_id) r.receipt_id = out.receipt_id;      // Delete now after an Undo names the undo's own receipt
  setReceipt(r);
  send({ type: "undone", facet: S.facet, op_id: opId });
  await refreshQuiet();
}

async function doForget() {
  const r = S.receipt;
  if (!r || r.forgotten || !r.receipt_id) return;
  try {
    await api("/panel/api/facet/" + S.facet + "/forget", { auth: true, body: { receipt_id: r.receipt_id } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    setReceipt(Object.assign({}, r, { error: "Couldn't delete that copy now. Try again." }));
    return;
  }
  setReceipt(Object.assign({}, r, { forgotten: true, error: "" }));
}

// ---------- devices ----------
// Back from the "add a device" tab: the open list reads itself again, so the new device shows.
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.view === "devices") doDevices(); });

async function doDevices() {
  const r = await guarded(() => api("/panel/api/passkeys", { method: "GET", auth: true }), doDevices);
  if (!r) return;
  S.passkeys = r.passkeys || [];
  S.msg = "";
  setView("devices");
}

function viewDevices() {
  const wrap = el("div", { class: "panel" }, el("h2", { text: "Devices" }));
  const list = S.passkeys || [];
  const area = el("div", { class: "list-area" });
  for (const p of list) {
    const sub = "Added " + fmtTime(p.created_at) + (p.last_used_at ? ". Last used " + fmtTime(p.last_used_at) : "");
    const row = el(
      "div",
      { class: "dev" },
      el("div", { class: "text" }, el("div", { class: "main", text: (p.current ? "This device" : "Device") + " (" + p.id_hint + ")" }), el("div", { class: "sub", text: sub }))
    );
    if (list.length > 1) row.append(btn("Remove", () => doRemoveDevice(p), "danger", { "aria-label": "Remove device " + p.id_hint }));
    area.append(row);
  }
  wrap.append(area, el("div", { class: "error", role: "alert", text: S.msg }), el("div", { class: "row" }, btn("Back", () => setView("list"))), footerEl());
  return wrap;
}

async function doRemoveDevice(p) {
  S.msg = "";
  let begin;
  try {
    begin = await api("/panel/api/passkeys/remove/begin", { auth: true, body: {} });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    S.msg = e instanceof NetError ? "Your private space isn't answering right now." : "Couldn't remove that device.";
    return render();
  }
  let a;
  try {
    a = await assertion(begin);
  } catch (e) {
    S.msg = keyFailMsg(e);      // remove-device signs with this device's key too (BL#22206)
    return render();
  }
  try {
    await api("/panel/api/passkeys/remove", { auth: true, body: { remove: p.id, assertion: a } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    S.msg = e instanceof ApiError && e.code === "last_passkey" ? "You can't remove your last device." : e instanceof NetError ? "Your private space isn't answering right now." : "Couldn't remove that device.";
    return render();
  }
  doDevices();
}

function doAddDevice() {
  if (FRAMED) {
    send({ type: "add_device" });
    S.msg = "Continue on the window that opens";
    receiptEl.classList.remove("error");
    receiptEl.textContent = S.msg;
    const dm = document.querySelector(".panel .error[role=alert]");
    if (dm && S.view === "devices") dm.textContent = S.msg;
  } else {
    location.assign("/setup/add#back=" + encodeURIComponent(S.facet));
  }
}

// ---------- journal (cutback-journal-1) ----------
async function eraseAll() {
  const base = "/panel/api/facet/" + S.facet + "/erase";
  const begin = await api(base + "/begin", { auth: true, body: {} });
  const a = await assertion(begin);
  try {
    await api(base, { auth: true, body: { assertion: a }, timeout: ERASE_TIMEOUT_MS });
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw e;      // refused: nothing was deleted
    // no clear answer: look before saying anything
    let left;
    try {
      left = Object.values((await api("/panel/api/facet/" + S.facet, { method: "GET", auth: true })).lists).flat();      // any list of the facet
    } catch (again) {
      throw Object.assign(new Error("unconfirmed"), { unconfirmed: true });
    }
    if (left.length) throw e;
  }
  S.form = null;
  setReceipt(null);
  await refreshQuiet();
}
// ---------- smarter search (the person's own Workers AI; src/journal_smart.js) ----------
const SMART_WAIT_MS = 900;      // after the last key: the model is never asked per keystroke
const SMART_TIMEOUT_MS = 30000;
const smart = { available: false, on: false, q: "", ids: [], stopped: false, error: false };
let smartAsk = null, smartTimer = null;
function smartReset() {
  clearTimeout(smartTimer);
  Object.assign(smart, { available: false, on: false, q: "", ids: [], stopped: false, error: false });
  smartAsk = null;
}
const smartApi = (path, opts) => api("/panel/api/facet/journal/" + path, { auth: true, ...opts });
async function smartLoad() {
  try {
    Object.assign(smart, await smartApi("smart", { method: "GET" }));
  } catch (e) {
    return;      // no switch: word search works as before
  }
  if (S.view === "list") render();
}
async function smartSet(body) {
  try {
    Object.assign(smart, await smartApi("smart", { body }), { q: "", ids: [], stopped: false, error: false });
  } catch (e) {
    smart.error = true;
  }
  if (S.view === "list") render();
}
function smartToggle() {
  if (smart.on) {
    send({ type: "smart_search_off" });
    smartSet({ on: false });
  } else {
    smartAsk = crypto.randomUUID();
    send({ type: "smart_search_ask", nonce: smartAsk });
  }
}
function smartAgreed(m) {
  if (!smartAsk || m.nonce !== smartAsk || !token) return;
  smartAsk = null;
  smartSet({ on: true, version: m.version });
}
function smartQuery(q) {
  clearTimeout(smartTimer);
  const text = q.trim();
  if (!smart.on || text.length < 3 || journal.flags(text)) return;
  smartTimer = setTimeout(async () => {
    let out;
    try {
      out = await smartApi("search", { body: { q: text }, timeout: SMART_TIMEOUT_MS });
    } catch (e) {
      out = { ids: [], stopped: true };
    }
    Object.assign(smart, { q: text, ids: out.ids || [], stopped: !!out.stopped });
    if (S.view === "list") journal.redrawList();
  }, SMART_WAIT_MS);
}
// ---------- what the person's own AI may read (src/ai_read_mode.js; DESIGN-SEAMLESS P2/P3) ----------
// Read with the session; changed only with a fresh passkey tap here, bound to the chosen mode. Nothing from BasalMind's page can change it.
const READ_MODE_FACETS = ["journal", "plans"];
const readMode = { mode: null, loaded: false, failed: false, busy: false, error: false };
async function readModeLoad() {
  try {
    readMode.mode = (await api("/panel/api/ai-read-mode", { method: "GET", auth: true })).mode;
    readMode.loaded = true;
    readMode.failed = false;
  } catch (e) {
    readMode.loaded = false;      // no switch is drawn and nothing is saved: never guess the mode (R1 H1/H2)
    readMode.failed = true;
  }
  render();
}
async function readModeChange(mode) {
  if (readMode.busy) return;
  readMode.busy = true;
  readMode.error = false;
  render();
  try {
    const begin = await api("/panel/api/ai-read-mode/begin", { auth: true, body: { mode } });
    const a = await assertion(begin);
    readMode.mode = (await api("/panel/api/ai-read-mode", { auth: true, body: { mode, assertion: a } })).mode;
  } catch (e) {
    readMode.error = true;
  }
  readMode.busy = false;
  await readModeLoad();      // show what the pod says, not what was asked
}

// ---------- download all my data (src/index.js /panel/api/export; pod-export-1) ----------
// Facet-neutral: one button in the footer of the pod's own tab (never in BasalMind's frame), for every facet. A fresh passkey tap bound to purpose "export"; the file goes to this
// browser and nowhere else. Once the file is ready the person taps "Save my file": a download started after a passkey prompt and a long fetch can be refused (iPhone Safari), a tap is not.
const EXPORT_WAIT_MS = 120000;
const X = { busy: false, error: "", url: null };
const EXPORT_COPY = {
  button: "Download all my data",
  busy: "Preparing your file...",
  save: "Save my file",
  ready: "Your file is ready.",
  undo_note: "Changes from the last 24 hours that you can still undo are not included.",
  refused: "The pod did not give your file. It needs a fresh tap on this device. Nothing was downloaded. Try again.",
  net: "The connection dropped or took too long, so no file was made. Nothing was downloaded. Try again.",
};
function exportDone() {
  if (X.url) URL.revokeObjectURL(X.url);
  X.url = null;
}
async function doExport() {
  if (X.busy) return;
  exportDone();
  X.busy = true;
  X.error = "";
  render();
  try {
    const begin = await api("/panel/api/export/begin", { auth: true, body: {} });
    const a = await assertion(begin);
    const text = await api("/panel/api/export", { auth: true, body: { assertion: a }, raw: true, timeout: EXPORT_WAIT_MS });
    X.url = URL.createObjectURL(new Blob([text], { type: "text/jsonl" }));
  } catch (e) {
    X.error = e instanceof NetError ? EXPORT_COPY.net : EXPORT_COPY.refused;
  }
  X.busy = false;
  render();
}

const journal = makeJournal({
  smart, framed: FRAMED, smartToggle, smartQuery, readMode, readModeChange, readModeLoad, openPodTab: () => send({ type: "open_pod_tab", facet: S.facet }),
  topUrl: "/open/journal",
  el, btn, render: () => render(), footer: () => footerEl(), receipt: () => { renderReceipt(); return receiptEl; },
  items: () => (S.data && S.data.lists ? S.data.lists.entries || [] : []),
  add: () => openForm("entries", "add", null), edit: (it) => openForm("entries", "set", it), remove: (it) => doRemove("entries", it), eraseAll,
});

// ---------- plans (cutback-journal-1) ----------
// One write; null when saved, else why not. The receipt, Undo and Delete now are the journal's.
async function writeOp(opOrOps, receipt_id) {
  const ops = Array.isArray(opOrOps) ? opOrOps : [opOrOps];
  const op = ops[0];
  let out;
  try {
    out = await api("/panel/api/facet/plans/ops", { auth: true, body: { receipt_id, ops, mode: readMode.mode } });
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.code === "mode_changed") { await readModeLoad(); return "mode_changed"; }
    return e instanceof NetError ? "network" : "refused";
  }
  setReceipt({ kind: op.op, receipt_id: out.receipt_id, op_id: out.op_ids[0], undone: false, expired: false });
  send({ type: "saved", facet: "plans", op_id: out.op_ids[0] });
  await refreshQuiet();
  return null;
}
const plans = makePlans({
  el, btn, send, framed: FRAMED, readMode, readModeLoad, readModeChange, openPodTab: () => send({ type: "open_pod_tab", facet: "plans" }), topUrl: "/open/plans", render: () => render(), footer: () => footerEl(), tabs: () => tabsEl(), receipt: () => { renderReceipt(); return receiptEl; },
  items: (thing) => (S.data && S.data.lists ? S.data.lists[thing] || [] : []),
  write: writeOp, remove: (thing, item) => doRemove(thing, item),
});

// ---------- start ----------
render();
send({ type: "ready", v: 1 });
send({ type: "state", state: "locked" }); // every load starts locked (no token survives a reload)
