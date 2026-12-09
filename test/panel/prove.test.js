// Genesis holder proof (BL#20357): /prove runs ONE assertion with the pod's first passkey over a
// BasalMind registry-signed nonce, then the service key signs
// ["basalmind-pod-genesis-holder-v1", nonce, did, credential_id, binding_hash].
import { SELF } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { bytesToBase64Url, base64UrlToBytes, verifyEd25519 } from "../../src/encoding.js";
import { importSeed } from "../log_builder.js";
import { SEEDS } from "../test_keys.js";
import { call, setupPod, authenticator, O, PANEL_POD, resetPod } from "./helpers.js";

beforeEach(resetPod);

const HASH = "a".repeat(64);
async function signed(doc, seed = SEEDS.registryAuthority) {
  const payload = new TextEncoder().encode(JSON.stringify(doc));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, await importSeed(seed), payload));
  return `${bytesToBase64Url(payload)}.${bytesToBase64Url(sig)}`;
}
const holderDoc = (s, over = {}) => ({
  purpose: "genesis_holder", nonce: "holder-nonce-0123456789", audience: s.did, credential_id: s.credentialId,
  binding_hash: HASH, expires_at: new Date(Date.now() + 120_000).toISOString(), ...over,
});
// top-level page: crossOrigin false, no topOrigin
async function prove(s, nonce, { auth, credentialId } = {}) {
  const b = await call("/prove/api/begin", { body: { nonce } });
  if (b.status !== 200) return b;
  const a = await (auth ?? s.auth).get({ challenge: b.json.challenge, origin: O, crossOrigin: false });
  return call("/prove/api/finish", {
    body: { nonce, assertion: { challenge: b.json.challenge, credential_id: credentialId ?? a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature } },
  });
}

describe("/prove (genesis holder proof)", () => {
  it("serves the page top-level only, under the strict CSP", async () => {
    const r = await SELF.fetch(`${O}/prove`);
    expect(r.status).toBe(200);
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await r.text()).toContain('src="/assets/prove.js"');
    expect((await SELF.fetch(`${O}/assets/prove.js`)).status).toBe(200);
  });

  it("signs the holder statement with the service key after the first passkey's tap", async () => {
    const s = await setupPod();
    expect(s.finish.status, s.finish.text).toBe(200);
    const doc = holderDoc(s);
    const r = await prove(s, await signed(doc));
    expect(r.status, r.text).toBe(200);
    const url = new URL(r.json.return_url);
    expect(url.origin).toBe(PANEL_POD.app);
    expect(url.pathname + url.search).toBe("/account?space=holder");
    const frag = JSON.parse(new TextDecoder().decode(base64UrlToBytes(url.hash.slice("#holder=".length))));
    expect(frag.nonce).toBe(doc.nonce);
    // the service key the DIDDoc publishes (what core verifies against); a panel pod's /status does not carry it
    const svc = s.begin.json.service_key;
    expect(svc).toMatch(/^z6Mk/);
    const preimage = new TextEncoder().encode(JSON.stringify(["basalmind-pod-genesis-holder-v1", doc.nonce, s.did, s.credentialId, HASH]));
    expect(await verifyEd25519(svc, base64UrlToBytes(frag.signature), preimage)).toBe(true);
  });

  it("refuses a nonce not signed by a registry authority, for another pod, expired, or of another purpose", async () => {
    const s = await setupPod();
    const bad = [
      await signed(holderDoc(s), SEEDS.mallory),
      await signed(holderDoc(s, { audience: "did:webvh:x:other.example" })),
      await signed(holderDoc(s, { expires_at: new Date(Date.now() - 1000).toISOString() })),
      await signed(holderDoc(s, { expires_at: new Date(Date.now() + 3_600_000).toISOString() })),
      await signed({ nonce: "liveness-nonce-0123456789", audience: s.did, expires_at: new Date(Date.now() + 60_000).toISOString() }),
      await signed(holderDoc(s, { binding_hash: "nothex" })),
      "garbage",
    ];
    for (const n of bad) {
      const b = await call("/prove/api/begin", { body: { nonce: n } });
      expect([400, 401]).toContain(b.status);
      expect(["bad_holder_nonce"]).toContain(b.json.error);
    }
  });

  it("refuses an assertion from any passkey other than the genesis one", async () => {
    const s = await setupPod();
    const other = await authenticator();
    const r = await prove(s, await signed(holderDoc(s)), { auth: other });
    expect(r.status).toBe(401);
    expect(r.json.error).toBe("assertion_failed");
  });

  it("refuses a claimed credential id that is not the one the nonce names", async () => {
    const s = await setupPod();
    const r = await prove(s, await signed(holderDoc(s)), { credentialId: "AAAA" });
    expect(r.status).toBe(401);
  });

  it("answers not_set_up before genesis", async () => {
    const b = await call("/prove/api/begin", { body: { nonce: "x.y" } });
    expect(b.status).toBe(409);
  });
});
