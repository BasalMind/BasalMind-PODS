// Own-AI chat: the last good rule file kept in the pod.
import { describe, it, expect } from "vitest";
import { freshPod, runInDurableObject } from "./helpers.js";
import { acceptRules, ensureRules, loadRules } from "../src/chat_rules.js";
import core from "./vectors/pod_chat_rules_vectors.json";

const doc = (name) => core.file_cases.find((c) => c.name === name).doc;
const NOW = core.file_cases[0].now;
const accept = (sql, name, now = NOW) => acceptRules(sql, JSON.stringify(doc(name)), now, core.test_keys);

const withSql = async (fn) => {
  const stub = await freshPod();
  return runInDurableObject(stub, async (i) => {
    const sql = (q, ...b) => i.ctx.storage.sql.exec(q, ...b);
    sql(`DROP TABLE IF EXISTS chat_rules;`);      // the pod storage is shared by the tests in this file
    ensureRules(sql);
    return fn(sql);
  });
};

describe("rule file store", () => {
  it("keeps a good file, once, and starts with nothing", () => withSql(async (sql) => {
    expect(loadRules(sql, NOW)).toEqual({ patterns: null, wording: null });
    expect(await accept(sql, "good")).toEqual(["patterns", "wording"]);
    expect(await accept(sql, "good")).toEqual([]);
    expect(loadRules(sql, NOW).patterns.crisis).toEqual(["made up phrase"]);
    expect(loadRules(sql, NOW).wording.lines.blocked).toBe("New blocked words.");
  }));
  it("a bad, huge or unreadable file changes nothing", () => withSql(async (sql) => {
    await accept(sql, "good");
    const before = loadRules(sql, NOW);
    for (const text of ["", "{", "null", "[]", null, "x".repeat(300 * 1024), JSON.stringify(doc("another format"))]) expect(await acceptRules(sql, text, NOW, core.test_keys)).toEqual([]);
    expect(loadRules(sql, NOW)).toEqual(before);
  }));
  it("an older file never replaces a newer one, even after the newer one expired", () => withSql(async (sql) => {
    sql(`INSERT INTO chat_rules (kind, version, body) VALUES ('patterns', 9, '{}');`);
    expect(await accept(sql, "good")).toEqual(["wording"]);
    expect([...sql(`SELECT version FROM chat_rules WHERE kind = 'patterns';`)][0].version).toBe(9);
  }));
  it("expired phrases stop, the wording stays, and unreadable rows are not used", () => withSql(async (sql) => {
    await accept(sql, "good");
    const later = loadRules(sql, NOW + 86400);
    expect(later.patterns).toBeNull();
    expect(later.wording).not.toBeNull();
    sql(`UPDATE chat_rules SET body = '{"lines":';`);
    expect(loadRules(sql, NOW)).toEqual({ patterns: null, wording: null });
  }));
});
