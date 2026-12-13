# BasalMind PODS

The code of a BasalMind pod: a private space that runs as a Cloudflare Worker with a Durable Object
(SQLite storage) **in the person's own Cloudflare account** and keeps their sensitive data there.
BasalMind's servers do not hold that data and cannot read it.

## How a person gets a pod today (deploy path C, the claim flow)

The person starts it from the PODS card in BasalMind (Account). The card's pod steps sit in two
Cloudflare quadrants:

1. **Start** -- agree to the claim terms (consent `pod_cloudflare_claim`) and the face check terms
   (`biometric_face_reauth`), then **make** the pod: BasalMind creates a temporary Cloudflare
   account, uploads a signed release of this repo to it, and turns on its `*.workers.dev` address.
2. **Claim** -- the person opens Cloudflare's claim link, signs in to (or creates) their own
   Cloudflare account and accepts Cloudflare's terms. After the claim, the Worker, its data and its
   credentials belong to that account. An unclaimed temporary account is deleted by Cloudflare
   (about one hour) and nothing is kept.
3. **Finish** --
   - **Set up**: on the pod's own `/setup` page the browser makes the pod's root key, signs the
     did:webvh genesis entry and one binding statement over BasalMind's bind nonce, registers the
     pod's first passkey (relying party = the pod's own host), then discards the root key.
   - **Confirm**: on the pod's `/prove` page, one unlock with that first passkey; the pod signs
     BasalMind's nonce with its service key (genesis holder proof).
   - **Face check** and **bind**: BasalMind checks the genesis log, the binding statement and the
     holder proof, and records the pod as the person's bound pod. A first bind without the holder
     proof is refused (`holder_proof_missing`).

The GitHub quadrants on the same card are for the person's website. They are separate from the pod:
a pod needs nothing from GitHub, and nothing in this repo runs on GitHub for a pod.

Where it is switched on: staging only. Production has the claim flow switched off.

## Signed releases

A pod runs a **release**: a manifest over the Worker code, panel assets, bindings, migrations and
data homes, signed by two different pinned Ed25519 keys. `ci-1` is Google Cloud KMS and only usable
by this repo's release workflow on `main`. `hw-1` is a YubiKey that needs a PIN and a touch. The
public keys are in `release/keys.json`, which must match core's
`BasalTribe/basaltribe/pod_release_pins.json`. BasalMind verifies both signatures before it uploads
a release; the pod itself does not check release keys. Steps: `release/SIGNING.md`.

| Release | Signatures | Notes |
|---|---|---|
| 0.1.0 | ci-1, hw-1 | first signed release, built from `6556e2d`; adds `/prove` |
| 0.1.1 | ci-1, hw-1 | below the minimum: a pod on it is asked to update |
| 0.1.2 | ci-1, hw-1 | built from `0a0a5ab`; medical safety: no typed text leaves or enters the pod. The release installed on staging |

BasalMind's app does not open the panel of a pod older than 0.1.2 (`MIN_POD_VERSION` in core's
`pod_port.py`); it answers that an update is needed.

## What is inside

- `src/index.js` -- the Worker and the `PodRoot` Durable Object, routes and pages:
  - `/` -- a plain landing page (no script, no cookie, nothing from the pod's state).
  - `/status`, `/.well-known/did.jsonl`, `/challenge` -- public.
  - `/setup` -- registers the first passkey, behind a one-time setup grant; `/setup/add` -- adds a device.
  - `/prove` -- the genesis holder proof.
  - `/panel`, `/open` -- the panel: `/panel` may only be framed by the BasalMind app origin; `/open`
    is the same panel top-level.
- `src/panel_auth.js` -- the panel security kernel: one-time setup / recovery grant, pod-origin
  passkeys, single-use purpose-bound challenges, 12 h sessions (only a hash is stored; the token lives
  in the panel's memory), and a content-free, hash-chained access log. It shares no code with the
  signed-request kernel.
- `src/webauthn.js` -- WebAuthn registration and assertion checks (ES256, attestation none).
- `src/did_log.js` -- did:webvh v1.0 log verification.
- `src/facet_store.js` -- the generic facet store built from `schema/dist/bundle.js`. Only facets whose
  data category's home is `customer_pod` exist (today: `health`). Writes are receipts; Undo is a
  superseding op; undo copies are purged after 24 h.
- `src/registry_authority_status.js` -- the one registry authority (public key + status URL) the pod
  trusts, chosen by its `APP_ENV` binding: staging pods trust the staging authority, every other pod
  the production one.
- `panel/` -- panel, setup and prove pages, built into `src/panel_assets.generated.js` by
  `npm run assets:build` and served from the release bytes.
- `schema/` -- the shared pod schema package (pure JS ESM, zod/mini):
  - `schema/facets/health.js` -- v1: allergies, medications, history, providers, insurance; no member
    or policy ID field.
  - `schema/facets/money.js` -- v1, mirrors BasalMind money M1/M2, integer cents. Its data home is
    `postgres`, so the pod does not create it.
  - `schema/facets/memoir.js` -- v0 placeholder, not deployable.
  - `schema/postmessage.js` and `schema/host.js` -- the content-free message contract between the
    panel and BasalMind's page.
  - `schema/homes.json` -- the data home of each category.
  - `npm run schema:build` writes `schema/dist/` (JSON Schema + SQLite migration per facet, and
    `manifest.json` with a CIDv1 `spec_cid`); `npm run schema:check` fails if `dist/` is stale.
    `schema/dist/manifest.json` itself is unsigned (`signature: null`); the release manifest that
    carries its `spec_cid` is what gets signed.
- `release/` -- `release.mjs` (build, attach, verify), `yubikey_sign.py`, `keys.json`, `SIGNING.md`.
- `docs/panel-api.md` -- the panel contract.
- Tests: `npm ci && npm test` runs them in the real Workers runtime
  (`@cloudflare/vitest-pool-workers`), not a mock. Browser proof: `test/e2e/` (local `wrangler dev` +
  Playwright).

## Retired: the GitHub template path (path A)

This repo used to be a GitHub template. A person copied it, added their own Cloudflare token as repo
secrets, built a genesis DID on their own device, and ran **Setup Pod** (`.github/workflows/setup-pod.yml`)
with `owner_did`. That made a pod bound to `OWNER_DID` that spoke only signed requests
(`src/signed_request.js`; routes `PUT /.well-known/did.jsonl`, `/export`, `/policy/grants`, `/facets`).

BasalMind no longer offers that path (BL#20408: the GitHub and Cloudflare self-host consents are
retired). The workflow and the signed-request routes are still in this repo, and a pod with
`OWNER_DID` still runs them. Panel routes do not exist on such a pod, and signed routes do not exist
on a panel pod.

## License

Apache License 2.0 -- see `LICENSE`.
