// Journal search words (Jonah 2026-12-20: "slept" was not found by "rest"). A fixed list shipped in the pod: no model, nothing is sent anywhere.
// A line is one group: searching one word of a group also finds the others, in the words the person wrote. Keep it short; changing it needs a release.
export const RELATED = [
  "sleep rest nap tired bed awake insomnia",
  "drink beer wine liquor alcohol booze cocktail",
  "smoke cigarette cigar tobacco nicotine",
  "vape nicotine",
  "craving urge tempted temptation",
  "phone scroll screen",
  "stress anxious anxiety worried nervous",
  "sad upset lonely",
  "walk run gym exercise",
  "work job",
].map((line) => line.split(" "));

const IRREGULAR = { slept: "sleep", drank: "drink", drunk: "drink", ate: "eat", eaten: "eat", felt: "feel", woke: "wake", woken: "wake", ran: "run", wine: "wine", wines: "wine" };      // "wine" must not meet "win"

// One plain form of an English word, for comparing two words ("sleeping", "sleepy", "slept" -> "sleep"). Not a dictionary: it only has to treat both sides alike.
export function stem(word) {
  let w = String(word).replace(/['\u2019]s$/, "");
  if (Object.hasOwn(IRREGULAR, w)) return IRREGULAR[w];
  if (w.length > 4 && /ie[sd]$/.test(w)) w = w.slice(0, -3) + "y";
  else {
    if (w.length > 3 && /[^su]s$/.test(w)) w = w.slice(0, -1);      // plural first: "cravings" -> "craving" -> "crav"
    const cut = w.length > 4 && w.endsWith("ing") ? 3 : w.length > 4 && /[^e]ed$/.test(w) ? 2 : 0;
    if (cut) w = w.slice(0, -cut).replace(/([bdgmnprt])\1$/, "$1");
  }
  if (w.length > 5 && w.endsWith("y")) w = w.slice(0, -1);
  return w.length > 3 && w.endsWith("e") ? w.slice(0, -1) : w;
}

const GROUPS = RELATED.map((group) => new Set(group.map(stem)));
export const stemsOf = (text) => new Set((String(text).match(/[\p{L}'\u2019]+/gu) || []).map(stem));

// The typed word, another form of it, or a related word is among the entry's own words.
export function wordMatches(typed, stems) {
  if (typed.length < 3) return false;
  const t = stem(typed);
  if (stems.has(t)) return true;
  return GROUPS.some((group) => group.has(t) && [...group].some((other) => stems.has(other)));
}
