/**
 * LORDSGUIDE — Test Suite
 * 37 tests covering the pure helpers the app actually uses.
 *
 * Run: npm test
 *
 * The helpers are imported from src/lib/core.js — the same module the app imports —
 * so these tests cannot drift away from the shipped code.
 */

import {
  MAX_CACHE, INPUT_LIMITS, TIER_LIMITS,
  sanitize, isValidEmail, isValidPassage,
  validateSermon, validateTopical, validateSource, validateIllustrations,
  parseAIJSON, lruEvict,
} from "./lib/core.js";

// ═══ MINI TEST RUNNER ═══
let passed = 0, failed = 0, total = 0;
const results = [];

function test(name, fn) {
  total++;
  try {
    fn();
    passed++;
    results.push({ name, status: "✅" });
  } catch (e) {
    failed++;
    results.push({ name, status: "❌", error: e.message });
  }
}

function expect(actual) {
  return {
    toBe(expected) { if (actual !== expected) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); },
    toEqual(expected) { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); },
    toBeTruthy() { if (!actual) throw new Error(`Expected truthy, got ${JSON.stringify(actual)}`); },
    toBeFalsy() { if (actual) throw new Error(`Expected falsy, got ${JSON.stringify(actual)}`); },
    toContain(sub) { if (!actual.includes(sub)) throw new Error(`Expected "${actual}" to contain "${sub}"`); },
    toBeGreaterThan(n) { if (actual <= n) throw new Error(`Expected ${actual} > ${n}`); },
    toBeLessThanOrEqual(n) { if (actual > n) throw new Error(`Expected ${actual} <= ${n}`); },
  };
}

console.log("═══ LORDSGUIDE TEST SUITE ═══\n");

// ── GROUP 1: Input Sanitization (5 tests) ──
console.log("── Sanitization ──");

test("sanitize: trims and limits length", () => {
  expect(sanitize("Hello World", 5)).toBe("Hello");
  expect(sanitize("  Hello  ", 20)).toBe("Hello");
  expect(sanitize("  Hello World  ", 15)).toBe("Hello World");
});

test("sanitize: strips control characters", () => {
  expect(sanitize("Hello\x00\x07World", 100)).toBe("HelloWorld");
});

test("sanitize: handles null/undefined", () => {
  expect(sanitize(null, 100)).toBe("");
  expect(sanitize(undefined, 100)).toBe("");
  expect(sanitize("", 100)).toBe("");
});

test("sanitize: enforces max length on long strings", () => {
  const long = "A".repeat(50000);
  const result = sanitize(long, INPUT_LIMITS.sermonBody);
  expect(result.length).toBeLessThanOrEqual(INPUT_LIMITS.sermonBody);
});

test("sanitize: preserves valid Unicode (emojis, accents)", () => {
  expect(sanitize("Café ☕ 🙏", 100)).toBe("Café ☕ 🙏");
});

// ── GROUP 2: Email Validation (3 tests) ──
console.log("── Email Validation ──");

test("isValidEmail: accepts valid emails", () => {
  expect(isValidEmail("pastor@church.org")).toBeTruthy();
  expect(isValidEmail("john.doe+tag@gmail.com")).toBeTruthy();
});

test("isValidEmail: rejects invalid emails", () => {
  expect(isValidEmail("notanemail")).toBeFalsy();
  expect(isValidEmail("@missing.com")).toBeFalsy();
  expect(isValidEmail("no spaces@test.com")).toBeFalsy();
  expect(isValidEmail("")).toBeFalsy();
});

test("isValidEmail: rejects null/undefined", () => {
  expect(isValidEmail(null)).toBeFalsy();
  expect(isValidEmail(undefined)).toBeFalsy();
});

// ── GROUP 3: Passage Validation (6 tests) ──
console.log("── Passage Validation ──");

test("isValidPassage: accepts standard references", () => {
  expect(isValidPassage("John 3:16")).toBeTruthy();
  expect(isValidPassage("Genesis 1")).toBeTruthy();
  expect(isValidPassage("1 Corinthians 13")).toBeTruthy();
  expect(isValidPassage("2 Kings 5:1-14")).toBeTruthy();
  expect(isValidPassage("Song of Solomon 2")).toBeTruthy();
  expect(isValidPassage("Psalms")).toBeTruthy();
});

test("isValidPassage: accepts the app's quick-passage chips", () => {
  ["John 3:16", "Romans 8:28", "Psalm 23", "Phil 4:13", "Jer 29:11", "Matt 28:19",
   "Isaiah 40:31", "Prov 3:5-6", "Gen 1:1", "Rev 21:4"].forEach((p) => {
    expect(isValidPassage(p)).toBeTruthy();
  });
});

test("isValidPassage: accepts multiple references", () => {
  expect(isValidPassage("Romans 8:28, Joshua 14:6-15")).toBeTruthy();
  expect(isValidPassage("Romans 8:28; John 3:16")).toBeTruthy();
});

test("isValidPassage: rejects garbage input", () => {
  expect(isValidPassage("asdf")).toBeFalsy();
  expect(isValidPassage("hello world")).toBeFalsy();
  expect(isValidPassage("12345")).toBeFalsy();
});

test("isValidPassage: rejects empty/short input", () => {
  expect(isValidPassage("")).toBeFalsy();
  expect(isValidPassage("ab")).toBeFalsy();
  expect(isValidPassage(null)).toBeFalsy();
});

test("isValidPassage: rejects SQL injection attempts", () => {
  expect(isValidPassage("'; DROP TABLE users; --")).toBeFalsy();
  expect(isValidPassage("<script>alert(1)</script>")).toBeFalsy();
});

// ── GROUP 4: Sermon Schema Validation (5 tests) ──
console.log("── Sermon Validation ──");

test("validateSermon: accepts valid sermon", () => {
  const valid = {
    title: "Test Sermon",
    big_idea: "Testing",
    introduction: { hook: "Hook", context: "Ctx", thesis: "Thesis" },
    points: [
      { heading: "Point 1", verses: "John 1:1", explanation: "Expl", illustration: "Ill", application: "App" },
      { heading: "Point 2", verses: "John 1:2", explanation: "Expl2", illustration: "Ill2", application: "App2" },
    ],
    conclusion: { summary: "Sum", call: "Call", closing: "Close" },
    cross_refs: ["Rom 8:28"],
    questions: ["Q1"],
  };
  expect(validateSermon(valid).valid).toBeTruthy();
});

test("validateSermon: rejects null/undefined", () => {
  expect(validateSermon(null).valid).toBeFalsy();
  expect(validateSermon(undefined).valid).toBeFalsy();
  expect(validateSermon("string").valid).toBeFalsy();
});

test("validateSermon: rejects missing title", () => {
  const r = validateSermon({ introduction: { hook: "h" }, points: [{ heading: "h", explanation: "e" }], conclusion: {} });
  expect(r.valid).toBeFalsy();
  expect(r.msg).toContain("title");
});

test("validateSermon: rejects empty points array", () => {
  const r = validateSermon({ title: "T", introduction: { hook: "h" }, points: [], conclusion: {} });
  expect(r.valid).toBeFalsy();
  expect(r.msg).toContain("points");
});

test("validateSermon: rejects incomplete point", () => {
  const r = validateSermon({
    title: "T", introduction: { hook: "h" },
    points: [{ heading: "P1", explanation: "E1" }, { heading: "P2" }],
    conclusion: { summary: "S" },
  });
  expect(r.valid).toBeFalsy();
  expect(r.msg).toContain("Point 2");
});

// ── GROUP 5: Topical Schema Validation (2 tests) ──
console.log("── Topical Validation ──");

test("validateTopical: accepts valid study", () => {
  expect(validateTopical({ title: "Faith", definition: "Def", passages: [{ ref: "Heb 11:1" }] }).valid).toBeTruthy();
});

test("validateTopical: rejects empty passages", () => {
  expect(validateTopical({ title: "Faith", passages: [] }).valid).toBeFalsy();
});

// ── GROUP 6: Source Schema Validation (3 tests) ──
console.log("── Source Validation ──");

test("validateSource: accepts valid commentary", () => {
  expect(validateSource("commentary", { entries: [{ verse: "v1", text: "t" }] }).valid).toBeTruthy();
});

test("validateSource: rejects empty lexicon", () => {
  expect(validateSource("lexicon", { words: [] }).valid).toBeFalsy();
});

test("validateSource: accepts valid devotional", () => {
  expect(validateSource("devotional", { theme: "Grace", reflection: "Text" }).valid).toBeTruthy();
  expect(validateSource("devotional", { theme: "Grace" }).valid).toBeFalsy();
});

// ── GROUP 7: AI JSON Parsing (5 tests) ──
console.log("── JSON Parsing ──");

test("parseAIJSON: parses clean JSON", () => {
  const r = parseAIJSON('{"title":"Test","value":42}');
  expect(r.title).toBe("Test");
  expect(r.value).toBe(42);
});

test("parseAIJSON: strips markdown fencing", () => {
  const fence = String.fromCharCode(96, 96, 96);
  const r = parseAIJSON(fence + 'json\n{"title":"Fenced"}\n' + fence);
  expect(r.title).toBe("Fenced");
});

test("parseAIJSON: extracts JSON from surrounding text", () => {
  const r = parseAIJSON('Here is the result: {"title":"Embedded"} Hope that helps!');
  expect(r.title).toBe("Embedded");
});

test("parseAIJSON: fixes trailing commas", () => {
  const r = parseAIJSON('{"title":"Comma","items":["a","b",]}');
  expect(r.title).toBe("Comma");
});

test("parseAIJSON: throws on total garbage", () => {
  let threw = false;
  try { parseAIJSON("This is not JSON at all"); } catch (e) {
    threw = true;
    expect(e.message).toContain("malformed");
  }
  expect(threw).toBeTruthy();
});

// ── GROUP 8: LRU Cache (3 tests) ──
console.log("── LRU Cache ──");

test("lruEvict: keeps cache under MAX_CACHE", () => {
  const cache = {};
  for (let i = 0; i < 60; i++) cache["key_" + i] = { data: i, lastAccessed: i * 1000 };
  expect(Object.keys(lruEvict(cache)).length).toBeLessThanOrEqual(MAX_CACHE);
});

test("lruEvict: evicts least recently accessed", () => {
  const cache = {};
  for (let i = 0; i < 52; i++) cache["key_" + i] = { data: i, lastAccessed: i === 0 ? 999999999 : i * 1000 };
  expect("key_0" in lruEvict(cache)).toBeTruthy();
});

test("lruEvict: no-op when under limit", () => {
  const cache = { a: { data: 1, lastAccessed: 1 }, b: { data: 2, lastAccessed: 2 } };
  expect(Object.keys(lruEvict(cache)).length).toBe(2);
});

// ── GROUP 9: Tier Limits (3 tests) ──
console.log("── Tier Limits ──");

test("TIER_LIMITS: miracle has strict limits", () => {
  expect(TIER_LIMITS.miracle.aiCallsPerDay).toBe(10);
  expect(TIER_LIMITS.miracle.sourcesPerDay).toBe(10);
  expect(TIER_LIMITS.miracle.podium).toBeFalsy();
  expect(TIER_LIMITS.miracle.illustrations).toBeFalsy();
});

test("TIER_LIMITS: shepherd has generous limits", () => {
  expect(TIER_LIMITS.shepherd.aiCallsPerDay).toBe(50);
  expect(TIER_LIMITS.shepherd.podium).toBeTruthy();
  expect(TIER_LIMITS.shepherd.illustrations).toBeTruthy();
});

test("TIER_LIMITS: commission has highest limits", () => {
  expect(TIER_LIMITS.commission.aiCallsPerDay).toBeGreaterThan(TIER_LIMITS.shepherd.aiCallsPerDay);
});

// ── GROUP 10: Illustration Validation (2 tests) ──
console.log("── Illustration Validation ──");

test("validateIllustrations: accepts valid data", () => {
  expect(validateIllustrations({ illustrations: [{ title: "T", content: "C" }] }).valid).toBeTruthy();
});

test("validateIllustrations: rejects empty array", () => {
  expect(validateIllustrations({ illustrations: [] }).valid).toBeFalsy();
  expect(validateIllustrations(null).valid).toBeFalsy();
});

// ═══ RESULTS ═══
console.log("\n═══════════════════════════════════════");
console.log("RESULTS: " + passed + "/" + total + " passed, " + failed + " failed");
console.log("═══════════════════════════════════════\n");

results.forEach((r) => {
  console.log("  " + r.status + " " + r.name + (r.error ? " — " + r.error : ""));
});

console.log("\n" + (failed === 0 ? "✅ ALL TESTS PASSED" : "❌ " + failed + " TESTS FAILED"));
process.exit(failed > 0 ? 1 : 0);
