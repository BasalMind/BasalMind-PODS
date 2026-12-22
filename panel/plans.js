// The person's own plan for one thing (cutback-journal-1). One plan per thing, in their own pod. The same safety floor as the journal runs here, on
// this device, when Save is tapped; it never blocks a save. Nothing typed here is sent to BasalMind or to any AI.
import { buildSafety, both, ALWAYS, PRIVATE_INPUT, NOTE_NOT_STORED, NOTE_SECURE, MARK_LABEL, markSwitch, markField } from "./journal.js";
import { SAFETY_DATA } from "./journal_rules.js";

export const PROMPT = "Your plan, in your own words.";
export const PLAN_MAX = 1000;
export const PLAN_MARK_LABEL = MARK_LABEL.replace("this entry", "this plan");
export const PLAN_OFF_LIMITS_LABEL = "Keep this plan off-limits to my own AI";      // DRAFT, with the journal words
export const NOT_SAVED = "Couldn't save. Try again.";
export const NOT_ANSWERING = "Your private space isn't answering right now.";
// Shown with the alcohol plan, read before typing. The sentence is MedlinePlus's own, quoted.
export const CAUTION = {
  id: "medlineplus_alcohol_withdrawal",      // BasalMind's page opens a framed source by this id, from its own list: a pod never names the address
  quote: "Alcohol withdrawal is a serious condition that may quickly become life-threatening.",
  text: "MedlinePlus: alcohol withdrawal",
  url: "https://medlineplus.gov/ency/article/000764.htm",
};

export function makePlans(d) {
  const { el, btn } = d;
  let built = null;
  const safety = () => built || (built = buildSafety(SAFETY_DATA));
  const drafts = {};      // unsaved words, in memory only: they come back after a lock
  let flagged = null, error = "", saving = false, attempt = null, about = false;

  function fillFlag(slot) {
    slot.textContent = "";
    if (flagged) slot.append(el("div", { class: "journal-help", role: "alert" }, ...safety().lines(flagged).map((t) => el("p", { text: t }))));
    return slot;
  }
  const flagBox = () => fillFlag(el("div", { "data-role": "journal-flag" }));

  function foot(thing) {
    const h = safety().helplines[thing] || safety().helplines.something_else;
    const line = h.name === h.contact ? h.contact : h.name + ": " + h.contact;
    return el("p", { class: "journal-note", "data-role": "journal-helpline", text: ALWAYS + " " + safety().crisisLine + " " + line });
  }

  // Every plan source is a link named by its title, opening in a new tab. A framed pod has no allow-popups, so there the tap asks BasalMind's page to open it.
  function source(s) {
    const a = el("a", { href: s.url, target: "_blank", rel: "noopener noreferrer", text: s.text, "data-role": "plan-source" });
    if (d.framed) a.addEventListener("click", (e) => { e.preventDefault(); d.send({ type: "open_source", id: s.id }); });
    return a;
  }
  function caution() {
    return el("div", { class: "journal-note", "data-role": "plan-caution" }, el("span", { text: CAUTION.quote + " " }), source(CAUTION));
  }

  // A remove that failed keeps the words on screen.
  async function removePlan(thing, item) {
    if (!(await d.remove(thing, item))) return;
    delete drafts[thing];
    flagged = null;
    d.render();
  }

  async function save(thing, item) {
    const draft = drafts[thing];
    if (saving || !draft) return;
    const text = draft.text.trim();
    if (!text) {
      if (item) await removePlan(thing, item);      // an emptied plan is a removed plan
      return;
    }
    flagged = both(safety().check(text), null);      // read at the tap, before anything is sent
    // Both flags always go: the one this mode shows from the draft, the other exactly as stored (a save never resets an Off-limits or a mark).
    const field = markField(d.readMode && d.readMode.mode);
    const value = { text, ai_may_read: !!(item && item.ai_may_read), ai_off_limits: !!(item && item.ai_off_limits) };
    value[field] = !!draft.mark;
    const op = { op: item ? "set" : "add", list: thing, id: item ? item.id : draft.id, value };
    const key = JSON.stringify(op);
    if (!attempt || attempt.key !== key) attempt = { key, receipt_id: crypto.randomUUID() };
    saving = true;
    error = "";
    d.render();
    const failed = await d.write(op, attempt.receipt_id);      // null = saved
    saving = false;
    if (failed === null) delete drafts[thing];
    else error = failed === "network" ? NOT_ANSWERING : NOT_SAVED;
    d.render();
  }

  function view(thing) {
    const item = d.items(thing)[0] || null;
    const field = markField(d.readMode && d.readMode.mode);
    const now = { text: item ? item.text : "", mark: !!(item && item[field]) };
    const draft = drafts[thing] || (drafts[thing] = { id: crypto.randomUUID(), ...now, stored: now });
    if (draft.text === draft.stored.text && draft.mark === draft.stored.mark) Object.assign(draft, now, { stored: now });      // untouched: follow the pod
    const count = el("p", { class: "journal-note journal-count" });
    const box = el("textarea", { id: "plan-text", "data-field": "text", rows: 4, maxlength: PLAN_MAX, ...PRIVATE_INPUT, "aria-label": PROMPT });
    box.value = draft.text;
    const counted = () => { count.textContent = box.value.length + " of " + PLAN_MAX; };
    counted();
    box.addEventListener("input", () => { draft.text = box.value; counted(); });
    box.addEventListener("compositionend", counted);
    const mark = markSwitch(el, field === "ai_off_limits" ? PLAN_OFF_LIMITS_LABEL : PLAN_MARK_LABEL, !!draft.mark, (on) => { draft.mark = on; }, field);
    const notes = el("div", { class: "journal-about" }, el("p", { class: "journal-note", text: NOTE_NOT_STORED }), el("p", { class: "journal-note", text: NOTE_SECURE }));
    notes.hidden = !about;
    const info = el("button", { type: "button", class: "icon-btn", id: "about", "aria-label": "About this plan", title: "About this plan", "aria-expanded": about ? "true" : "false",
      onclick: () => { about = !about; notes.hidden = !about; info.setAttribute("aria-expanded", about ? "true" : "false"); } }, el("span", { class: "i-info", "aria-hidden": "true", text: "i" }));
    const saveBtn = btn("Save", () => save(thing, item), "primary", { id: "save" });
    saveBtn.disabled = saving;
    return el("div", { class: "panel journal plan" },
      d.framed ? null : d.tabs(),
      el("div", { class: "journal-bar" }, saveBtn, item ? btn("Remove", () => removePlan(thing, item), "link", { id: "remove" }) : null, info, d.footer()),
      notes,
      el("div", { class: "journal-scroll" }, d.receipt(), el("div", { class: "error", role: "alert", text: error }), flagBox(),
        el("p", { class: "journal-note", text: PROMPT }), thing === "alcohol" ? caution() : null,
        box, count, el("div", { class: "journal-markrow" }, mark)),
      foot(thing));
  }

  return {
    view,
    flagBox,
    // The help lines a save raised stay through a lost session or a tile switch, like the journal's; the next save or remove replaces them.
    reset() { error = ""; },
  };
}
