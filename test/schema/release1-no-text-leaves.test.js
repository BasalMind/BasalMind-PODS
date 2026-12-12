// Release 1 (medical-safety-fixes-1, BL#21901): truth tests for the pod's own statements S3 (first sentence) and S5, and for "nothing in these lists leaves the pod".
// They read the SOURCE that ships (panel/, src/, schema/, wrangler.jsonc), so a change that adds a way out for typed text fails here.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PanelOut, PanelIn } from "../../schema/postmessage.js";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const srcFiles = () => readdirSync(new URL("../../src/", import.meta.url)).filter((n) => n.endsWith(".js") && !n.endsWith(".generated.js")).map((n) => "src/" + n);
const shipped = () => ["panel/panel.js", ...srcFiles()];
const ID = "6f1c2f0e-3b7a-4c55-9d1e-0a1b2c3d4e5f";

describe("release 1: no typed text leaves the pod", () => {
  it("no telemetry, logging or beacon path exists in the shipped code", () => {
    for (const p of shipped()) {
      const s = read(p);
      for (const bad of ["console.", "sendBeacon", "XMLHttpRequest", "new WebSocket", "new Image(", "EventSource", "importScripts", "writeDataPoint"]) {
        expect(s.includes(bad), `${p}: ${bad}`).toBe(false);
      }
    }
    const w = read("wrangler.jsonc");
    for (const bad of ["observability", "logpush", "tail_consumers", "analytics_engine_datasets"]) expect(w.includes(bad), bad).toBe(false);
  });
  it("the panel's only network call is same-origin, without cookies, and the CSP allows nothing else", () => {
    const panel = read("panel/panel.js");
    expect(panel.match(/\bfetch\(/g)).toHaveLength(1);
    expect(panel).toContain('credentials: "omit"');
    expect(panel).not.toMatch(/fetch\(\s*["'`]https?:/);
    expect(read("src/index.js")).toContain("connect-src 'self'");
  });
  it("no outbound postMessage can carry text, and no inbound one either", () => {
    const outOk = [{ type: "ready", v: 1 }, { type: "state", state: "locked" }, { type: "saved", facet: "health", op_id: ID },
      { type: "undone", facet: "health", op_id: ID }, { type: "height", px: 560 }, { type: "add_device" }];
    for (const m of outOk) expect(PanelOut.safeParse(m).success, m.type).toBe(true);
    for (const m of [...outOk.map((m) => ({ ...m, text: "peanut" })), { type: "copy_leave_out", text: "peanut" }, { type: "remove_leave_out", text: "peanut" }]) {
      expect(PanelOut.safeParse(m).success, JSON.stringify(m)).toBe(false);
    }
    expect(PanelIn.safeParse({ type: "prefill", facet: "health", list: "allergies", field: "substance", text: "peanut" }).success).toBe(false);
    expect(PanelIn.safeParse({ type: "leave_out_result", ok: false }).success).toBe(false);
    const panel = read("panel/panel.js");
    expect(panel).not.toMatch(/copy_leave_out|remove_leave_out|leave_out_result|prefill/);
  });
  it("the worker refuses leave_out and never answers with a list word", () => {
    const store = read("src/facet_store.js");
    expect(store).toContain('if (body.leave_out === true) throw new FacetError(400, "leave_out_not_allowed");');
    expect(store).not.toMatch(/leave_out_text:/);
  });
});

describe("release 1: the pod's own statements", () => {
  it("S3 first sentence and S5 are shown word for word, and the pod never says 'No known allergies'", () => {
    const panel = read("panel/panel.js");
    expect(panel).toContain('export const S3_POD = "This list does not change your meal ideas or vendor meals.";');
    expect(panel).toContain('export const S5 = "Your own notes. They may be incomplete and are not a medical record. An empty list does not mean no allergies.";');
    expect(panel).toContain('export const S5_MEDICATIONS = "Your own notes. They may be incomplete and are not a medical record. An empty list does not mean no medications.";');
    expect(panel).toContain("const LIST_NOTES = { health: { allergies: [S3_POD, S5], medications: [S5_MEDICATIONS] } };");
    expect(panel.toLowerCase()).not.toContain("no known allergies");
    expect(panel).not.toContain("food leave-outs");
    expect(panel).toContain('return "Saved to your " + noun() + ".";');
  });
  it("S3 is true: the allergy form has no tick and no save sends leave_out", () => {
    const panel = read("panel/panel.js");
    expect(panel).not.toMatch(/f_tick|leave_out|Also leave this out/);
  });
});
