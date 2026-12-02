import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ARABIC_DIALECT_WANT_TERMS,
  ARABIC_DIALECT_HAVE_TERMS,
  ARABIC_DIALECT_HOW_WHAT_TERMS,
  arabicDialectCatalogStopwords,
  arabicDialectWantAlternation,
  arabicDialectHaveAlternation,
  arabicDialectHowWhatAlternation,
} from "./arabic-dialect-lexicon.js";

describe("arabic dialect lexicon", () => {
  it("covers Egyptian, Gulf, and Levantine want verbs", () => {
    for (const term of ["عايز", "ابي", "أبي", "ابغى", "بدي", "ودي", "بغيت"]) {
      assert.ok(ARABIC_DIALECT_WANT_TERMS.includes(term as (typeof ARABIC_DIALECT_WANT_TERMS)[number]), term);
    }
  });

  it("covers have / availability cues across dialects", () => {
    for (const term of ["عندك", "عندكم", "فيكم", "موجود", "متاح"]) {
      assert.ok(ARABIC_DIALECT_HAVE_TERMS.includes(term as (typeof ARABIC_DIALECT_HAVE_TERMS)[number]), term);
    }
  });

  it("covers how/what meta words (Egyptian + Gulf)", () => {
    for (const term of ["ايه", "ازاي", "ايش", "وش", "شنو", "شو", "شلون", "كيف"]) {
      assert.ok(ARABIC_DIALECT_HOW_WHAT_TERMS.includes(term as (typeof ARABIC_DIALECT_HOW_WHAT_TERMS)[number]), term);
    }
  });

  it("stopword bundle includes want/have/how tokens", () => {
    const stop = new Set(arabicDialectCatalogStopwords());
    assert.ok(stop.has("عايز"));
    assert.ok(stop.has("ابي"));
    assert.ok(stop.has("ابغى"));
    assert.ok(stop.has("بدي"));
    assert.ok(stop.has("فيكم"));
    assert.ok(stop.has("وش"));
  });

  it("alternations are usable in RegExp", () => {
    const want = new RegExp(`(?:${arabicDialectWantAlternation()})\\s+جزمة`, "iu");
    assert.ok(want.test("ابي جزمة"));
    assert.ok(want.test("بدي جزمة"));
    assert.ok(want.test("عايز جزمة"));

    const have = new RegExp(`^(?:${arabicDialectHaveAlternation()})\\s+لبس`, "iu");
    assert.ok(have.test("فيكم لبس"));
    assert.ok(have.test("عندكم لبس"));

    const how = new RegExp(`(?:${arabicDialectHowWhatAlternation()})$`, "iu");
    assert.ok(how.test("تقدر تساعدني شلون".split(/\s+/).pop()!));
    assert.ok(how.test("ازاي"));
  });
});
