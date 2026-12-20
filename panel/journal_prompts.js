// Guided journaling (cutback-journal-1, Jonah 2026-12-20): fixed questions WE write, per thing, plus free writing. No AI. An entry stores the prompt's
// id, so an id is never reused for other words; changing a question means a new id and a new signed pod release. All wording DRAFT.
export const PROMPTS = {
  alcohol: [
    ["al1", "What were you doing when you wanted a drink?"],
    ["al2", "What did you do, or what did you have instead?"],
    ["al3", "Who were you with, or were you on your own?"],
    ["al4", "How do you feel about today?"],
    ["al5", "What helped today?"],
  ],
  tobacco: [
    ["to1", "What were you doing when the urge came?"],
    ["to2", "What did you do next?"],
    ["to3", "Where were you, and who was there?"],
    ["to4", "How do you feel about today?"],
    ["to5", "What helped today?"],
  ],
  vaping: [
    ["va1", "What were you doing when you reached for it?"],
    ["va2", "What did you do next?"],
    ["va3", "Where were you, and who was there?"],
    ["va4", "How do you feel about today?"],
    ["va5", "What helped today?"],
  ],
  doomscrolling: [
    ["dm1", "What were you doing just before you picked up your phone?"],
    ["dm2", "What were you looking at?"],
    ["dm3", "What did you do after you put it down?"],
    ["dm4", "How do you feel about today?"],
    ["dm5", "What helped today?"],
  ],
  something_else: [
    ["se1", "What happened today?"],
    ["se2", "What were you doing when the urge came?"],
    ["se3", "What did you do instead?"],
    ["se4", "How do you feel about today?"],
    ["se5", "What helped today?"],
  ],
};

const ALL = new Map(Object.values(PROMPTS).flat());
export const promptText = (id) => ALL.get(id) || "";
