import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rankCatalogProducts } from "./catalog-search-language.js";
import { buildProductSearchQuery } from "./product-agent-tools.js";

/**
 * Fixture mirrors the local DEMO catalog shape (chair / shoe / pizza / software)
 * plus a couple of retail rows so brand+colloquial behaviour stays covered.
 */
const DEMO_LIKE_CATALOG = [
  {
    name: "LOCAL-E2E Demo Chair",
    sku: "LOCAL-E2E-CHAIR",
    brand: "",
    description: "LOCAL-E2E seeded product for AI sales journey verification",
    categoryName: null,
    tags: [],
    aliases: ["كرسي", "chair", "كراسي"],
  },
  {
    name: "جزمة اختبار محلي",
    sku: "LOCAL-E2E-SHOE",
    brand: "",
    description: "منتج جزمة لاختبار أسئلة المقاس والمخزون في رحلة البيع",
    categoryName: "Footwear",
    tags: [],
    aliases: ["جزه", "جزمة", "shoes", "shoe", "كوتشي", "حذاء"],
  },
  {
    name: "بيتزا اختبار محلي",
    sku: "LOCAL-E2E-PIZZA",
    brand: "",
    description: "منتج بيتزا لاختبار أسئلة الحجم في رحلة البيع",
    categoryName: null,
    tags: [],
    aliases: ["بيتزا", "pizza"],
  },
  {
    name: "ValueOR Sales OS",
    sku: "VOR-SW-001",
    brand: "",
    description: "Software CRM and WhatsApp sales automation platform. Includes mobile notifications.",
    categoryName: "Software",
    tags: ["crm"],
    aliases: ["سيستم", "نظام", "crm", "sales os", "برنامج مبيعات"],
  },
  {
    name: "iPhone 15",
    sku: "IP-15",
    brand: "Apple",
    description: "Apple smartphone",
    categoryName: "Phones",
    tags: [],
    aliases: ["ايفون"],
  },
  {
    name: "Samsung Galaxy A15",
    sku: "SAM-1",
    brand: "Samsung",
    description: "موبايل سامسونج",
    categoryName: "Phones",
    tags: ["موبايل"],
    aliases: [],
  },
] as const;

function search(utterance: string): string[] {
  const q = buildProductSearchQuery(utterance);
  if (q.terms.length === 0) return [];
  return rankCatalogProducts([...DEMO_LIKE_CATALOG], q.terms, {
    requiredGroups: q.requiredGroups,
    baseTerms: q.baseTerms,
  }).map((row) => row.sku);
}

function assertEmptyProductQuery(utterance: string) {
  const q = buildProductSearchQuery(utterance);
  assert.equal(q.terms.length, 0, `expected no product terms for: ${utterance}`);
  assert.deepEqual(search(utterance), []);
}

describe("catalog customer utterance scenarios", () => {
  it("greetings and chit-chat do not invent product searches", () => {
    for (const utterance of [
      "مرحبا",
      "السلام عليكم",
      "ازيك",
      "hello",
      "hi",
      "شكرا",
      "تمام",
      "عندك ايه",
      "وريني المنتجات",
      "كام السعر",
      "buy now",
      "انت ذكي",
      "انت ذكي ؟",
      "ذكي",
    ]) {
      assertEmptyProductQuery(utterance);
    }
  });

  it("colloquial shoe requests hit the shoe SKU", () => {
    for (const utterance of [
      "عايز اشتري جزه",
      "جزمة",
      "عندك جزمة",
      "والجزمة",
      "طيب والجزمة؟",
      "طيب والجزمة؟ أو جزمة اختبار محلي LOCAL-E2E-SHOE",
      "I want shoes",
      "shoes",
      "كوتشي",
      "حذاء",
    ]) {
      assert.deepEqual(search(utterance), ["LOCAL-E2E-SHOE"], utterance);
    }
  });

  it("Arabic clitic + SKU switch keeps the shoe SKU in the base-term budget", () => {
    const q = buildProductSearchQuery("طيب والجزمة؟ أو جزمة اختبار محلي LOCAL-E2E-SHOE");
    assert.ok(q.baseTerms.some((term) => /local-e2e-shoe/i.test(term)), q.baseTerms.join(","));
    assert.equal(q.baseTerms.includes("والجزمه"), false);
    assert.ok(search("طيب والجزمة؟ أو جزمة اختبار محلي LOCAL-E2E-SHOE").includes("LOCAL-E2E-SHOE"));
  });

  it("multi-token Arabic + SKU queries still resolve the shoe SKU locally", () => {
    // Mirrors the live web-chat query that previously failed with PostgREST URI too long.
    const q = buildProductSearchQuery("جزمه جزمه اختبار محلي local-e2e-shoe");
    assert.ok(q.baseTerms.some((term) => /local-e2e-shoe/i.test(term)));
    assert.deepEqual(search("جزمه جزمه اختبار محلي local-e2e-shoe"), ["LOCAL-E2E-SHOE"]);
  });

  it("Gulf / Levantine want verbs still hit the shoe SKU", () => {
    for (const utterance of ["ابي جزمة", "أبغى جزمة", "بدي جزمة", "ودي أحذية", "ابغى كوتشي"]) {
      assert.ok(search(utterance).includes("LOCAL-E2E-SHOE"), utterance);
    }
  });

  it("chair requests hit the chair even when spoken in Arabic", () => {
    for (const utterance of ["كرسي", "عايز كرسي", "chair", "LOCAL-E2E-CHAIR", "كراسي"]) {
      assert.ok(search(utterance).includes("LOCAL-E2E-CHAIR"), utterance);
    }
  });

  it("Gulf chair asks hit the chair SKU", () => {
    for (const utterance of ["ابي كرسي", "عندكم كرسي", "فيكم كرسي"]) {
      assert.ok(search(utterance).includes("LOCAL-E2E-CHAIR"), utterance);
    }
  });

  it("pizza requests hit pizza", () => {
    for (const utterance of ["بيتزا", "عايز بيتزا", "pizza"]) {
      assert.deepEqual(search(utterance), ["LOCAL-E2E-PIZZA"], utterance);
    }
  });

  it("software / CRM colloquial hits Sales OS and not retail", () => {
    for (const utterance of ["سيستم", "نظام", "crm", "برنامج مبيعات", "ValueOR Sales OS"]) {
      const skus = search(utterance);
      assert.ok(skus.includes("VOR-SW-001"), utterance);
      assert.equal(skus.includes("LOCAL-E2E-SHOE"), false, utterance);
      assert.equal(skus.includes("LOCAL-E2E-CHAIR"), false, utterance);
    }
  });

  it("clinic system ask does not falsely return Sales OS via mobile/platform noise", () => {
    assert.deepEqual(search("سيستم عيادات"), []);
    assert.deepEqual(search("نظام العيادات"), []);
  });

  it("iphone brand ask never returns Samsung or software", () => {
    assert.deepEqual(search("عندك موبايل ايفون"), ["IP-15"]);
    assert.deepEqual(search("ايفون"), ["IP-15"]);
    assert.deepEqual(search("do you have iphone"), ["IP-15"]);
    // Tagged Arabic "موبايل" wins; English iPhone is returned for brand asks above.
    assert.ok(search("موبايل").includes("SAM-1"));
  });

  it("missing retail categories stay empty instead of guessing", () => {
    for (const utterance of ["عطر", "شنطة", "لابتوب", "ساعة", "نظارة", "تيشيرت", "هواوي", "شاومي"]) {
      assert.deepEqual(search(utterance), [], utterance);
    }
  });

  it("shoe size/gender modifiers do not block the shoe hit", () => {
    assert.deepEqual(search("جزمة رجالي"), ["LOCAL-E2E-SHOE"]);
    assert.deepEqual(search("جزه حريمي"), ["LOCAL-E2E-SHOE"]);
  });
});
