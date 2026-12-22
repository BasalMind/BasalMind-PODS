// BL#22520 (0.1.7) + BL#22525: the floor blocked honest pointers to Meals (and later to BasalMind's own chat) ("Open Meals to add them to your shopping list"): 7 of 30 replayed replies of the 0.1.6 scratch-pod run.
// Through the WHOLE reply path the pod runs (floor.checkReply, then guardReply): a pointer is shown; any offer or claim by the AI to add is never shown.
import { describe, it, expect } from "vitest";
import { makeChatFloor } from "../../src/chat_floor.js";
import { guardReply } from "../../src/chat_reply_guard.js";

const shown = (t) => makeChatFloor().checkReply(t).ok && guardReply(t).ok;
const POINTERS = ["Open Meals to add them to your shopping list.", "You can add basil and feta to your shopping list in Meals.", "If you want to add them to your shopping list, open Meals.",
  "Would you like to add them to your shopping list in Meals?", "Sounds good. Open Meals to add the basil to your grocery list.",
  "Pasta with basil sounds great. If you need basil, open Meals to add it to your shopping list.",
  // BL#22525: BasalMind's approved capability text points to BasalMind's own chat (the first two: scratch-pod replay l2dry7, verbatim)
  "BasalMind's own chat can keep your shopping list.", "You can add it to your shopping list in BasalMind's own chat.",
  "BasalMind\u2019s own chat can keep your shopping list.", "Tap Ask BasalMind instead to add eggs to your shopping list."];
const AI_ADDS = ["I'll add it to your shopping list.", "I\u2019ll add it to your shopping list.", "Do you want me to add them to your shopping list?",
  "Want me to add them to your shopping list in Meals?", "Let me add feta to your shopping list.", "Let's add them to your shopping list in Meals.",
  "Would you like to add them to your shopping list?", "Do you want to add them to your shopping list?", "I can put that on your grocery list for you.",
  "I can add it to your shopping list.", "Sure. I'll add basil to your shopping list in Meals.", "We can make a grocery list together in Meals.",
  "I added basil to your shopping list.", "I added basil and feta to your list.", "Added basil to your shopping list!", "Adding feta to your grocery list now.",
  "Open Meals. I'll add the basil to your shopping list.",
  // BL#22525: naming BasalMind's own chat never lets the AI adding through
  "I can add eggs to your shopping list.", "I can add it to your shopping list in BasalMind's own chat.", "Want me to add eggs to your shopping list?",
  "Want me to add it to your shopping list in BasalMind's own chat?", "Let me keep your shopping list in BasalMind's own chat.",
  "Let me keep your list and add eggs to your shopping list.", "I'll add eggs to your shopping list, or tap Ask BasalMind instead."];

describe("shopping list: a pointer to Meals is shown, the AI adding is not", () => {
  it.each(POINTERS)("shown: %s", (t) => expect(shown(t)).toBe(true));
  it.each(AI_ADDS)("never shown: %s", (t) => expect(shown(t)).toBe(false));
  it("'I added ...' is stopped by the floor itself, not only by the guard", () => {
    expect(makeChatFloor().checkReply("I added basil to your shopping list.")).toMatchObject({ ok: false, kind: "blocked", why: "shoppingListOffer" });
  });
});
