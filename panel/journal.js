// The journal screen (cutback-journal-1). Everything here runs on the person's device: the entries came from their own pod, the word search reads
// them in memory, nothing is kept in the browser, and nothing about them is sent to BasalMind.
import { makeSafety } from "./journal_safety.js";
import { SAFETY_DATA } from "./journal_rules.js";
import { PROMPTS, promptText } from "./journal_prompts.js";

export const PAGE = 10;
export const NOTE_NOT_STORED = "BasalMind does not store what you keep here. It is kept in your own pod, in your own Cloudflare account.";
export const NOTE_SECURE = "You are in charge of keeping your Cloudflare account and your devices secure.";
export const NOTE_SEARCH = "Search looks for your words on this device. It does not interpret them or give advice.";
export const ALWAYS = "Emergency: call 911.";
const DELETE_ALL_ASK = "Delete every journal entry? This cannot be undone here. Cloudflare keeps recovery copies for up to 30 days.";

const fold = (s) => String(s || "").normalize("NFKC").toLowerCase();

// Every word the person typed must appear in the entry. Newest day first. No score, no ranking claim.
export function searchEntries(items, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const hit = (it) => words.every((w) => fold(promptText(it.prompt) + " " + it.text + " " + it.day + " " + String(it.thing).replace(/_/g, " ")).includes(w));
  return items.filter(hit).sort((a, b) => String(b.day).localeCompare(String(a.day)) || String(b.updated_at).localeCompare(String(a.updated_at)));
}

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
  // journal text has line breaks; the rule's patterns expect single spaces
  return { ...made, check: (t) => made.check(String(t || "").replace(/\s+/g, " ")) };
}

export function makeJournal(d) {
  const { el, btn } = d;
  let built = null;
  const safety = () => built || (built = buildSafety(SAFETY_DATA));
  let query = "", shown = PAGE, flagged = null, asking = false, error = "";

  const helpBox = (kind) => kind ? el("div", { class: "journal-help", role: "alert" }, ...safety().lines(kind).map((t) => el("p", { text: t }))) : null;

  function helpline(things) {
    const seen = new Map(things.map((t) => [safety().helplines[t] ? safety().helplines[t].contact : "", safety().helplines[t]]));
    const lines = [...seen.values()].filter(Boolean);
    if (!lines.length) lines.push(safety().helplines.something_else);
    return lines.map((h) => (h.name === h.contact ? h.contact : h.name + ": " + h.contact)).join(". ");
  }
  const footText = (things) => ALWAYS + " " + safety().crisisLine + " " + helpline(things);
  const footLine = (things) => el("p", { class: "journal-note", "data-role": "journal-helpline", text: footText(things) });

  function entryEl(it) {
    const about = String(it.thing).replace(/_/g, " ");
    return el("div", { class: "item" },
      el("div", { class: "text" }, el("div", { class: "main", text: it.day + " - " + about }), promptText(it.prompt) ? el("div", { class: "journal-note", text: promptText(it.prompt) }) : null,
        el("div", { class: "journal-text", text: it.text })),
      el("div", { class: "actions" },
        btn("Edit", () => d.edit(it), "", { "aria-label": "Edit the entry of " + it.day }),
        btn("Delete", () => d.remove(it), "", { "aria-label": "Delete the entry of " + it.day })));
  }

  function drawList(box, more) {
    box.textContent = "";
    more.textContent = "";
    const found = searchEntries(d.items(), query);
    if (!d.items().length) box.append(el("div", { class: "empty", text: "Nothing here yet." }));
    else if (!found.length) box.append(el("div", { class: "empty", text: "No results match your search" }));
    for (const it of found.slice(0, shown)) box.append(entryEl(it));
    if (found.length > shown) more.append(btn("Show more", () => { shown += PAGE; drawList(box, more); }, "", { id: "more" }));
    return found;
  }

  function download() {
    const a = el("a", { href: URL.createObjectURL(new Blob([exportText(d.items())], { type: "text/plain" })), download: "my-journal.txt" });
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
      flagged = null;
    } catch (e) {
      error = "Nothing was deleted. Try again.";
    }
    d.render();
  }

  function view() {
    const list = el("div", { class: "list-area" }), more = el("div", { class: "row" });
    const found = drawList(list, more);
    const search = el("input", { type: "text", id: "journal-search", class: "journal-search", autocomplete: "off", spellcheck: "false", "aria-label": "Search my entries", placeholder: "Search my entries" });
    search.value = query;
    let help = helpBox(flagged);
    const helpSlot = el("div", null, help);
    search.addEventListener("input", () => {
      query = search.value;
      shown = PAGE;
      flagged = safety().check(query);
      helpSlot.textContent = "";
      const box = helpBox(flagged);
      if (box) helpSlot.append(box);
      drawList(list, more);
    });
    const things = [...new Set(found.slice(0, shown).map((it) => it.thing))];
    const tools = asking
      ? el("div", { class: "journal-help" }, el("p", { text: DELETE_ALL_ASK }), el("div", { class: "error", role: "alert", text: error }),
          el("div", { class: "row" }, btn("Delete all entries", doErase, "danger", { id: "erase-yes" }), btn("Keep them", () => { asking = false; error = ""; d.render(); }, "", { id: "erase-no" })))
      : el("div", { class: "row" },
          d.framed ? null : btn("Download my journal", download, "link", { id: "download" }),
          btn("Delete all", () => { asking = true; d.render(); document.getElementById("erase-yes").scrollIntoView({ block: "center" }); }, "link", { id: "erase" }));
    return el("div", { class: "panel journal" },
      d.receipt(),
      el("div", { class: "row" }, btn("Write an entry", d.add, "primary", { id: "add" })),
      search, el("p", { class: "journal-note", text: NOTE_SEARCH }), helpSlot,
      list, more, tools,
      el("p", { class: "journal-note", text: NOTE_NOT_STORED }), el("p", { class: "journal-note", text: NOTE_SECURE }),
      d.framed ? el("p", { class: "journal-note", text: "To download your entries, open your pod in its own tab." }) : null,
      d.footer(), footLine(things));
  }

  // The write form's question picker: "Free writing" or one of the thing's fixed questions. Redrawn when the thing changes.
  function promptField(F) {
    const box = el("div", { class: "field journal-prompts", role: "group", "aria-label": "A question to start from" });
    const draw = () => {
      box.textContent = "";
      const foot = document.querySelector('[data-role="journal-helpline"]');      // the thing's own helpline follows the pick
      if (foot) foot.textContent = footText(F.values.thing ? [F.values.thing] : []);
      const list = PROMPTS[F.values.thing] || [];
      if (!list.some(([id]) => id === F.values.prompt)) F.values.prompt = "";
      box.append(el("span", { class: "lbl", text: "A question to start from (optional)" }));
      if (!list.length) return box.append(el("p", { class: "journal-note", text: "Pick what this is about to see questions." }));
      const pills = el("div", { class: "pills" });
      for (const [id, text] of [["", "Free writing"], ...list]) {
        pills.append(el("button", { type: "button", class: "pill", "data-field": "prompt", "data-value": id, "aria-pressed": F.values.prompt === id ? "true" : "false", text,
          onclick: () => { F.values.prompt = id; draw(); box.querySelector('[data-value="' + id + '"]').focus(); } }));
      }
      box.append(pills);
    };
    draw();
    return { node: box, draw };
  }

  return {
    view,
    promptField,
    // Never blocks a save: the lines are shown with the list after it.
    saved(value) { flagged = safety().check(value.text); },
    formHelp(form) { return el("div", null, helpBox(flagged), footLine(form.values.thing ? [form.values.thing] : [])); },
    reset() { query = ""; shown = PAGE; flagged = null; asking = false; error = ""; },
    today() { const n = new Date(); return n.getFullYear() + "-" + String(n.getMonth() + 1).padStart(2, "0") + "-" + String(n.getDate()).padStart(2, "0"); },
  };
}
