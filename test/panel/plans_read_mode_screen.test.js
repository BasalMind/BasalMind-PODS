// Seamless own-AI (DESIGN-SEAMLESS P3): the plan screen shows the ONE flag the read mode uses, and a save never resets the other flag.
import { describe, it, expect } from "vitest";
import { makePlans, PLAN_OFF_LIMITS_LABEL, PLAN_MARK_LABEL } from "../../panel/plans.js";
import { markField } from "../../panel/journal.js";

function el(tag, attrs, ...kids) {
  const node = { tag, attrs: attrs || {}, kids: kids.filter(Boolean), value: "", textContent: "", disabled: false, hidden: false,
    append(...more) { this.kids.push(...more); }, on: {}, addEventListener(t, f) { this.on[t] = f; }, setAttribute() {} };
  if (node.attrs.text) node.textContent = node.attrs.text;
  return node;
}
const all = (n) => [n, ...(n.kids || []).flatMap(all)];
const byId = (n, id) => all(n).find((x) => x.attrs && x.attrs.id === id);
const words = (n) => all(n).map((x) => x.textContent || "").join(" ");

function screen(mode, items) {
  const writes = [];
  const d = { el, framed: true, tabs: () => null, footer: () => null, receipt: () => null, render() {}, items: () => items, readMode: { mode, loaded: true },
    btn: (text, onclick, cls, attrs) => el("button", { text, onclick, ...attrs }), write: async (op) => { writes.push(op); return null; }, remove: async () => true, send() {} };
  return { plans: makePlans(d), writes };
}

describe("plan screen read mode", () => {
  it("maps each mode to its one flag", () => {
    expect(markField("marked_only")).toBe("ai_may_read");
    expect(markField("all_but_off_limits")).toBe("ai_off_limits");
    expect(markField(undefined)).toBe("ai_may_read");      // unknown = today's rule, never the wider one
  });
  it("all_but_off_limits: shows the Off-limits switch and a save keeps the stored mark as it was", async () => {
    const { plans, writes } = screen("all_but_off_limits", [{ id: "a", text: "Weekends only", ai_may_read: 1, ai_off_limits: 0 }]);
    const v = plans.view("alcohol");
    const sw = byId(v, "ai_off_limits");
    expect(sw).toBeTruthy();
    expect(byId(v, "ai_may_read")).toBeFalsy();
    expect(words(v)).toContain(PLAN_OFF_LIMITS_LABEL);
    sw.attrs.onclick();
    await byId(plans.view("alcohol"), "save").attrs.onclick();
    expect(writes[0].value).toMatchObject({ text: "Weekends only", ai_off_limits: true, ai_may_read: true });
  });
  it("marked_only: shows the mark switch and a save never clears a stored Off-limits", async () => {
    const { plans, writes } = screen("marked_only", [{ id: "a", text: "Private", ai_may_read: 0, ai_off_limits: 1 }]);
    const v = plans.view("alcohol");
    expect(byId(v, "ai_may_read")).toBeTruthy();
    expect(words(v)).toContain(PLAN_MARK_LABEL);
    byId(v, "ai_may_read").attrs.onclick();
    await byId(plans.view("alcohol"), "save").attrs.onclick();
    expect(writes[0].value).toMatchObject({ ai_may_read: true, ai_off_limits: true });
  });
});
