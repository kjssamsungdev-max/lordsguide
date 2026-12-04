// LordsGuide — shared pure helpers.
// Imported by BOTH the app (src/scripture-forge.jsx) and the test suite
// (src/scripture-forge.test.js), so the tests exercise the real code instead of a copy.

export const MAX_CACHE = 50;
export const INPUT_LIMITS = { passage: 100, topic: 200, sermonBody: 10000, comment: 2000, songReq: 300 };

export const TIER_LIMITS = {
  miracle: { aiCallsPerDay: 10, sourcesPerDay: 10, podium: false, illustrations: false, songsPerDay: 1 },
  shepherd: { aiCallsPerDay: 50, sourcesPerDay: 50, podium: true, illustrations: true, songsPerDay: 20 },
  commission: { aiCallsPerDay: 200, sourcesPerDay: 200, podium: true, illustrations: true, songsPerDay: 100 },
};

// ── Input sanitization ──
export function sanitize(str, maxLen) {
  if (!str) return "";
  return str.slice(0, maxLen).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").trim();
}

export function isValidEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

// ── Passage validation ──
// Book names plus the abbreviations the app's own quick-passage chips use.
// A reference must start with a known book; a bare book name ("Psalms") is allowed,
// otherwise a chapter and optional verse range must follow ("John 3:16", "2 Kings 5:1-14").
// Multiple references may be separated by commas or semicolons.
const BOOKS = [
  "genesis", "gen", "exodus", "exo", "ex", "leviticus", "lev", "numbers", "num",
  "deuteronomy", "deut", "joshua", "josh", "judges", "judg", "ruth",
  "1 samuel", "1sam", "2 samuel", "2sam", "1 kings", "1kgs", "2 kings", "2kgs",
  "1 chronicles", "1chr", "2 chronicles", "2chr", "ezra", "nehemiah", "neh",
  "esther", "esth", "job", "psalm", "psalms", "ps", "proverbs", "prov",
  "ecclesiastes", "eccl", "song of solomon", "song of songs", "song",
  "isaiah", "isa", "jeremiah", "jer", "lamentations", "lam", "ezekiel", "ezek",
  "daniel", "dan", "hosea", "hos", "joel", "amos", "obadiah", "obad", "jonah",
  "micah", "mic", "nahum", "nah", "habakkuk", "hab", "zephaniah", "zeph",
  "haggai", "hag", "zechariah", "zech", "malachi", "mal",
  "matthew", "matt", "mt", "mark", "mk", "luke", "lk", "john", "jn", "acts",
  "romans", "rom", "1 corinthians", "1cor", "2 corinthians", "2cor",
  "galatians", "gal", "ephesians", "eph", "philippians", "phil", "colossians", "col",
  "1 thessalonians", "1thess", "2 thessalonians", "2thess",
  "1 timothy", "1tim", "2 timothy", "2tim", "titus", "philemon", "phlm",
  "hebrews", "heb", "james", "jas", "1 peter", "1pet", "2 peter", "2pet",
  "1 john", "1jn", "2 john", "2jn", "3 john", "3jn", "jude", "revelation", "rev",
];

const BOOK_RE = new RegExp(
  "^(" + BOOKS.slice().sort((a, b) => b.length - a.length).join("|") + ")\\b",
  "i"
);
const CHAPTER_RE = /^\d+(:\d+([-\u2013]\d+)?)?$/;

export function isValidPassage(p) {
  if (!p || typeof p !== "string" || p.length < 3) return false;
  const parts = p.split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const m = part.match(BOOK_RE);
    if (!m) return false;
    const rest = part.slice(m[0].length).trim();
    return rest === "" || CHAPTER_RE.test(rest);
  });
}

// ── AI response schema validators ──
export function validateSermon(d) {
  if (!d || typeof d !== "object") return { valid: false, msg: "Empty response" };
  if (!d.title) return { valid: false, msg: "Missing sermon title" };
  if (!d.introduction || !d.introduction.hook) return { valid: false, msg: "Missing introduction" };
  if (!Array.isArray(d.points) || d.points.length === 0) return { valid: false, msg: "No sermon points generated" };
  for (let i = 0; i < d.points.length; i++) {
    if (!d.points[i].heading || !d.points[i].explanation) return { valid: false, msg: `Point ${i + 1} is incomplete` };
  }
  if (!d.conclusion) return { valid: false, msg: "Missing conclusion" };
  return { valid: true };
}

export function validateTopical(d) {
  if (!d || typeof d !== "object") return { valid: false, msg: "Empty response" };
  if (!d.title) return { valid: false, msg: "Missing study title" };
  if (!Array.isArray(d.passages) || d.passages.length === 0) return { valid: false, msg: "No passages found" };
  return { valid: true };
}

export function validateSource(type, d) {
  if (!d || typeof d !== "object") return { valid: false, msg: "Empty response" };
  const checks = {
    commentary: () => Array.isArray(d.entries) && d.entries.length > 0,
    lexicon: () => Array.isArray(d.words) && d.words.length > 0,
    compare: () => Array.isArray(d.translations) && d.translations.length > 0,
    dictionary: () => Array.isArray(d.entries) && d.entries.length > 0,
    references: () => Array.isArray(d.groups) && d.groups.length > 0,
    devotional: () => d.theme && d.reflection,
  };
  if (checks[type] && !checks[type]()) return { valid: false, msg: `Incomplete ${type} data` };
  return { valid: true };
}

export function validateIllustrations(d) {
  if (!d || typeof d !== "object" || !Array.isArray(d.illustrations) || d.illustrations.length === 0) {
    return { valid: false, msg: "No illustrations generated" };
  }
  return { valid: true };
}

// ── AI JSON parsing ──
export function parseAIJSON(raw) {
  let cleaned = String(raw).replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();
  try { return JSON.parse(cleaned); } catch (e1) {
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try { return JSON.parse(jsonMatch[0]); } catch (e2) { /* fall through */ }
    }
    try {
      const fixed = cleaned.replace(/,\s*}/g, "}").replace(/,\s*]/g, "]").replace(/'/g, '"');
      const m2 = fixed.match(/\{[\s\S]*\}/);
      if (m2) return JSON.parse(m2[0]);
    } catch { /* fall through */ }
    throw new Error("AI returned malformed data. Please try again — responses vary each time.");
  }
}

// ── LRU cache eviction ──
export function lruEvict(cache) {
  const entries = Object.entries(cache);
  if (entries.length <= MAX_CACHE) return cache;
  entries.sort((a, b) => (a[1].lastAccessed || 0) - (b[1].lastAccessed || 0));
  const evictCount = entries.length - MAX_CACHE;
  return Object.fromEntries(entries.slice(evictCount));
}
