// cutback-journal-1: what the journal screen does with entries, and that it tells BasalMind's page nothing.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { searchEntries, exportText, exportJson, both, preview, ALWAYS, VOICE_WHO, PRIVATE_INPUT } from "../../panel/journal.js";
import { PROMPTS, promptText } from "../../panel/journal_prompts.js";
import { stem } from "../../panel/journal_words.js";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const items = [
  { thing: "alcohol", day: "2026-12-01", updated_at: "a", text: "Skipped the bar, walked home" },
  { thing: "doomscrolling", day: "2026-12-03", updated_at: "b", text: "Phone ruined my SLEEP again" },
  { thing: "something_else", day: "2026-12-02", updated_at: "c", text: "Sugar at work" },
];

describe("journal screen", () => {
  it("word search: every word, any case, newest day first", () => {
    expect(searchEntries(items, "").map((i) => i.day)).toEqual(["2026-12-03", "2026-12-02", "2026-12-01"]);
    expect(searchEntries(items, "sleep phone")).toHaveLength(1);
    expect(searchEntries(items, "something else")[0].thing).toBe("something_else");
    expect(searchEntries(items, "sleep bar")).toEqual([]);
  });
  it("the download holds every entry", () => {
    for (const it of items) expect(exportText(items)).toContain(it.text);
  });
  it("no network call, storage, log or message of its own; saves and undos are never announced", () => {
    for (const p of ["panel/journal.js", "panel/journal_safety.js", "panel/journal_rules.js", "panel/journal_prompts.js", "panel/journal_words.js"]) {
      const s = read(p);
      for (const bad of ["fetch(", "XMLHttpRequest", "sendBeacon", "postMessage", "localStorage", "sessionStorage", "indexedDB", "console.", "WebSocket", "innerHTML"]) {
        expect(s.includes(bad), `${p}: ${bad}`).toBe(false);
      }
    }
    const panel = read("panel/panel.js");
    expect(panel).toContain('const QUIET_FACETS = ["journal", "plans"];');
    expect(panel).toContain('if ((msg.type === "saved" || msg.type === "undone") && QUIET_FACETS.includes(msg.facet)) return;');
    expect(panel.match(/postMessage\(/g)).toHaveLength(1);
  });
});

describe("guided journaling", () => {
  it("every thing has 3 to 5 questions, ids are unique and fit the schema, no advice or why-did-you wording", () => {
    const all = Object.values(PROMPTS).flat();
    expect(Object.keys(PROMPTS).sort()).toEqual(["alcohol", "doomscrolling", "something_else", "tobacco", "vaping"]);
    for (const list of Object.values(PROMPTS)) expect(list.length >= 3 && list.length <= 5).toBe(true);
    expect(new Set(all.map(([id]) => id)).size).toBe(all.length);
    for (const [id, text] of all) {
      expect(id.length).toBeLessThanOrEqual(8);
      expect(text).not.toMatch(/\bwhy\b|\bshould\b|\bfail|\btry to\b/i);
    }
  });
  it("search and download cover the question, the thing and the answer together", () => {
    const e = [{ thing: "tobacco", day: "2026-12-04", updated_at: "d", prompt: "to1", text: "on the porch" }];
    expect(searchEntries(e, "urge porch tobacco")).toHaveLength(1);
    expect(exportText(e)).toContain(promptText("to1"));
    expect(promptText("nope")).toBe("");
  });
});

describe("after the independent review", () => {
  it("the full download keeps id, time, question id and words as stored", () => {
    const e = [{ id: "x1", thing: "tobacco", day: "2026-12-04", updated_at: "2026-12-04T10:00:00.000Z", prompt: "to1", text: "on the porch" }];
    expect(JSON.parse(exportJson(e))).toEqual({ entries: e });
  });
  it("a save's lines and a search's lines never hide each other", () => {
    expect(both("self_harm", "emergency")).toBe("self_harm_emergency");
    expect(both("emergency", null)).toBe("emergency");
    expect(both(null, "self_harm")).toBe("self_harm");
    expect(both(null, null)).toBeNull();
  });
  it("no spelling service is offered the words, on any journal field", () => {
    expect(PRIVATE_INPUT).toMatchObject({ spellcheck: "false", autocorrect: "off", autocapitalize: "off", "data-gramm": "false" });
    expect(read("panel/panel.js")).toContain('const quiet = S.facet === "journal" ? PRIVATE_INPUT : { autocomplete: "off" };');
    expect(read("panel/journal.js")).toContain("maxlength: SEARCH_MAX, ...PRIVATE_INPUT");
  });
  it("the save is read before it is sent, and an unsaved entry survives a lost session", () => {
    const p = read("panel/panel.js");
    expect(p.indexOf("journal.submitted(")).toBeLessThan(p.indexOf('"/panel/api/facet/" + S.facet + "/ops"'));
    expect(p).toContain("if (!QUIET_FACETS.includes(S.facet)) S.form = null;");
    expect(p).toContain('setView(S.form ? "form" : "list");');
  });
});

describe("older browsers", () => {
  // Safari before 16.4 cannot parse a lookbehind written in the source: the whole panel would fail to load. The exported rules are compiled at run time instead.
  it("no panel script writes a lookbehind, outside the exported rule strings", () => {
    for (const p of readdirSync(new URL("../../panel/", import.meta.url))) {
      if (p.endsWith(".js") && p !== "journal_rules.js") expect(read("panel/" + p).includes("(?<"), p).toBe(false);
    }
  });
});

describe("0.1.4 screen", () => {
  it("a card previews the first line only", () => {
    expect(preview("one line")).toBe("one line");
    expect(preview("\n first \nsecond")).toBe("first ...");
    expect(preview("")).toBe("");
  });
  it("the 911 / 988 line is never released from the bottom", () => {
    const css = read("panel/panel.css");
    expect(css).toContain('.panel.journal > [data-role="journal-helpline"], .panel.journal-form > [data-role="journal-helpline"] { position: sticky;');
    expect(css).not.toMatch(/journal-help[^{]*journal-helpline[^{]*\{[^}]*position:\s*static/);
  });
  it("the words Jonah asked for, and no inline style in the panel scripts", () => {
    expect(ALWAYS).toBe("If you are having an emergency, call 911.");
    expect(VOICE_WHO).toBe("Voice typing is done by your phone's maker (Apple or Google).");
    for (const p of ["panel/journal.js", "panel/panel.js"]) expect(read(p)).not.toMatch(/setAttribute\("style"|innerHTML/);
  });
});

describe("search finds word forms and related words (Jonah 2026-12-20)", () => {
  const e = (day, text, thing = "alcohol") => ({ id: day, thing, day, text, updated_at: day });
  const items = [e("2026-12-01", "I slept badly"), e("2026-12-02", "Rest day"), e("2026-12-03", "Had two beers at Sam's"), e("2026-12-04", "I was napping", "vaping")];
  const days = (q) => searchEntries(items, q).map((i) => i.day.slice(-2));
  it("the typed word first, then other forms and related words", () => {
    expect(days("rest")).toEqual(["02", "04", "01"]);
    expect(days("sleeping")).toEqual(["04", "02", "01"]);
    expect(days("drinking beer")).toEqual(["03"]);
  });
  it("related words are matched in the person's text only, never through the topic name", () => {
    expect(days("drink")).toEqual(["03"]);
  });
  it("an unrelated or very short word still finds nothing", () => {
    expect(days("porch")).toEqual([]);
    expect(days("sl zz")).toEqual([]);
  });
  it("a drink word never finds a small win", () => {
    const won = [e("2026-12-05", "Small win today, I keep winning", "tobacco")];
    for (const q of ["drink", "beer", "alcohol", "wine"]) expect(searchEntries(won, q)).toEqual([]);
  });
  it("pairs stem alike", () => {
    for (const [a, b] of [["sleepy", "slept"], ["smoking", "smoke"], ["vaping", "vape"], ["cravings", "craving"], ["urges", "urge"], ["worried", "worry"], ["napped", "nap"], ["drank", "drinks"]]) expect([a, stem(a)]).toEqual([a, stem(b)]);
  });
});
