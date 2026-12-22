// Seamless own-AI (DESIGN-SEAMLESS P3, R1/R2 review of PODS #32): the plan screen keeps BOTH marks in its draft, sends a mark only as its own
// "mark" op when the person moved it, never draws a switch on a guessed mode, and a mode change between two draws cannot move one mark into the other.
import { describe, it, expect } from "vitest";
import { makePlans, PLAN_OFF_LIMITS_LABEL, PLAN_MARK_LABEL } from "../../panel/plans.js";
import { visibleFlags, markOps, formSaveBody } from "../../panel/journal.js";

function el(tag, attrs, ...kids) {
  const node = { tag, attrs: attrs || {}, kids: kids.filter(Boolean), value: "", textContent: "", disabled: false, hidden: false,
    append(...more) { this.kids.push(...more); }, on: {}, addEventListener(t, f) { this.on[t] = f; }, setAttribute() {} };
  if (node.attrs.text) node.textContent = node.attrs.text;
  return node;
}
const all = (n) => [n, ...(n.kids || []).flatMap(all)];
const byId = (n, id) => all(n).find((x) => x.attrs && x.attrs.id === id);
const words = (n) => all(n).map((x) => x.textContent || "").join(" ");

function screen(readMode, items, extra = {}) {
  const writes = [];
  const d = { ...extra, el, framed: true, tabs: () => null, footer: () => null, receipt: () => null, render() {}, items: () => items, readMode,
    btn: (text, onclick, cls, attrs) => el("button", { text, onclick, ...attrs }), write: async (ops) => { writes.push(ops); return null; }, remove: async () => true, send() {} };
  return { plans: makePlans(d), writes };
}
const type = (v, text) => { const box = byId(v, "plan-text"); box.value = text; box.on.input(); };

describe("plan screen marks", () => {
  it("each mode shows its switches; Off-limits is in both", () => {
    expect(visibleFlags("marked_only")).toEqual(["ai_may_read", "ai_off_limits"]);
    expect(visibleFlags("all_but_off_limits")).toEqual(["ai_off_limits"]);
    expect(visibleFlags("mixed")).toEqual(["ai_may_read", "ai_off_limits"]);
    expect(markOps("alcohol", "a", { ai_may_read: true, ai_off_limits: false }, { ai_may_read: true, ai_off_limits: true }))
      .toEqual([{ op: "mark", list: "alcohol", id: "a", flag: "ai_off_limits", on: true }]);
  });
  it("draws no switch and cannot save until the pod has said its mode (R1 H1)", () => {
    const { plans } = screen({ mode: null, loaded: false }, [{ id: "a", text: "Plan", ai_may_read: 0, ai_off_limits: 1 }]);
    const v = plans.view("alcohol");
    expect(byId(v, "ai_off_limits")).toBeFalsy();
    expect(byId(v, "save").disabled).toBe(true);
  });
  it("a text edit sends no mark; a moved switch sends exactly that mark", async () => {
    const { plans, writes } = screen({ mode: "all_but_off_limits", loaded: true }, [{ id: "a", text: "Weekends only", ai_may_read: 1, ai_off_limits: 0 }]);
    type(plans.view("alcohol"), "Weekends and Fridays");
    await byId(plans.view("alcohol"), "save").attrs.onclick();
    expect(writes[0]).toEqual([{ op: "set", list: "alcohol", id: "a", value: { text: "Weekends and Fridays" } }]);
    const v = plans.view("alcohol");
    expect(words(v)).toContain(PLAN_OFF_LIMITS_LABEL);
    byId(v, "ai_off_limits").attrs.onclick();
    await byId(plans.view("alcohol"), "save").attrs.onclick();
    expect(writes[1].slice(1)).toEqual([{ op: "mark", list: "alcohol", id: "a", flag: "ai_off_limits", on: true }]);
  });
  it("a mode change between two draws never moves a mark into the other field (R2 #1)", async () => {
    const readMode = { mode: "marked_only", loaded: true };
    const { plans, writes } = screen(readMode, [{ id: "a", text: "Private", ai_may_read: 0, ai_off_limits: 1 }]);
    const v = plans.view("alcohol");
    expect(words(v)).toContain(PLAN_MARK_LABEL);
    type(v, "Private, edited");
    readMode.mode = "all_but_off_limits";      // switched on another screen while the words were being typed
    await byId(plans.view("alcohol"), "save").attrs.onclick();
    expect(writes[0]).toEqual([{ op: "set", list: "alcohol", id: "a", value: { text: "Private, edited" } }]);      // Off-limits untouched
  });
  it("a new plan carries both marks as chosen", async () => {
    const { plans, writes } = screen({ mode: "marked_only", loaded: true }, []);
    const v = plans.view("tobacco");
    type(v, "Cut down");
    byId(v, "ai_off_limits").attrs.onclick();
    await byId(plans.view("tobacco"), "save").attrs.onclick();
    expect(writes[0][0]).toMatchObject({ op: "add", list: "tobacco", value: { text: "Cut down", ai_may_read: false, ai_off_limits: true } });
  });
});

describe("journal form save body (panel.js doSave, R1 N-tests)", () => {
  const value = { thing: "alcohol", day: "2026-12-22", text: "Words" };
  it("waits: no body while the mode is unknown or mixed", () => {
    for (const mode of [null, undefined, "mixed"]) expect(formSaveBody({ add: false, list: "entries", id: "a", value, stored: {}, now: {}, mode })).toBeNull();
  });
  it("a text edit keeps the other flag: no mark op unless the person moved that switch", () => {
    const stored = { ai_may_read: true, ai_off_limits: true };
    expect(formSaveBody({ add: false, list: "entries", id: "a", value, stored, now: { ...stored }, mode: "all_but_off_limits" }))
      .toEqual({ mode: "all_but_off_limits", ops: [{ op: "set", list: "entries", id: "a", value }] });
    expect(formSaveBody({ add: false, list: "entries", id: "a", value, stored, now: { ...stored, ai_off_limits: false }, mode: "all_but_off_limits" }).ops[1])
      .toEqual({ op: "mark", list: "entries", id: "a", flag: "ai_off_limits", on: false });
  });
  it("both flags set on a new entry go with the add; the mode it was drawn for goes too (a stale one gets 409 mode_changed from the pod)", () => {
    expect(formSaveBody({ add: true, list: "entries", id: "a", value, stored: {}, now: { ai_may_read: true, ai_off_limits: true }, mode: "marked_only" }))
      .toEqual({ mode: "marked_only", ops: [{ op: "add", list: "entries", id: "a", value: { ...value, ai_may_read: true, ai_off_limits: true } }] });
  });
});

describe("the read-mode choice on the plans screen (follow-up 1 on #32)", () => {
  it("in 'mixed' the plans screen offers the choice; narrowing in the frame, widening via the pod's own tab", () => {
    const asked = [];
    const { plans } = screen({ mode: "mixed", loaded: true }, [], { readModeChange: (m) => asked.push(m), openPodTab: () => asked.push("tab") });
    const v = plans.view("alcohol");
    expect(byId(v, "save").disabled).toBe(true);
    byId(v, "read-mode-marked_only").attrs.onclick();
    byId(v, "read-mode-open-tab").attrs.onclick();
    expect(asked).toEqual(["marked_only", "tab"]);
  });
  it("in a settled mode the plans screen shows no choice (it lives on the journal list)", () => {
    const { plans } = screen({ mode: "marked_only", loaded: true }, []);
    expect(byId(plans.view("alcohol"), "read-mode")).toBeFalsy();
  });
});
