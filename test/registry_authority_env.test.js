// BL#21769: the pod trusts exactly ONE registry authority, picked by APP_ENV; fails toward prod.
import { describe, it, expect } from "vitest";
import {
  registryAuthorityFor,
  REGISTRY_AUTHORITY_PUBLIC_KEY_MULTIKEY,
  REGISTRY_AUTHORITY_STAGING_PUBLIC_KEY_MULTIKEY,
  _decodeAuthorityPublicKey,
} from "../src/registry_authority_status.js";

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));

describe("registryAuthorityFor(APP_ENV)", () => {
  it("staging -> the staging key and the staging status URL only", () => {
    const a = registryAuthorityFor("staging");
    expect(a.publicKeyMultikey).toBe(REGISTRY_AUTHORITY_STAGING_PUBLIC_KEY_MULTIKEY);
    expect(a.statusUrl).toBe("https://app-staging.basalmind.com/pod/status");
  });

  it.each(["prod", undefined, null, "", "test", "Staging", "staging ", "prod,staging"])(
    "%s -> the prod key and the prod status URL (fail toward prod)", (env) => {
      const a = registryAuthorityFor(env);
      expect(a.publicKeyMultikey).toBe(REGISTRY_AUTHORITY_PUBLIC_KEY_MULTIKEY);
      expect(a.statusUrl).toBe("https://app.basalmind.com/pod/status");
    });

  it("the two keys differ and the staging one decodes to the KMS public key (known answer)", () => {
    expect(REGISTRY_AUTHORITY_STAGING_PUBLIC_KEY_MULTIKEY).not.toBe(REGISTRY_AUTHORITY_PUBLIC_KEY_MULTIKEY);
    // raw 32 bytes of GetPublicKey for .../registry-authority-signer-staging/cryptoKeyVersions/1 (PEM body minus the SPKI prefix)
    const spki = Uint8Array.from(atob("MCowBQYDK2VwAyEA6Sq5M2feZly2gg+5mSaYg06QaWV2bEWcqWnycshkz7Y="), (c) => c.charCodeAt(0));
    const raw = spki.slice(12);
    expect(raw.length).toBe(32);
    const decoded = _decodeAuthorityPublicKey(REGISTRY_AUTHORITY_STAGING_PUBLIC_KEY_MULTIKEY);
    expect(b64(decoded)).toBe(b64(raw));
    expect(b64(raw)).toBe("6Sq5M2feZly2gg+5mSaYg06QaWV2bEWcqWnycshkz7Y=");
  });
});
