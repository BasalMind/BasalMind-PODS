// Own-AI chat FRAME logic (the BasalMind iframe at /chat, FRAME-CONTRACT.md v2). ONE frame, a fixed size set by BasalMind's page from its own layout, draws the whole conversation AND the
// box the person types in. The person's words always start HERE: the pod draws them itself, registers a one-time nonce for them with its own server, and only then tells the page
// (`submit`). BasalMind checks the message and signs the turn WITH that nonce; the pod answers only a turn that matches an intent it registered, so BasalMind cannot ask the AI a question
// the person did not type. Nothing goes out to the page except what the person's own tap causes (submit, fallback, open_pod_tab, report): no done, no height, no state, no error, no timing.
// In: turn, rules, lock, say. `say` is one reply of BasalMind's own, drawn labelled BASALMIND, display-only: never stored, never given to the model, never able to change pod state.
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
const TURN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const isStr = (v, min, max) => typeof v === "string" && v.length >= min && v.length <= max;
export const TURN_TIMEOUT_MS = 40_000;      // longer than the pod's own limit for the model
export const CORE_WAIT_MS = 60_000;      // how long the frame waits for BasalMind to answer or hand the turn over before it says so
export const TEXT_MAX = 4000;
export const RULES_SETTLE_MS = 8_000;      // a turn waits this long at most for the rules post that came before it
export const RULES_TIMEOUT_MS = 20_000;
export const REPORT_ANSWER_MAX = 12000;
export const REPORT_LINE = "Send this answer and your question to BasalMind so we can fix it. We keep it for 30 days and use it only to improve how your Cloudflare AI is set up. We never use it to train AI models.";
export const SAY_MAX = 4000;
export const ITEMS_MAX = 200;
// A signed turn of the pod's largest size (src/chat_handoff.js MAX_PAYLOAD_BYTES, 64,000 bytes) as unpadded base64url: the bound verifyHandoff applies.
export const TURN_PAYLOAD_MAX = 85_334;
const SHAPES = {
  turn: (d) => typeof d.turn_id === "string" && TURN_RE.test(d.turn_id) && isStr(d.payload, 1, TURN_PAYLOAD_MAX) && isStr(d.signature, 1, 400) && ["type", "turn_id", "payload", "signature"],
  rules: (d) => isStr(d.file, 1, 300_000) && ["type", "file"],
  lock: () => ["type"],
  say: (d) => isStr(d.text, 1, SAY_MAX) && (d.id === undefined || (typeof d.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(d.id))) && (d.re === undefined || (typeof d.re === "string" && NONCE_RE.test(d.re)))
    && ["type", "text", ...(d.id === undefined ? [] : ["id"]), ...(d.re === undefined ? [] : ["re"])],
};

export function parseIn(d) {
  if (!d || typeof d !== "object" || Array.isArray(d) || typeof d.type !== "string" || !Object.hasOwn(SHAPES, d.type)) return null;
  const keys = SHAPES[d.type](d);
  return keys && Object.keys(d).length === keys.length && keys.every((k) => Object.hasOwn(d, k)) ? d : null;
}

// d: { el, btn, send, api, render, isLost, unlocked, nonce, abort, setTimer, clearTimer }. api(path, opts) rejects on any failure; isLost(e) = the session is gone.
export function makeChat(d) {
  const { el, btn } = d;
  const setTimer = d.setTimer || ((f, ms) => setTimeout(f, ms)), clearTimer = d.clearTimer || ((t) => clearTimeout(t));
  let reporting = null, reportReady = false, reportTimer = null, intent = null, items = [], held = null, loaded = false, loadFailed = false, busy = false, running = false, waiting = null, fail = null, clearing = false, error = "", gen = 0;
  const seen = new Set();

  const post = (path, body, timeout) => d.api(path, { body, auth: true, ...(timeout ? { timeout } : {}) });
  const SAY_KEEP = 20;      // BasalMind's lines kept on screen: the newest twenty
  const push = (item) => {
    items.push(item);
    while (items.length > ITEMS_MAX) items.shift();
    if (item.who === "basalmind") { const said = items.filter((x) => x.who === "basalmind"); if (said.length > SAY_KEEP) items.splice(items.indexOf(said[0]), 1); }
  };
  const seed = (turns) => turns.filter((t) => t && (t.role === "user" || t.role === "assistant" || t.role === "basalmind") && typeof t.text === "string" && t.text).map((t) => ({ who: t.role === "user" ? "me" : t.role === "basalmind" ? "basalmind" : "ai", text: t.text }));

  // The pod's own log. `reseed` draws it (after an unlock); otherwise only the held hash is refreshed, so BasalMind's lines already drawn stay.
  async function load(g, reseed) {
    const r = await d.api("/panel/api/chat/log", { method: "GET", auth: true });
    if (g !== gen) return false;
    held = r.held;
    if (reseed) { items = seed(r.turns); loaded = true; loadFailed = false; }
    return true;
  }
  async function open() {
    const g = gen;
    try {
      await load(g, true);
    } catch (e) {
      if (g !== gen || d.isLost(e)) return;
      loadFailed = true;      // the box stays shut and "Try again" is drawn: nothing is left hanging
    }
    d.render();
  }

  function endWait() {
    if (waiting) { clearTimer(waiting.timer); waiting = null; }
    busy = false;
  }
  function expire(g) {
    if (g !== gen || !waiting) return;
    waiting = null;
    busy = false;
    push({ who: "note", text: "BasalMind did not answer. Try sending it again." });
    d.render();
  }

  // The person tapped Send. -> true when it went out (the box is emptied), false when nothing happened (the words stay in the box).
  async function submit(raw, again, sameNonce) {
    const text = String(raw || "").trim();
    if (!text || text.length > TEXT_MAX || !loaded || busy || waiting || !d.unlocked()) return false;
    const g = gen;
    busy = true;
    error = "";
    fail = null;
    d.render();
    // The same words tried again reuse the same one-time number (the pod answers that with a plain success); the same number with other words is refused (409).
    if (sameNonce) intent = { text, nonce: sameNonce };      // "Try again" after need_bundle: the SAME one-time number, so the words are logged once
    else if (!intent || intent.text !== text) intent = { text, nonce: d.nonce() };
    const nonce = intent.nonce;
    try {
      await post("/panel/api/chat/intent", { nonce, text });      // the pod hashes it itself and logs it as the person's own words
    } catch (e) {
      if (g !== gen) return false;
      busy = false;
      error = "That was not sent. Try again.";
      d.render();
      return false;
    }
    if (g !== gen) return false;
    intent = null;
    if (!again) push({ who: "me", text });
    waiting = { text, nonce, intent: nonce, timer: setTimer(() => expire(g), CORE_WAIT_MS) };
    d.send({ type: "submit", nonce, text, held });
    d.render();
    return true;
  }

  // The intent the signed payload names (base64url JSON; the pod verifies the signature, this only pairs the turn with the message the frame waits on). null for anything odd.
  function signedIntent(payload) {
    try {
      const b = payload.replace(/-/g, "+").replace(/_/g, "/");
      const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) => c.charCodeAt(0))));
      return doc && typeof doc.intent === "string" ? doc.intent : null;
    } catch (e) {
      return null;
    }
  }
  // BasalMind's signed turn. It runs only when this frame is waiting for one (a turn nobody asked for is ignored, silently), and only once per turn_id.
  async function turn(m) {
    if (!waiting || !waiting.intent || !loaded || seen.has(m.turn_id)) return;
    if (signedIntent(m.payload) !== waiting.intent) return;      // a turn signed for another message is never run under this one
    seen.add(m.turn_id);
    const w = waiting;
    waiting = null;
    clearTimer(w.timer);
    const g = gen;
    running = true;
    d.render();
    let r = null;
    try {
      if (rulesPending) await Promise.race([rulesPending, new Promise((res) => setTimer(res, RULES_SETTLE_MS))]);      // rules first: the turn never runs on rules older than the ones just posted
      if (g !== gen) return;
      r = await post("/panel/api/chat/turn", { payload: m.payload, signature: m.signature, expect: w.nonce }, TURN_TIMEOUT_MS);      // the pod refuses a turn that is not for THIS message
    } catch (e) {
      /* the pod could not answer */
    }
    if (g !== gen) return;      // locked, signed out or cleared meanwhile: nothing from this turn is drawn
    running = false;
    busy = false;
    const status = r ? r.status : "unavailable";
    if (status === "reply" && typeof r.text === "string" && r.text) {
      push({ who: "ai", text: r.text, turn_id: m.turn_id, question: w.text });
      if (r.ai_line) push({ who: "ai", text: r.ai_line });
    } else if (status === "safety" && Array.isArray(r.lines) && r.lines.length) {
      push({ who: "ai", text: r.lines.join("\n"), help: true });
    } else if (status === "blocked" && r.line) {
      push({ who: "ai", text: r.line });
    } else {
      // never says why, EXCEPT the daily cap: "limit" comes from this pod's own counters (chat_turn.js DAILY_TURNS / DAILY_NEURONS), not from any entry,
      // and the person should know it is today's free allowance and when it comes back (Jonah via orchestrator 12-22, option a)
      fail = { text: w.text, nonce: w.nonce, retry: status === "need_bundle", limit: status === "limit" };
      if (status === "need_bundle") held = null;
    }
    await load(g, false).catch(() => {});      // refreshes the held hash only
    if (g === gen) d.render();
  }

  // The daily caps reset at 00:00 UTC (chat_turn.js reserveTurn keys them by the UTC date). Shown in the person's own clock. Words approved by Jonah 2026-12-22 ("yes to all").
  function limitLine(now) {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    let at = "";
    try { at = next.toLocaleTimeString([], { hour: "numeric", minute: next.getMinutes() ? "2-digit" : undefined, timeZoneName: "short" }); } catch { at = ""; }      // the person's own browser clock and zone
    return at ? `You've used today's free AI replies on your Cloudflare account. They reset at ${at}.`      // approved, Jonah 2026-12-22
      : "You've used today's free AI replies on your Cloudflare account. They reset at midnight UTC.";      // approved, Jonah 2026-12-22 (no zone known)
  }
  // One reply of BasalMind's own. Drawn labelled BASALMIND, kept only on screen.
  function say(m) {
    // a line ends the wait only when it is the ANSWER to it (`re` = the submit nonce, or the fallback token); a notice (report thanks, a chip answer) never does
    if (!running && waiting && m.re && m.re === waiting.nonce) endWait();
    const text = m.text.replace(/\r/g, "").replace(/^\s+|\s+$/g, "").replace(/\n[ \t]*(?:\n[ \t]*)+/g, "\n\n");      // no leading or trailing blank lines, no runs of blank lines: a line cannot scroll its label away
    if (!text) return;
    if (reporting) { pendingSay.push(text); return; }      // an open Report panel never moves under a finger: lines wait until it closes
    push({ who: "basalmind", text });      // `id` is allowed in the message but not used here: the live line is a stand-in, an opened pod draws the log's own BasalMind rows
    d.render();
  }
  let rulesPending = null;
  function rules(m) {
    const p = post("/panel/api/chat/rules", { file: m.file }, RULES_TIMEOUT_MS).catch(() => {}).then(() => { if (rulesPending === p) rulesPending = null; });      // a failure: the pod keeps the rules it has
    rulesPending = p;
    return p;
  }

  function askBasalMind() {
    if (!fail || busy) return;
    const { text, nonce: re } = fail;      // re: the intent nonce the words were logged under (BL#22546), so BasalMind's answer is filed under them
    fail = null;
    busy = true;
    const g = gen;
    const nonce = d.nonce();      // a token only to pair BasalMind's answer with this wait (`say.re`); not an intent
    waiting = { text, nonce, intent: null, timer: setTimer(() => expire(g), CORE_WAIT_MS) };      // a wait for BasalMind's own answer: NO signed turn can run under it
    d.send({ type: "fallback", text, nonce, ...(re ? { re } : {}) });
    d.render();
  }
  function tryAgain() {
    if (!fail || !fail.retry || busy) return;
    const { text, nonce } = fail;
    fail = null;
    submit(text, true, nonce);
  }

  async function clear() {
    clearing = false;
    const g = gen;
    try {
      await post("/panel/api/chat/clear", {});
      if (g !== gen) return;
      items = [];
      pendingSay.length = 0;      // lines that waited behind Report must not come back after the chat was deleted
      closeReport();
      fail = null;
      error = "";
    } catch (e) {
      if (g !== gen || d.isLost(e)) return;
      error = "The chat was not cleared. Try again.";
    }
    d.render();
  }

  const line = (it) => {
    if (it.who === "note") return el("p", { class: "chat-note", text: it.text });
    const who = it.who === "me" ? "Me" : it.who === "basalmind" ? "BasalMind" : "Your Cloudflare AI";
    const reportable = it.who === "ai" && it.turn_id && it.question && it.text.length <= REPORT_ANSWER_MAX && it.question.length <= TEXT_MAX;
    return el("div", { class: "turn turn-" + it.who, role: it.help ? "alert" : null }, el("span", { class: "who", text: who }), el("p", { class: "turn-text", text: it.text }),
      reportable && it.reportNote && reporting !== it ? el("p", { class: "chat-note", text: it.reportNote }) : null,
      reportable && it.reportOff ? null : reportable && reporting !== it ? btn("Report this answer", () => { openReport(it); d.render(); }, "link", { class: "link report-open" }) : null);
  };
  // What a report would send, shown in full first. Only Send posts anything. Clickjacking hardening (Jonah 12-22; the residual risk is in FRAME-CONTRACT.md):
  //  - Send stays off until the frame has been truly visible (IntersectionObserver v2 where there is one) for REPORT_HOLD_MS; the hold starts again on any change of that.
  //  - Send sits in one of nine cells of a 3x3 grid chosen with crypto.getRandomValues per opening, Cancel in another; the other seven cells are dead.
  //  - A tap on a dead cell is a miss and closes the panel; Cancel is always allowed; at most two openings per answer (one without IntersectionObserver v2); a Send closes Report for that answer.
  //  - The panel opens centred in the thread and at a random small vertical offset, never pinned to the scroll end.
  const REPORT_HOLD_MS = 1000, GRID = 9;
  const reportOpenings = () => (d.strictView && d.strictView() ? 2 : 1);      // with IntersectionObserver v2 (a covered or moved frame is caught) two openings; without it ONE
  const REPORT_MISSED = "That tap missed the buttons, so nothing was sent.", REPORT_CLOSED = "Report is closed for this answer and nothing was sent. You can report another answer.";
  const pick = (n) => { const lim = 256 - (256 % n); for (let i = 0; i < 64; i++) { const b = d.rand(); if (b < lim) return b % n; } return d.rand() % n; };      // no modulo bias
  const now = d.now || (() => Date.now());
  let needCentre = false, offset = 0, sendCell = 0, cancelCell = 1;
  function stopReportTimer() { if (reportTimer) { clearTimer(reportTimer); reportTimer = null; } }
  function startReportTimer() {
    stopReportTimer();
    reportReady = false;
    if (!reporting || !d.visible()) return;
    const g = gen;
    reportTimer = setTimer(() => { reportTimer = null; if (g === gen && reporting && d.visible()) { reportReady = true; d.render(); } }, REPORT_HOLD_MS);
  }
  function openReport(it) {
    if (it.reportOff || (it.reportOpens || 0) >= reportOpenings()) return;
    it.reportOpens = (it.reportOpens || 0) + 1;      // a miss, a Cancel and a Send all use up an opening
    it.reportNote = null;
    reporting = it;
    sendCell = pick(GRID);
    cancelCell = (sendCell + 1 + pick(GRID - 1)) % GRID;
    offset = pick(41);
    needCentre = true;
    startReportTimer();
  }
  const pendingSay = [];
  function closeReport() { reporting = null; reportReady = false; stopReportTimer(); for (const t of pendingSay.splice(0)) push({ who: "basalmind", text: t }); }
  // At most two openings per answer. Cancel is always allowed; a tap on a dead cell closes the panel with a line saying so. After the second opening ends without Send, Report is closed for that answer.
  function endOpening(note) {
    const it = reporting;
    closeReport();
    if (it) { it.reportNote = (it.reportOpens || 0) >= reportOpenings() ? REPORT_CLOSED : note; if ((it.reportOpens || 0) >= reportOpenings()) it.reportOff = true; }
    d.render();
  }
  function cancelReport() { endOpening(null); }
  const reportPanel = () => {
    const send = btn("Send", (ev) => sendReport(ev), "primary", { id: "report-send", disabled: !reportReady, "aria-label": "Send this answer and your question to BasalMind" });
    const cancel = btn("Cancel", () => cancelReport(), "link", { id: "report-cancel", "aria-label": "Cancel, send nothing" });
    const cells = [];
    // All nine cells can be reached with the keyboard: a dead one is a button too, and pressing it is a miss. Blind keystrokes then hit Send about 1 time in 9, like a blind tap.
    for (let i = 0; i < GRID; i++) cells.push(i === sendCell || i === cancelCell ? el("div", { class: "report-cell", "data-cell": String(i) }, i === sendCell ? send : cancel) : el("button", { type: "button", class: "report-cell", "data-cell": String(i), "aria-label": "Nothing here" }));
    const panel = el("div", { class: "turn turn-note report", role: "group", "aria-label": "Report this answer", "data-place": String(sendCell) },
      el("p", { class: "turn-text", id: "report-line", text: REPORT_LINE }),
      el("span", { class: "who", text: "Your question" }), el("p", { class: "turn-text", id: "report-question", text: reporting.question }),
      el("span", { class: "who", text: "The answer" }), el("p", { class: "turn-text", id: "report-answer", text: reporting.text }),
      el("div", { class: "report-grid" }, ...cells));
    if (panel.style) panel.style.marginTop = offset + "px";      // CSSOM, not a style attribute (CSP)
    // only a tap on a dead cell is a miss: taps on the words, text selection and the buttons themselves never are
    panel.addEventListener("click", (ev) => { const t = ev && ev.target; if (t && t.className === "report-cell" && !(t.children && t.children.length)) endOpening(REPORT_MISSED); });
    return panel;
  };
  async function sendReport(ev) {
    const it = reporting;
    if (!it || !reportReady || !d.unlocked() || (ev && ev.isTrusted === false)) return;      // a script-made click is not a tap
    // the frame must be truly visible NOW (IntersectionObserver v2 re-read at click time), not just when the hold ran: a click while it is moved or covered is ignored, no lockout
    if (d.fresh && !(await d.fresh())) { push({ who: "note", text: "Send did not go through. Try again." }); d.render(); return; }
    if (reporting !== it || !reportReady) return;
    closeReport();
    it.reportOff = true;
    it.reportNote = "Report sent from here. BasalMind says below if it arrived.";
    d.send({ type: "report", turn_id: it.turn_id, question: it.question, answer: it.text });
    push({ who: "note", text: "Sending to BasalMind." });
    d.render();
  }

  return {
    open, submit, turn, say, rules, clear, askBasalMind, tryAgain,
    // the frame was hidden or shown (visibility / intersection): the hold starts again
    takeCentre: () => { const v = needCentre && !!reporting; needCentre = false; return v; },
    visibilityChanged: () => { if (reporting) { startReportTimer(); d.render(); } },
    ready: () => loaded,
    // The conversation (a scrolling list) with the typing dots or the "could not answer" line at its end.
    thread() {
      const list = el("div", { class: "thread", id: "thread", role: "log", "aria-live": "polite" });
      if (loaded && !items.length && !busy && !fail) list.append(el("p", { class: "chat-note", text: "Your Cloudflare AI answers here." }));
      for (const it of items) { list.append(line(it)); if (reporting === it) list.append(reportPanel()); }
      if (busy && !fail) list.append(el("div", { class: "turn turn-ai" }, el("span", { class: "who", text: running ? "Your Cloudflare AI" : "BasalMind" }), el("span", { class: "dots", role: "status", "aria-label": running ? "Your Cloudflare AI is answering" : "Sending" }, el("i"), el("i"), el("i"))));
      if (fail) {
        list.append(el("div", { class: "turn turn-note" }, el("p", { class: "turn-text", text: fail.limit ? limitLine(new Date()) : "Your Cloudflare AI could not answer." }),
          el("div", { class: "row" }, btn("Ask BasalMind instead", () => askBasalMind(), "link", { id: "ask-basalmind" }), fail.retry ? btn("Try again", () => tryAgain(), "link", { id: "try-again" }) : null)));
      }
      if (loadFailed) list.append(el("div", { class: "turn turn-note" }, el("p", { class: "turn-text", text: "Your chat could not be opened." }), btn("Try again", () => { loadFailed = false; d.render(); open(); }, "link", { id: "reopen" })));
      if (error) list.append(el("p", { class: "chat-note error", role: "alert", text: error }));
      return list;
    },
    // The row of small controls under the box.
    controls(extra) {
      if (clearing) return el("div", { class: "strip" }, el("span", { class: "strip-note", text: "Delete this whole chat?" }), btn("Delete", clear, "link danger", { id: "chat-clear-yes" }), btn("Keep", () => { clearing = false; d.render(); }, "link", { id: "chat-clear-no" }));
      return el("div", { class: "strip" }, btn("Clear chat", () => { clearing = true; d.render(); }, "link", { id: "chat-clear", disabled: busy }), extra);
    },
    canType: () => loaded && !busy && !waiting && !loadFailed,
    // Session gone or locked: nothing of the conversation stays here, a turn still running is dropped and its fetch aborted, and nothing it returns is ever drawn.
    reset() {
      gen += 1;
      d.abort();
      endWait();
      items = [];
      held = null;
      loaded = loadFailed = running = clearing = false;
      fail = null;
      error = "";
      pendingSay.length = 0;
      closeReport();
      seen.clear();
      intent = null;
    },
    status: () => ({ busy, waiting: waiting !== null, fail: fail !== null, loaded, loadFailed, held, items: items.length }),
  };
}
