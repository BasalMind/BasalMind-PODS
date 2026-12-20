// The plan screen with a stand-in DOM: the help lines a save raised stay when the session is gone, and a failed remove keeps the words.
import { describe, it, expect } from "vitest";
import { makePlans, CAUTION } from "../../panel/plans.js";

function el(tag, attrs, ...kids) {
  const node = { tag, attrs: attrs || {}, kids: kids.filter(Boolean), value: "", textContent: "", disabled: false, hidden: false,
    append(...more) { this.kids.push(...more); }, on: {}, addEventListener(t, f) { this.on[t] = f; }, setAttribute() {} };
  if (node.attrs.text) node.textContent = node.attrs.text;
  return node;
}
const all = (n) => [n, ...(n.kids || []).flatMap(all)];
const byId = (n, id) => all(n).find((x) => x.attrs && x.attrs.id === id);
const words = (n) => all(n).map((x) => x.textContent || "").join(" ");

function screen(over) {
  const { items = [], ...rest } = over;
  const d = { el, framed: true, tabs: () => null, footer: () => null, receipt: () => null, render() {}, items: () => items,
    btn: (text, onclick, cls, attrs) => el("button", { text, onclick, ...attrs }), write: async () => null, remove: async () => true, ...rest };
  return makePlans(d);
}

describe("plan screen", () => {
  it("keeps the help lines when the save finds the session gone", async () => {
    const typed = screen({ items: [{ id: "a", text: "I want to die", ai_may_read: 0 }], write: async () => { typed.reset(); return "failed"; } });
    await byId(typed.view("alcohol"), "save").attrs.onclick();
    expect(words(typed.flagBox())).toContain("988");
  });
  it("keeps the unsaved words when a remove fails", async () => {
    const item = { id: "a", text: "Old words", ai_may_read: 0 };
    const plans = screen({ items: [item], remove: async () => false });
    await byId(plans.view("vaping"), "remove").attrs.onclick();
    expect(byId(plans.view("vaping"), "plan-text").value).toBe("Old words");
  });
  it("names the source as a link, never the bare address; framed, a tap asks BasalMind's page to open it by id", () => {
    for (const framed of [true, false]) {
      const sent = [];
      const v = screen({ framed, send: (m) => sent.push(m) }).view("alcohol");
      const a = all(v).find((x) => x.attrs["data-role"] === "plan-source");
      expect([a.tag, a.textContent, a.attrs.href, a.attrs.target, a.attrs.rel]).toEqual(["a", "MedlinePlus: alcohol withdrawal", CAUTION.url, "_blank", "noopener noreferrer"]);
      expect(words(v)).not.toContain("https://");
      let stopped = false;
      if (a.on.click) a.on.click({ preventDefault() { stopped = true; } });
      expect([stopped, sent]).toEqual(framed ? [true, [{ type: "open_source", id: "medlineplus_alcohol_withdrawal" }]] : [false, []]);
    }
  });
});
