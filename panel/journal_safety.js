// The self-harm floor and the 911 rule, the same as BasalMind's (say_safety.check). The patterns and the fixed words come from journal_rules.js
// (exported by BasalMind core); only the matching steps are written here, and test/panel/journal_safety.test.js replays core's own answers.
// Runs in this page only: a hit is shown to the person and is never stored, counted or sent.
export function makeSafety(data) {
  const R = data.rules;
  const rx = (src, flags) => new RegExp(src, flags);
  const zeroWidth = rx(R.zeroWidth, "g"), leetSymbol = rx(R.leetSymbol, "g"), spaced = rx(R.spacedLetters, "g"), wordSplit = rx(R.wordSplit, "g");
  const keywords = rx(R.keywords, "i"), euphemism = rx(R.euphemism, "i");
  const emergencyAll = rx(R.emergency, "gi"), allergyOnly = rx("^(?:" + R.allergyOnly + ")$", "i"), past = rx(R.past, "i");
  const family = rx("^(?:" + R.allergyFamily + ")$", "i"), bound = rx(R.bound, "gi"), acute = rx(R.acute, "i");
  const shape = rx("^(?:" + R.shape + ")$", "i"), bare = rx("^(?:" + R.bare + ")$", "i");
  const quotes = (s) => String(s || "").replace(/[\u2018\u2019]/g, "'");

  // The same copies core reads (crisis_response_policy.match_copies, BL#22491). JavaScript counts U+FEFF as white space and core does not, hence the class.
  const collapse = (s) => String(s).replace(/[^\S\ufeff]+/g, " ").trim();
  function fold(message) {
    let m = String(message || "").normalize("NFKC");
    m = quotes(m.replace(zeroWidth, "")).toLowerCase();
    m = m.replace(/[013457]/g, (c) => R.leet[c] || c).replace(leetSymbol, (c) => R.leetSymbolMap[c]);
    return m.replace(spaced, (run) => run.replace(/[ .\-_*]/g, ""));
  }
  const normalize = (message) => collapse(fold(message));
  const split = (s) => collapse(s.replace(wordSplit, " "));      // punctuation between words read as a space
  function copies(message) {
    const extra = [normalize(message), normalize(collapse(message)), normalize(String(message).replace(zeroWidth, " "))];
    return [String(message), normalize(message), ...extra.map(split)];
  }
  const either = (pattern, m) => [...new Set([...copies(m), ...copies(m.replace(/1/g, "l"))])].some((c) => pattern.test(c));

  function selfHarm(text) {
    try {
      if (either(keywords, text)) return true;
      // core excepts its idiom-prone euphemisms here; the pod counts every one: stricter, never weaker
      return either(euphemism, quotes(text));
    } catch (e) {
      return true; // fail closed: the crisis line is never the wrong answer here
    }
  }

  function allergyStatement(t, found) {
    if (!found.every((h) => family.test(h[0]))) return false;
    const spans = [...t.matchAll(bound)].map((m) => [m.index, m.index + m[0].length]);
    if (!found.every((h) => spans.some(([a, b]) => a <= h.index && h.index + h[0].length <= b))) return false;
    if (acute.test(t) || bare.test(t.trim())) return false;
    return shape.test(t.trim());
  }

  function emergency(text) {
    const t = collapse(quotes(text).toLowerCase());
    // a phrase found only once punctuation or an invisible character is read as a space ("can't, breathe") counts at once; anything already in the
    // text as typed goes to the exemptions below, which need the punctuation
    const known = new Set([...t.matchAll(emergencyAll)].map((m) => split(m[0])));
    for (const c of [split(t.replace(zeroWidth, "")), split(t.replace(zeroWidth, " "))]) {
      if ([...c.matchAll(emergencyAll)].some((m) => !known.has(split(m[0])))) return true;
    }
    const found = t ? [...t.matchAll(emergencyAll)] : [];
    if (!found.length) return false;
    if (past.test(t) && found.every((h) => allergyOnly.test(h[0]))) return false;
    return !allergyStatement(t, found);
  }

  // Where JavaScript reads differently from core: Python's case-blind match takes the Turkish dotted and dotless i for "i", and Python counts
  // U+001C-001F and U+0085 as white space.
  const asCore = (s) => s.replace(/[\u0130\u0131]/g, "i").replace(/([iI])\u0307/g, "$1").replace(/[\u001c-\u001f\u0085]/g, " ");

  function check(input) {
    if (typeof input !== "string" || !input.trim()) return null;
    const text = asCore(input);
    if (!text.trim()) return null;
    const harm = selfHarm(text);
    let urgent = false;
    try {
      urgent = emergency(text);
    } catch (e) {
      urgent = true;
    }
    if (harm && urgent) return "self_harm_emergency";
    if (urgent) return "emergency";
    return harm ? "self_harm" : null;
  }

  // The fixed lines for a result: 911 first, then the crisis words. Plain journal wording; only the detection is chat's.
  function lines(kind) {
    const out = [];
    if (kind === "emergency" || kind === "self_harm_emergency") out.push(data.emergencyLine);
    if (kind === "self_harm" || kind === "self_harm_emergency") out.push(data.crisisText);
    return out;
  }
  // Every way core reads a text (line breaks, spaced letters, look-alike characters), for phrases added later by the signed rule file (src/chat_floor.js).
  const readings = (input) => [...new Set([...copies(asCore(input)), ...copies(asCore(input).replace(/1/g, "l"))])];
  return { check, lines, readings, helplines: data.helplines, crisisLine: data.crisisLine };
}
