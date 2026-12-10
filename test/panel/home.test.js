// The bare address (BL#21754): Cloudflare's "Your site is live" page links to https://<pod>/ after the claim, and the pod answered
// {"error":"not found"}, so the person thought the claim had failed. "/" is now a plain page: the product name, "this is your private
// space", and a link back to BasalMind. No script, no cookie, no data, nothing from the pod's state (no setup token, no DID, no ids).
import { SELF } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { setupPod, O, PANEL_POD, resetPod } from "./helpers.js";

beforeEach(resetPod);

describe("GET / (the pod's bare address)", () => {
  it("is a plain page that links back to BasalMind, under the strict CSP, with no script and no cookie", async () => {
    const r = await SELF.fetch(`${O}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    const csp = r.headers.get("content-security-policy");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("default-src 'none'");
    const html = await r.text();
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("BasalMind");
    expect(html).toContain("private space");
    expect(html).toContain(`href="${PANEL_POD.app}/"`);          // APP_ENV=prod in this project: the prod app origin
    expect(html.isWellFormed?.() ?? true).toBe(true);
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(html)).toBe(true);          // ASCII only
  });

  it("shows nothing from the pod, before or after setup", async () => {
    const before = await (await SELF.fetch(`${O}/`)).text();
    const s = await setupPod();
    expect(s.finish.status, s.finish.text).toBe(200);
    const after = await (await SELF.fetch(`${O}/`)).text();
    expect(after).toBe(before);          // static bytes: no state, no DID, no credential id, no grant token
    expect(after).not.toContain(PANEL_POD.genesis.token);
    expect(after).not.toContain(PANEL_POD.genesis.id);
    expect(after).not.toContain(s.did);
  });

  it("only GET: other methods on / still 404 before any Durable Object wakes", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await SELF.fetch(`${O}/`, { method })).status).toBe(404);
    }
  });
});
