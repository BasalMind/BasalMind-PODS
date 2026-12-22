// Facet `plans` v1 -- the person's own plan, in their own words, for something they are cutting back on (BasalMind stage cutback-journal-1,
// Jonah 2026-12-20: these plans are stored in the person's pod, not in BasalMind). One list per thing, and each list holds at most ONE row
// (src/facet_store.js). No score, no date of its own, no derived field.
import { z } from "zod/mini";
import { Txt } from "../lib.js";

export const PLAN_THINGS = ["alcohol", "doomscrolling", "tobacco", "vaping"];

export const Plan = z.strictObject({
  text: Txt(1000),
  ai_may_read: z._default(z.boolean(), false),      // the person's own yes, per plan; a new plan is no
  ai_off_limits: z._default(z.boolean(), false),      // seamless own-AI (Jonah 2026-12-22): read only in mode all_but_off_limits; the person's own "never", default no
});

export const facet = {
  name: "plans",
  version: 1,
  status: "stable",
  category: "hipaa_adjacent",
  deployable: true,
  lists: Object.fromEntries(PLAN_THINGS.map((thing) => [thing, Plan])),
};
