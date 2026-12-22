// Own-AI chat FRAME logic (the BasalMind iframe at /chat, FRAME-CONTRACT.md v2). ONE frame, a fixed size set by BasalMind's page from its own layout, draws the whole conversation AND the
// box the person types in. The person's words always start HERE: the pod draws them itself, registers a one-time nonce for them with its own server, and only then tells the page
// (`submit`). BasalMind checks the message and signs the turn WITH that nonce; the pod answers only a turn that matches an intent it registered, so BasalMind cannot ask the AI a question
// the person did not type. Nothing goes out to the page except what the person's own tap causes (submit, fallback, open_read_mode): no done, no height, no state, no error, no timing.
// In: turn, rules, lock, say. `say` is one reply of BasalMind's own, drawn labelled BASALMIND, display-only: never stored, never given to the model, never able to change pod state.
const TURN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const isStr = (v, min, max) => typeof v === "string" && v.length >= min && v.length <= max;
export const TURN_TIMEOUT_MS = 40_000;      // longer than the pod's own limit for the model
export const CORE_WAIT_MS = 60_000;      // how long the frame waits for BasalMind to answer or hand the turn over before it says so
export const TEXT_MAX = 4000;
export const REPORT_ANSWER_MAX = 12000;
export const REPORT_LINE = "Send this answer and your question to BasalMind so we can fix it. We keep it for 30 days and use it only to improve how your Cloudflare AI is set up. We never use it to train AI models.";
export const SAY_MAX = 4000;
export const ITEMS_MAX = 200;
const SHAPES = {
  turn: (d) => typeof d.turn_id === "string" && TURN_RE.test(d.turn_id) && isStr(d.payload, 1, 45_000) && isStr(d.signature, 1, 400) && ["type", "turn_id", "payload", "signature"],
  rules: (d) => isStr(d.file, 1, 300_000) && ["type", "file"],
  lock: () => ["type"],
  say: (d) => isStr(d.text, 1, SAY_MAX) && (d.id === undefined || (typeof d.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(d.id))) && ["type", "text", ...(d.id === undefined ? [] : ["id"])],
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
  let reporting = null, reportReady = false, reportTimer = null, reportPlace = 0, intent = null, items = [], held = null, loaded = false, loadFailed = false, busy = false, running = false, waiting = null, fail = null, clearing = false, error = "", gen = 0;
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
    if (reseed) { items = seed(r.turns); loaded = true; loadFailed = false; } else {
      // BasalMind's own reply is kept in the log once the next signed turn carries it: the live copy is then dropped so it is not drawn twice
      const logged = new Set((Array.isArray(r.turns) ? r.turns : []).filter((t) => t && t.role === "basalmind" && typeof t.id === "string").map((t) => t.id));
      if (logged.size) items = items.filter((it) => !(it.sayId && logged.has(it.sayId)));
    }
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
  async function submit(raw, again) {
    const text = String(raw || "").trim();
    if (!text || text.length > TEXT_MAX || !loaded || busy || waiting || !d.unlocked()) return false;
    const g = gen;
    busy = true;
    error = "";
    fail = null;
    d.render();
    // The same words tried again reuse the same one-time number (the pod answers that with a plain success); the same number with other words is refused (409).
    if (!intent || intent.text !== text) intent = { text, nonce: d.nonce() };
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
    waiting = { text, timer: setTimer(() => expire(g), CORE_WAIT_MS) };
    d.send({ type: "submit", nonce, text, held });
    d.render();
    return true;
  }

  // BasalMind's signed turn. It runs only when this frame is waiting for one (a turn nobody asked for is ignored, silently), and only once per turn_id.
  async function turn(m) {
    if (!waiting || !loaded || seen.has(m.turn_id)) return;
    seen.add(m.turn_id);
    const w = waiting;
    waiting = null;
    clearTimer(w.timer);
    const g = gen;
    running = true;
    d.render();
    let r = null;
    try {
      r = await post("/panel/api/chat/turn", { payload: m.payload, signature: m.signature }, TURN_TIMEOUT_MS);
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
      fail = { text: w.text, retry: status === "need_bundle" };      // never says why: the reason could come from a marked entry
      if (status === "need_bundle") held = null;
    }
    await load(g, false).catch(() => {});      // refreshes the held hash only
    if (g === gen) d.render();
  }

  // One reply of BasalMind's own. Drawn labelled BASALMIND, kept only on screen.
  function say(m) {
    if (!running && waiting) endWait();      // a line of BasalMind's never stops a turn that is running, and never reopens the box under it
    push({ who: "basalmind", text: m.text, ...(m.id ? { sayId: m.id } : {}) });
    d.render();
  }
  async function rules(m) {
    try {
      await post("/panel/api/chat/rules", { file: m.file });
    } catch (e) {
      /* the pod keeps the rules it has */
    }
  }

  function askBasalMind() {
    if (!fail || busy) return;
    const text = fail.text;
    fail = null;
    busy = true;
    const g = gen;
    waiting = { text, timer: setTimer(() => expire(g), CORE_WAIT_MS) };
    d.send({ type: "fallback", text });
    d.render();
  }
  function tryAgain() {
    if (!fail || !fail.retry || busy) return;
    const text = fail.text;
    fail = null;
    submit(text, true);
  }

  async function clear() {
    clearing = false;
    const g = gen;
    try {
      await post("/panel/api/chat/clear", {});
      if (g !== gen) return;
      items = [];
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
  //  - A MISS LOCKOUT: a tap on anything in the panel that is not Send or Cancel, or a Cancel inside the first two seconds, turns Report off for that answer. No retry loop.
  //  - The panel opens centred in the thread and at a random small vertical offset, never pinned to the scroll end.
  const REPORT_HOLD_MS = 1000, GRID = 9, REPORT_OPENINGS = 2;
  const REPORT_MISSED = "That tap missed the buttons, so nothing was sent.", REPORT_CLOSED = "Report is closed for this answer and nothing was sent. You can report another answer.";
  const now = d.now || (() => Date.now());
  let openedAt = 0, needCentre = false, offset = 0, sendCell = 0, cancelCell = 1;
  function stopReportTimer() { if (reportTimer) { clearTimer(reportTimer); reportTimer = null; } }
  function startReportTimer() {
    stopReportTimer();
    reportReady = false;
    if (!reporting || !d.visible()) return;
    const g = gen;
    reportTimer = setTimer(() => { reportTimer = null; if (g === gen && reporting && d.visible()) { reportReady = true; d.render(); } }, REPORT_HOLD_MS);
  }
  function openReport(it) {
    if (it.reportOff || (it.reportOpens || 0) >= REPORT_OPENINGS) return;
    it.reportOpens = (it.reportOpens || 0) + 1;      // a miss, a Cancel and a Send all use up an opening
    it.reportNote = null;
    reporting = it;
    sendCell = d.rand() % GRID;
    cancelCell = (sendCell + 1 + (d.rand() % (GRID - 1))) % GRID;
    offset = d.rand() % 41;
    openedAt = now();
    needCentre = true;
    startReportTimer();
  }
  function closeReport() { reporting = null; reportReady = false; stopReportTimer(); }
  // At most two openings per answer. Cancel is always allowed; a tap on a dead cell closes the panel with a line saying so. After the second opening ends without Send, Report is closed for that answer.
  function endOpening(note) {
    const it = reporting;
    closeReport();
    if (it) { it.reportNote = (it.reportOpens || 0) >= REPORT_OPENINGS ? REPORT_CLOSED : note; if ((it.reportOpens || 0) >= REPORT_OPENINGS) it.reportOff = true; }
    d.render();
  }
  function cancelReport() { endOpening(null); }
  const reportPanel = () => {
    const send = btn("Send", (ev) => sendReport(ev), "primary", { id: "report-send", disabled: !reportReady, "aria-label": "Send this answer and your question to BasalMind" });
    const cancel = btn("Cancel", () => cancelReport(), "link", { id: "report-cancel", "aria-label": "Cancel, send nothing" });
    const cells = [];
    for (let i = 0; i < GRID; i++) cells.push(el("div", { class: "report-cell", "data-cell": String(i) }, i === sendCell ? send : i === cancelCell ? cancel : null));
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
    if (d.fresh && !(await d.fresh())) return;
    if (reporting !== it || !reportReady) return;
    closeReport();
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
        list.append(el("div", { class: "turn turn-note" }, el("p", { class: "turn-text", text: "Your Cloudflare AI could not answer." }),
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
      closeReport();
      seen.clear();
      intent = null;
    },
    status: () => ({ busy, waiting: waiting !== null, fail: fail !== null, loaded, loadFailed, held, items: items.length }),
  };
}
