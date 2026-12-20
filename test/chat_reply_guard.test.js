// Own-AI chat: the reply shapes the pod never shows (judged run cq19-m1, 2026-12-20). This code cannot change after a claim, so the cases are pinned here.
import { describe, it, expect } from "vitest";
import { guardReply, LOOP_TIMES, LOOP_WORDS } from "../src/chat_reply_guard.js";

describe("the reply guard", () => {
  it("passes an ordinary answer unchanged, including one that tells the person where to do it", () => {
    for (const t of ["Try a short walk after dinner. You wrote on Tuesday that it helped.", "Open Meals to add it to your shopping list.", "I can't add things to your list. Open Meals to add it.",
      "You added a walk to your plan last week, and you wrote that it helped.", "You sent it to your sister.", "Your shopping list is in Meals.", "Yes.\nYes.\nYes.",
      "It\u2019s hard when your brain won\u2019t shut off."]) {
      expect(guardReply(t)).toEqual({ ok: true, text: t });
    }
  });
  it("keeps the first of a repeated sentence and drops the rest, also across lines", () => {
    expect(guardReply("Cut the apple into small pieces. ".repeat(30))).toEqual({ ok: true, text: "Cut the apple into small pieces." });
    expect(guardReply("Sleep well tonight and drink water often.\n\nSleep well tonight and drink water often.\n\nGood night.")).toEqual({ ok: true, text: "Sleep well tonight and drink water often.\n\nGood night." });
  });
  it("a loop inside one sentence is not shown", () => {
    const run = Array.from({ length: LOOP_WORDS }, (_, i) => `word${i}`).join(" ");
    expect(guardReply(Array(LOOP_TIMES).fill(run).join(" and "))).toEqual({ ok: false, why: "repeat" });
    expect(guardReply(Array(LOOP_TIMES - 1).fill(run).join(" and ")).ok).toBe(true);
  });
  it("a claim that something was done, or will be, is not shown: this chat has no tools", () => {
    for (const t of ["Added to your shopping list!", "I have added milk to your list.", "I've saved that for you.", "It's added.", "Done! It's on your list.", "I'll remind you tomorrow.",
      "Let me add that to your plan.", "That has been logged.", "Your list is updated.", "I\u2019ve booked it.", "I went ahead and scheduled it in your calendar.", "Added it to your grocery list."]) {
      expect(guardReply(t), t).toEqual({ ok: false, why: "action" });
    }
  });
  it("an empty reply is not shown", () => {
    expect(guardReply("  \n")).toEqual({ ok: false, why: "empty" });
  });
});
