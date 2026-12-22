// Facet `journal` v1 -- the person's own private journal about something they are cutting back on (BasalMind stage cutback-journal-1,
// Jonah 2026-12-20: "those journal entries should only live in the user's own cloudflare pod"; "never do any interpretation or opinions").
// One list. text is capped so one saved request stays under the body cap of the panel's /ops route (32 KiB: 5000 characters at JSON's worst case of
// 6 bytes each). No score, no count, no derived field.
import { z } from "zod/mini";
import { Txt } from "../lib.js";

export const Entry = z.strictObject({
  thing: z.enum(["alcohol", "doomscrolling", "something_else", "tobacco", "vaping"]),
  day: Txt(10).check(z.regex(/^\d{4}-\d{2}-\d{2}$/)),
  prompt: z.optional(Txt(8)),
  text: Txt(5000),
  ai_may_read: z._default(z.boolean(), false),      // the person's own yes, per entry (Jonah 2026-12-20); a new entry is no
  ai_off_limits: z._default(z.boolean(), false),      // seamless own-AI (Jonah 2026-12-22): read only in mode all_but_off_limits; the person's own "never", default no
});

export const facet = {
  name: "journal",
  version: 1,
  status: "stable",
  category: "hipaa_adjacent",
  deployable: true,
  lists: { entries: Entry },
};
