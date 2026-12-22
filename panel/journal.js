// The journal screen (cutback-journal-1). Everything here runs on the person's device: the entries came from their own pod, the word search reads
// them in memory, nothing is kept in the browser, and nothing about them is sent to BasalMind.
import { makeSafety } from "./journal_safety.js";
import { SAFETY_DATA } from "./journal_rules.js";
import { PROMPTS, promptText } from "./journal_prompts.js";
import { stemsOf, wordMatches } from "./journal_words.js";

export const PAGE = 10;
export const NOTE_NOT_STORED = "BasalMind does not store what you keep here. It is kept in your own pod, in your own Cloudflare account.";
export const NOTE_SECURE = "You are in charge of keeping your Cloudflare account and your devices secure.";
export const NOTE_SEARCH = "Search looks for your words, other forms of them and a few related words, on this device. It gives no advice.";      // DRAFT
// DRAFT. Says which entries the model reads in the pod's CURRENT read mode (journal_smart.js reads the same view as chat): never "only the entries you marked"
// when the mode is "all but off-limits" (orchestrator 12-22, FREEZE-WORDS).
export const NOTE_SEARCH_SMART = {
  marked_only: "Search looks for your words on this device. With Smarter search on, your Cloudflare AI also reads what you type and the entries you let it read, to find matches by meaning. It gives no advice.",
  all_but_off_limits: "Search looks for your words on this device. With Smarter search on, your Cloudflare AI also reads what you type and every entry except the ones you keep off-limits, to find matches by meaning. It gives no advice.",
  unknown: "Search looks for your words on this device. With Smarter search on, your Cloudflare AI also reads what you type and the entries it may read, to find matches by meaning. It gives no advice.",
};
export const smartNote = (readMode) => NOTE_SEARCH_SMART[readMode && !readMode.failed && readMode.mode] || NOTE_SEARCH_SMART.unknown;
export const SMART_LABEL = "Smarter search";
export const MARK_LABEL = "Let your Cloudflare AI read this entry";
export const MARK_SHORT = "AI";      // the small mark on a card
// Seamless own-AI read mode (DESIGN-SEAMLESS P2/P3, Jonah 2026-12-22). DRAFT words, Jonah to approve with the switch screen.
export const OFF_LIMITS_LABEL = "Keep this entry off-limits to your Cloudflare AI";
export const OFF_LIMITS_SHORT = "Off-limits";
export const READ_MODE_TITLE = "What your Cloudflare AI may read";
export const READ_MODE_TEXT = { marked_only: "Only the entries and plans you mark. Off-limits always wins.", all_but_off_limits: "Everything here, except what you mark Off-limits.",
  mixed: "Not set the same for journal and plans. Choose again." };
export const READ_MODE_CHANGE = { marked_only: "Let it read everything except Off-limits", all_but_off_limits: "Only what I mark" };
export const READ_MODE_FAILED = "Couldn't change it. Nothing changed. Try again.";
export const READ_MODE_LOADING = "Checking what your Cloudflare AI may read...";
export const READ_MODE_UNKNOWN = "Couldn't check what your Cloudflare AI may read. Try again.";
export const READ_MODE_CHANGED = "Your Cloudflare AI settings changed on another device. Check the switches and save again."      // DRAFT;
// Letting the AI read MORE is done in the pod's own tab, never in BasalMind's page (it could cover the button). Less is fine anywhere.
export const READ_MODE_WIDEN_TOP = "To let your Cloudflare AI read more, open your pod in its own tab.";
export const READ_MODE_OPEN_TAB = "Open my pod";
// The flags a form shows. Off-limits is in every mode and always wins; "may read" means something only in marked_only (and while the mode is mixed).
// A text save never changes a flag: each flag changes by its own "mark" op, sent only when the person moved that switch (src/facet_store.js).
export const visibleFlags = (mode) => (mode === "all_but_off_limits" ? ["ai_off_limits"] : ["ai_may_read", "ai_off_limits"]);
// The body of one journal/plans form save (panel.js doSave): null while the mode is unknown or mixed (the form draws no Save then). A text save
// never carries a flag change; a switch the person moved since the form opened goes as its own mark op in the same receipt; the mode it was drawn for goes too.
export function formSaveBody({ add, list, id, value, stored, now, mode }) {
  if (!["marked_only", "all_but_off_limits"].includes(mode)) return null;
  const ops = add ? [{ op: "add", list, id, value: { ...value, ai_may_read: !!now.ai_may_read, ai_off_limits: !!now.ai_off_limits } }]
    : [{ op: "set", list, id, value }, ...markOps(list, id, stored, now)];
  return { ops, mode };
}
export function markOps(list, id, stored, now) {
  return ["ai_may_read", "ai_off_limits"].filter((f) => !!stored[f] !== !!now[f]).map((f) => ({ op: "mark", list, id, flag: f, on: !!now[f] }));
}
export const SMART_ON = "Also finds entries your Cloudflare AI may read, by meaning, using the AI in your Cloudflare account.";      // DRAFT
export const SMART_DOWN = "Smarter search is not available right now. Showing word matches.";
export const ALWAYS = "If you are having an emergency, call 911.";
export const VOICE_TIP = "Tip: tap the microphone on your keyboard to talk instead of type.";      // DRAFT
export const VOICE_WHO = "Voice typing is done by your phone's maker (Apple or Google).";      // DRAFT, counsel list
export const SEARCH_MAX = 500;
export const NOT_DELETED = "Nothing was deleted. Try again.";
export const DELETE_UNSURE = "We couldn't confirm whether your entries were deleted. Open your journal again to check.";
// A journal entry is for its writer only: no browser or add-on spelling service is offered the words (an enhanced spell check sends them out).
export const PRIVATE_INPUT = { autocomplete: "off", spellcheck: "false", autocorrect: "off", autocapitalize: "off", writingsuggestions: "false", "data-gramm": "false", "data-gramm_editor": "false" };
const DELETE_ALL_ASK = "Delete every journal entry? This cannot be undone here. Cloudflare keeps recovery copies for up to 30 days.";

// An on/off switch with its state in words, used for "may my own AI read this" and "keep this off-limits". Off unless the person turns it on;
// only a switch the person moved is sent, as its own "mark" op.
export function markSwitch(el, label, on, change, id = "ai_may_read") {
  const state = el("span", { class: "switch-state", text: on ? "On" : "Off" });
  const node = el("button", { type: "button", role: "switch", class: "switch", id, "aria-checked": on ? "true" : "false", "aria-label": label,
    onclick: () => {
      on = !on;
      node.setAttribute("aria-checked", on ? "true" : "false");
      state.textContent = on ? "On" : "Off";
      change(on);
    } }, el("span", { class: "switch-label", text: label }), el("span", { class: "switch-track", "aria-hidden": "true" }), state);
  return node;
}

// The card shows the first line only (CSS cuts it at two lines); the whole entry opens on a tap.
export function preview(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines[0] || "") + (lines.length > 1 ? " ..." : "");
}

const fold = (s) => String(s || "").normalize("NFKC").toLowerCase();

// Every word the person typed must be found in the entry. Entries with the typed words themselves come first, then those found only by another
// word form or a related word (in the person's own text, never in our question or topic name). Newest day first within each.
export function searchEntries(items, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const exact = [], near = [];
  for (const it of items) {
    const all = fold(promptText(it.prompt) + " " + it.text + " " + it.day + " " + String(it.thing).replace(/_/g, " "));
    if (words.every((w) => all.includes(w))) { exact.push(it); continue; }
    const stems = stemsOf(fold(it.text));
    if (words.every((w) => all.includes(w) || wordMatches(w, stems))) near.push(it);
  }
  const newest = (a, b) => String(b.day).localeCompare(String(a.day)) || String(b.updated_at).localeCompare(String(a.updated_at));
  return [...exact.sort(newest), ...near.sort(newest)];
}

export const exportJson = (items) => JSON.stringify({ entries: items }, null, 2) + "\n";

export function exportText(items) {
  return searchEntries(items, "").map((it) => it.day + " - " + String(it.thing).replace(/_/g, " ") + "\n" + (promptText(it.prompt) ? promptText(it.prompt) + "\n" : "") + it.text + "\n").join("\n");
}

// The rules are compiled when the journal is first used, never when the page loads: a browser that cannot compile them (lookbehind needs
// Safari 16.4) must not break the rest of the panel. Fail closed: any typed text then shows the help lines.
export function buildSafety(data) {
  let made;
  try {
    made = makeSafety(data);
  } catch (e) {
    made = {
      check: (t) => (String(t || "").trim() ? "self_harm_emergency" : null),
      lines: (kind) => (kind ? [data.emergencyLine, data.crisisText] : []),
      helplines: data.helplines, crisisLine: data.crisisLine,
    };
  }
  return made;
}

// Two results of the floor read as one: the save's and the search box's. The more urgent words win, neither hides the other.
export function both(a, b) {
  const has = (word) => [a, b].some((k) => !!k && k.includes(word));
  const harm = has("self_harm"), urgent = has("emergency");
  return harm && urgent ? "self_harm_emergency" : urgent ? "emergency" : harm ? "self_harm" : null;
}

// What your Cloudflare AI may read; a change needs a fresh passkey tap in the pod (src/ai_read_mode.js). Shown where the pod has an AI (`withAi`),
// and ALWAYS when journal and plans disagree ("mixed"): every save names the mode, so the person must be able to choose (R1 N5 / follow-up 1).
export function readModeRow(d, withAi) {
  const { el, btn } = d;
  const r = d.readMode;
  if (!r || !(withAi || (r.loaded && r.mode === "mixed"))) return null;
  if (!r.loaded) return el("div", { class: "journal-readmode", id: "read-mode" }, el("span", { class: "journal-note", role: r.failed ? "alert" : "status", text: r.failed ? READ_MODE_UNKNOWN : READ_MODE_LOADING }),
    r.failed ? btn("Try again", d.readModeLoad, "link", { id: "read-mode-retry" }) : null);
  const choices = r.mode === "mixed" ? ["marked_only", "all_but_off_limits"] : [r.mode === "all_but_off_limits" ? "marked_only" : "all_but_off_limits"];
  const row = el("div", { class: "journal-readmode", id: "read-mode" }, el("span", { class: "journal-note", text: READ_MODE_TITLE + ": " + READ_MODE_TEXT[r.mode] }));
  for (const to of choices) {
    if (to === "all_but_off_limits" && d.framed) {      // wider: only in the pod's own tab
      row.append(el("span", { class: "journal-note", text: READ_MODE_WIDEN_TOP }), btn(READ_MODE_OPEN_TAB, () => d.openPodTab(), "link", { id: "read-mode-open-tab" }));      // no allow-popups: the page opens the pod's
      continue;
    }
    const b = btn(to === "marked_only" ? READ_MODE_CHANGE.all_but_off_limits : READ_MODE_CHANGE.marked_only, () => d.readModeChange(to), "link", { id: "read-mode-" + to });
    b.disabled = !!r.busy;
    row.append(b);
  }
  if (r.error) row.append(el("span", { class: "journal-note", role: "alert", text: READ_MODE_FAILED }));
  return row;
}

export function makeJournal(d) {
  const { el, btn } = d;
  let built = null;
  const safety = () => built || (built = buildSafety(SAFETY_DATA));
  let query = "", shown = PAGE, savedFlag = null, searchFlag = null, asking = false, error = "", about = false;
  const opened = new Set();

  const helpBox = (kind) => kind ? el("div", { class: "journal-help", role: "alert" }, ...safety().lines(kind).map((t) => el("p", { text: t }))) : null;
  function fillFlag(slot) {
    slot.textContent = "";
    const box = helpBox(both(savedFlag, searchFlag));
    if (box) slot.append(box);
    return slot;
  }
  const flagBox = () => fillFlag(el("div", { "data-role": "journal-flag" }));
  // The words that just appeared are brought on screen (with the keyboard open they can start below the pinned 911 line).
  const reveal = (slot) => { const box = slot.firstElementChild; if (box && box.scrollIntoView) box.scrollIntoView({ block: "nearest" }); };

  function helpline(things) {
    const seen = new Map(things.map((t) => [safety().helplines[t] ? safety().helplines[t].contact : "", safety().helplines[t]]));
    const lines = [...seen.values()].filter(Boolean);
    if (!lines.length) lines.push(safety().helplines.something_else);
    return lines.map((h) => (h.name === h.contact ? h.contact : h.name + ": " + h.contact)).join(". ");
  }
  const footText = (things) => ALWAYS + " " + safety().crisisLine + " " + helpline(things);
  const footLine = (things) => el("p", { class: "journal-note", "data-role": "journal-helpline", text: footText(things) });

  // The small mark on a card says what the current mode makes of this entry: "AI" = marked readable (marked_only), "Off-limits" (all_but_off_limits).
  function cardMark(it) {
    if (it.ai_off_limits) return el("span", { class: "journal-mark", title: OFF_LIMITS_LABEL, "aria-label": "Off-limits to your Cloudflare AI", text: OFF_LIMITS_SHORT });
    if (d.readMode && d.readMode.mode === "marked_only" && it.ai_may_read) return el("span", { class: "journal-mark", title: "Your Cloudflare AI may read this entry", "aria-label": "Your Cloudflare AI may read this entry", text: MARK_SHORT });
    return null;
  }

  function entryEl(it) {
    const open = opened.has(it.id);
    const head = el("button", { type: "button", class: "journal-card", "data-id": it.id, "aria-expanded": open ? "true" : "false",
      onclick: () => {
        const item = head.parentNode, list = item.parentNode;
        if (opened.has(it.id)) opened.delete(it.id); else opened.add(it.id);
        const next = entryEl(it);
        list.replaceChild(next, item);
        next.firstChild.focus();
      } },
      el("span", { class: "main" }, it.day + " - " + String(it.thing).replace(/_/g, " "),
        cardMark(it)), open ? null : el("span", { class: "journal-preview", text: preview(it.text) }));
    if (!open) return el("div", { class: "item journal-item" }, head);
    return el("div", { class: "item journal-item" }, head,
      promptText(it.prompt) ? el("div", { class: "journal-note", text: promptText(it.prompt) }) : null,
      el("div", { class: "journal-text", text: it.text }),
      el("div", { class: "actions" },
        btn("Edit", () => d.edit(it), "", { "aria-label": "Edit the entry of " + it.day }),
        btn("Delete", () => d.remove(it), "", { "aria-label": "Delete the entry of " + it.day })));
  }

  // Word matches first; with Smarter search on, the entries close in meaning to THIS query follow them.
  function results() {
    const found = searchEntries(d.items(), query);
    const s = d.smart;
    if (!s || !s.on || !query.trim() || s.q !== query.trim()) return found;
    const seen = new Set(found.map((it) => it.id));
    const byId = new Map(d.items().map((it) => [it.id, it]));
    return found.concat(s.ids.filter((id) => !seen.has(id) && byId.has(id)).map((id) => byId.get(id)));
  }

  let redraw = () => {};

  // Turning it ON needs BasalMind's page (it shows the words and records the yes). Turning it OFF works anywhere, the pod's own tab included.
  function smartRow() {
    const s = d.smart;
    if (!s || !s.available || (!d.framed && !s.on)) return null;
    const toggle = el("button", { type: "button", class: "pill", id: "smart", "aria-pressed": s.on ? "true" : "false", onclick: d.smartToggle }, SMART_LABEL + (s.on ? ": on" : ": off"));
    return el("div", { class: "journal-smart" }, toggle, s.on ? el("span", { class: "journal-note", text: SMART_ON }) : null,
      s.error ? el("span", { class: "journal-note", role: "alert", text: "Couldn't change Smarter search. Try again." }) : null);
  }

  function drawList(box, more) {
    box.textContent = "";
    more.textContent = "";
    const found = results();
    if (!d.items().length) box.append(el("div", { class: "empty", text: "Nothing here yet." }));
    else if (!found.length) box.append(el("div", { class: "empty", text: "No results match your search" }));
    if (d.smart && d.smart.on && query.trim() && d.smart.stopped && d.smart.q === query.trim()) box.append(el("p", { class: "journal-note", role: "status", text: SMART_DOWN }));
    for (const it of found.slice(0, shown)) box.append(entryEl(it));
    if (found.length > shown) more.append(btn("Show more", () => { shown += PAGE; drawList(box, more); }, "", { id: "more" }));
    return found;
  }

  function download(body, type, name) {
    const a = el("a", { href: URL.createObjectURL(new Blob([body], { type })), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function doErase() {
    error = "";
    try {
      await d.eraseAll();
      asking = false;
      savedFlag = searchFlag = null;
    } catch (e) {
      error = e && e.unconfirmed ? DELETE_UNSURE : NOT_DELETED;
    }
    d.render();
    const again = error ? document.getElementById("erase-yes") : null;      // gone when the session ran out and the pod locked
    if (again) again.scrollIntoView({ block: "center" });
  }

  function view() {
    const list = el("div", { class: "list-area" }), more = el("div", { class: "row" });
    const found = drawList(list, more);
    const search = el("input", { type: "text", id: "journal-search", class: "journal-search", maxlength: SEARCH_MAX, ...PRIVATE_INPUT, "aria-label": "Search your journal", placeholder: "Search your journal" });
    search.value = query;
    const helpSlot = flagBox();
    const thingsOf = (rows) => [...new Set(rows.slice(0, shown).map((it) => it.thing))];
    const things = thingsOf(found);
    const foot = footLine(things);
    search.addEventListener("input", () => {
      query = search.value.slice(0, SEARCH_MAX);
      shown = PAGE;
      searchFlag = safety().check(query);
      fillFlag(helpSlot);
      reveal(helpSlot);
      redraw();
      if (d.smartQuery) d.smartQuery(query);
    });
    redraw = () => { foot.textContent = footText(thingsOf(drawList(list, more))); };      // the helpline follows what the search shows
    const tools = asking
      ? el("div", { class: "journal-help" }, el("p", { text: DELETE_ALL_ASK }), el("div", { class: "error", role: "alert", text: error }),
          el("div", { class: "row" }, btn("Delete all entries", doErase, "danger", { id: "erase-yes" }), btn("Keep them", () => { asking = false; error = ""; d.render(); }, "", { id: "erase-no" })))
      : el("div", { class: "row" },
          d.framed ? null : btn("Download my journal (text)", () => download(exportText(d.items()), "text/plain", "my-journal.txt"), "link", { id: "download" }),
          d.framed ? null : btn("Download my journal (JSON)", () => download(exportJson(d.items()), "application/json", "my-journal.json"), "link", { id: "download-json" }),
          d.framed ? btn("Delete all (open my pod)", () => d.openPodTab(), "link", { id: "erase-open-tab" })      // BL#22532: deleting needs the pod's own tab
            : btn("Delete all", () => { asking = true; d.render(); document.getElementById("erase-yes").scrollIntoView({ block: "center" }); }, "link", { id: "erase" }));
    const notes = el("div", { class: "journal-about" },
      el("p", { class: "journal-note", text: NOTE_NOT_STORED }), el("p", { class: "journal-note", text: NOTE_SECURE }), el("p", { class: "journal-note", text: d.smart && d.smart.on ? smartNote(d.readMode) : NOTE_SEARCH }),
      d.framed ? el("p", { class: "journal-note", text: "To download or delete your entries, open your pod in its own tab." }) : null);
    notes.hidden = !about;
    const info = el("button", { type: "button", class: "icon-btn", id: "about", "aria-label": "About this journal", title: "About this journal", "aria-expanded": about ? "true" : "false",
      onclick: () => { about = !about; notes.hidden = !about; info.setAttribute("aria-expanded", about ? "true" : "false"); } }, el("span", { class: "i-info", "aria-hidden": "true", text: "i" }));
    return el("div", { class: "panel journal" },
      el("div", { class: "journal-bar" }, btn("Write an entry", d.add, "primary", { id: "add" }), info, d.footer()),
      notes, d.receipt(),
      helpSlot, el("div", { class: "journal-searchbox" }, el("span", { class: "i-search", "aria-hidden": "true" }), search), smartRow(), readModeRow(d, !!(d.smart && d.smart.available)),
      el("div", { class: "journal-scroll" }, list, more, tools),
      foot);
  }

  // The write form's question picker: "Free writing" or one of the thing's fixed questions. Redrawn when the thing changes.
  function promptField(F) {
    const box = el("div", { class: "field journal-prompts", role: "group", "aria-label": "A question to start from" });
    const summary = el("summary", {});
    const fold = el("details", { class: "journal-q" }, summary, box);
    const draw = () => {
      box.textContent = "";
      const foot = document.querySelector('[data-role="journal-helpline"]');      // the thing's own helpline follows the pick
      if (foot) foot.textContent = footText(F.values.thing ? [F.values.thing] : []);
      const list = PROMPTS[F.values.thing] || [];
      if (!list.some(([id]) => id === F.values.prompt)) F.values.prompt = "";
      summary.textContent = promptText(F.values.prompt) || "A question to start from (optional)";
      if (!list.length) return box.append(el("p", { class: "journal-note", text: "Pick what this is about to see questions." }));
      const pills = el("div", { class: "pills" });
      for (const [id, text] of [["", "Free writing"], ...list]) {
        pills.append(el("button", { type: "button", class: "pill", "data-field": "prompt", "data-value": id, "aria-pressed": F.values.prompt === id ? "true" : "false", text,
          onclick: () => { F.values.prompt = id; draw(); fold.open = false; summary.focus(); } }));
      }
      box.append(pills);
    };
    draw();
    return { node: fold, draw };
  }

  return {
    view,
    promptField,
    flags: (text) => !!safety().check(text),
    redrawList: () => redraw(),
    // Read at the moment Save is tapped, before anything is sent: a failed save, a lost session or a missing field still shows the lines. Never blocks a save.
    submitted(text) {
      if (!String(text || "").trim()) return;      // an empty tap on Save never clears what an earlier save raised
      savedFlag = safety().check(text);
      for (const slot of document.querySelectorAll('[data-role="journal-flag"]')) { fillFlag(slot); reveal(slot); }
    },
    flagBox,
    formFoot(form) { return footLine(form.values.thing ? [form.values.thing] : []); },
    // What the last save raised stays until the next save or delete all.
    reset() { query = ""; shown = PAGE; searchFlag = null; asking = false; error = ""; about = false; opened.clear(); },
    today() { const n = new Date(); return n.getFullYear() + "-" + String(n.getMonth() + 1).padStart(2, "0") + "-" + String(n.getDate()).padStart(2, "0"); },
  };
}
