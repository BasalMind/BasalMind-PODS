// Content-free panel <-> host messages (DESIGN s4, s6.3; FABLE-REVIEW-P2 1.1-1.9).
// Strict: no other fields. Both sides MUST pin targetOrigin when posting and
// check event.origin AND event.source on receipt (schema/host.js does it for
// BasalMind's page; the panel does it in panel.js).
//
// Out of the panel (to BasalMind's page):
//   ready {v}                 the panel loaded; the page sends show only after it
//   state {locked|unlocked}   lock state only, never counts
//   saved / undone {facet, op_id}   ids only
//   height {px}               ONLY from PANEL_HEIGHTS (data-independent; 1.3)
//   (release 1, medical-safety-fixes-1: copy_leave_out / remove_leave_out are REMOVED -- no
//    list value ever leaves the pod. A host must keep answering an OLDER panel's copy/remove
//    with leave_out_result {ok:false} until BasalMind's MIN_POD_VERSION excludes 0.1.1.)
//   add_device                the person pressed "Add a device": the PAGE opens
//                             https://<pod>/setup/add top-level (no allow-popups; 1.7)
//   smart_search_ask {nonce}  the person asked to turn Smarter search on: the PAGE shows the words, records the yes and answers
//   smart_search_off          the person switched it off (the page records the withdrawal)
//   open_source {id}          (0.1.6) the person tapped a plan's source link: the PAGE opens the address it holds for that id, from its own list
//                             (no allow-popups; a pod never names the address)
//   open_pod_tab {facet}      (seamless) the person wants their AI to read MORE: that is chosen only in the pod's own tab, so the PAGE opens
//                             https://<pod>/open/<facet> top-level (no allow-popups). Carries nothing else.
// Into the panel (from BasalMind's page):
//   smart_search_ok {nonce, version}  the answer to THIS panel's pending ask; any other is ignored, so the page alone never turns it on
//   show {facet, list?}       switch the open tile without a reload (keeps the session)
//   lock                      BasalMind sign-out: the panel drops its session
//   (release 1: prefill {text} is REMOVED -- no text ever comes into the panel from the page)
import { z } from "zod/mini";

const Facet = () => z.string().check(z.regex(/^[a-z][a-z0-9_]{1,31}$/));
const Field = () => z.string().check(z.regex(/^[a-z][a-z0-9_]{0,63}$/));

export const PROTOCOL_VERSION = 1;
// The only heights the panel may announce: locked/compact, list view, form open.
export const PANEL_HEIGHTS = [320, 560, 720];

export const PanelOut = z.union([
  z.strictObject({ type: z.literal("ready"), v: z.literal(PROTOCOL_VERSION) }),
  z.strictObject({ type: z.literal("state"), state: z.enum(["locked", "unlocked"]) }),
  z.strictObject({ type: z.literal("saved"), facet: Facet(), op_id: z.uuid() }),
  z.strictObject({ type: z.literal("undone"), facet: Facet(), op_id: z.uuid() }),
  z.strictObject({ type: z.literal("height"), px: z.union(PANEL_HEIGHTS.map((h) => z.literal(h))) }),
  z.strictObject({ type: z.literal("add_device") }),
  z.strictObject({ type: z.literal("smart_search_ask"), nonce: z.uuid() }),
  z.strictObject({ type: z.literal("smart_search_off") }),
  z.strictObject({ type: z.literal("open_source"), id: Field() }),
  z.strictObject({ type: z.literal("open_pod_tab"), facet: z.enum(["journal", "plans", "health"]) }),      // the facets that have something to do in the pod's own tab (read mode, export, delete all): health joined with BL#22532
]);

export const PanelIn = z.union([
  z.strictObject({ type: z.literal("show"), facet: Facet(), list: z.optional(Field()) }),
  z.strictObject({ type: z.literal("lock") }),
  z.strictObject({ type: z.literal("smart_search_ok"), nonce: z.uuid(), version: z.string().check(z.regex(/^[A-Za-z0-9._-]{1,40}$/)) }),
]);

// ---- Seamless own-AI chat (FRAME-CONTRACT.md v1, L-a). Two pod frames in BasalMind's chat thread: the ENGINE strip (/chat) and one BUBBLE (/chat/bubble#t=<turn_id>) per own-AI
// reply. NO message below has a text field: reply words never reach BasalMind's page. Only an opaque turn_id crosses. A test pins the exact members of each union.
const TurnId = () => z.string().check(z.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Held = () => z.nullable(z.string().check(z.regex(/^[0-9a-f]{64}$/)));
// The only heights a frame may announce. ENGINE: 32 = unlocked (Clear chat / Lock), 56 = the lock line. BUBBLE: the smallest step that fits (above 440 the bubble scrolls inside).
export const ENGINE_HEIGHTS = [32, 56];
export const BUBBLE_HEIGHTS = [56, 88, 120, 152, 184, 248, 312, 440];

// BasalMind's page -> the engine frame (the page's signed hand-off, the signed rule file, sign-out). There is no "clear": nothing the page sends can change or delete pod state.
export const ChatIn = z.union([
  z.strictObject({ type: z.literal("turn"), turn_id: TurnId(), payload: z.string().check(z.minLength(1), z.maxLength(45_000)), signature: z.string().check(z.minLength(1), z.maxLength(400)) }),
  z.strictObject({ type: z.literal("rules"), file: z.string().check(z.minLength(1), z.maxLength(300_000)) }),
  z.strictObject({ type: z.literal("lock") }),
]);
// The engine frame -> BasalMind's page.
export const ChatEngineOut = z.union([
  z.strictObject({ type: z.literal("ready"), held: Held() }),
  z.strictObject({ type: z.literal("state"), state: z.enum(["locked", "unlocked"]) }),
  z.strictObject({ type: z.literal("done"), turn_id: TurnId(), answered: z.boolean(), need_bundle: z.boolean(), held: Held() }),
  z.strictObject({ type: z.literal("height"), px: z.union(ENGINE_HEIGHTS.map((h) => z.literal(h))) }),
]);
// A bubble frame -> BasalMind's page. Steps, not pixels: the page learns only the rough length of the reply.
export const ChatBubbleOut = z.union([
  z.strictObject({ type: z.literal("bubble_height"), turn_id: TurnId(), px: z.union(BUBBLE_HEIGHTS.map((h) => z.literal(h))) }),
]);
