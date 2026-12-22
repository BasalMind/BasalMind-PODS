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

// ---- Seamless own-AI chat (FRAME-CONTRACT.md v2, L-a). ONE pod frame (/chat), a fixed size chosen by BasalMind's page from its own layout only, draws the whole own-AI conversation AND the
// box the person types in. The frame sends out ONLY what the person's own tap causes: no message exists for a reply finishing, a length, a height, a load, an error or a lock. A test pins
// the exact members of each union and that no field of an outbound message can carry anything but the person's own typed words.
const TurnId = () => z.string().check(z.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Held = () => z.nullable(z.string().check(z.regex(/^[0-9a-f]{64}$/)));
export const SAY_MAX = 4000;
export const TEXT_MAX = 4000;
export const REPORT_ANSWER_MAX = 12000;

// BasalMind's page -> the chat frame: the signed hand-off, the signed rule file, sign-out, and `say`: one line of BasalMind's own, shown and forgotten; `re` (optional) = the nonce of the message it ANSWERS, and only a matching `re` ends the frame's wait (display-only: never stored, never
// given to the model, never able to change or delete pod state). There is no "clear", no "show" and no way to draw a line as the person.
export const ChatIn = z.union([
  z.strictObject({ type: z.literal("turn"), turn_id: TurnId(), payload: z.string().check(z.minLength(1), z.maxLength(85_334)), signature: z.string().check(z.minLength(1), z.maxLength(400)) }),
  z.strictObject({ type: z.literal("rules"), file: z.string().check(z.minLength(1), z.maxLength(300_000)) }),
  z.strictObject({ type: z.literal("lock") }),
  z.strictObject({ type: z.literal("say"), text: z.string().check(z.minLength(1), z.maxLength(SAY_MAX)), id: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{1,64}$/))), re: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{22}$/))) }),
]);
// The chat frame -> BasalMind's page. Each one is caused by the person's own tap in the frame.
//   submit    : Send in the pod's box. The person's own words, a fresh nonce the pod registered with itself, and the hash of the bundle the pod holds.
//   fallback  : "Ask BasalMind instead", tapped on a line the pod drew when it could not answer. The same words again; BasalMind answers and keeps it. The reason is never said. `nonce` is a token the frame minted to pair BasalMind's answer (`say.re`) with this wait. `re` (optional, BL#22546) is the intent nonce the words
//               were first sent under: BasalMind passes it back on between rows so the pod files its answer under the person's message (chat_turn takeBetween).
//   open_pod_tab : "Change in my space": the PAGE opens the pod's own top-level space (a tap there cannot be overlaid by the page); no allow-popups.
export const ChatFrameOut = z.union([
  z.strictObject({ type: z.literal("submit"), nonce: z.string().check(z.regex(/^[A-Za-z0-9_-]{22}$/)), text: z.string().check(z.minLength(1), z.maxLength(TEXT_MAX)), held: Held() }),
  z.strictObject({ type: z.literal("fallback"), text: z.string().check(z.minLength(1), z.maxLength(TEXT_MAX)), nonce: z.string().check(z.regex(/^[A-Za-z0-9_-]{22}$/)),
    re: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{22}$/))) }),
  z.strictObject({ type: z.literal("open_pod_tab"), facet: z.enum(["journal", "plans"]) }),
//   report    : "Send" on the report panel, which showed the person exactly this answer and question first. One answer per message, never automatic, never batched.
  z.strictObject({ type: z.literal("report"), turn_id: TurnId(), question: z.string().check(z.minLength(1), z.maxLength(TEXT_MAX)), answer: z.string().check(z.minLength(1), z.maxLength(REPORT_ANSWER_MAX)) }),
]);
