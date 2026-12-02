import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  catalogSearchVariants,
  catalogSynonymsForTerm,
  catalogTokenSimilarity,
  catalogTypoProbes,
  expandCatalogQueryTerms,
  foldCatalogToken,
  rankCatalogProducts,
  stripArabicDefiniteArticle,
} from "./catalog-search-language.js";

describe("catalog search language", () => {
  it("folds Arabic letter classes and stuttered repeats without touching Latin doubles", () => {
    assert.equal(foldCatalogToken("سماعة"), "سماعه");
    assert.equal(foldCatalogToken("سممااعة"), "سممااعه");
    assert.equal(foldCatalogToken("Headphones"), "headphones");
    assert.equal(foldCatalogToken("coffee"), "coffee");
    assert.equal(foldCatalogToken("Kopfhörer"), "kopfhörer");
    assert.equal(foldCatalogToken("Kopfhörer"), "kopfhörer");
  });

  it("strips Arabic و/ال clitics so والجزمة matches جزمة", () => {
    assert.equal(stripArabicDefiniteArticle("والجزمة"), "جزمه");
    assert.equal(stripArabicDefiniteArticle("الجزمة"), "جزمه");
    assert.equal(stripArabicDefiniteArticle("جزمة"), "جزمه");
    assert.equal(stripArabicDefiniteArticle("العيادات"), "عيادات");
  });

  it("keeps a short reversible spelling set", () => {
    const variants = catalogSearchVariants("سممااعه");
    assert.ok(variants.includes("سماعه"));
    assert.ok(variants.includes("سماعة"));
    assert.ok(variants.length <= 8);
    assert.ok(variants.every((variant) => /^[\p{L}\p{N}-]+$/u.test(variant)));
  });

  it("probes a missing vowel without opening full edit distance", () => {
    const probes = catalogTypoProbes("hedphones");
    assert.ok(probes.includes("headphones"));
    assert.ok(probes.length <= 10);
  });

  it("ranks an exact SKU above a similar name", () => {
    const ranked = rankCatalogProducts(
      [
        { name: "WH-100 Case", sku: "CASE-1", brand: "", description: "", categoryName: null, tags: [] },
        { name: "Wireless Headphones", sku: "WH-100", brand: "Sonic", description: "", categoryName: "Audio", tags: [] },
      ],
      ["WH-100"],
    );
    assert.deepEqual(ranked.map((row) => row.sku), ["WH-100"]);
  });

  it("expands clinic-system colloquial terms for ranking/search", () => {
    const expanded = expandCatalogQueryTerms(["سيستم", "عيادات"]);
    assert.ok(expanded.includes("سيستم"));
    assert.ok(expanded.includes("عيادات"));
    assert.ok(expanded.includes("عياده") || expanded.includes("عيادة"));
    assert.ok(expanded.includes("نظام"));
    const ranked = rankCatalogProducts(
      [
        {
          name: "ValueOR Clinic OS",
          sku: "CLN-OS",
          brand: "",
          description: "نظام إدارة العيادات والمستشفيات",
          categoryName: "Software",
          tags: [],
          aliases: ["سيستم عيادات"],
        },
        {
          name: "Office Chair",
          sku: "CH-200",
          brand: "",
          description: "كرسي مكتب",
          categoryName: null,
          tags: [],
        },
      ],
      expanded,
    );
    assert.equal(ranked[0]?.sku, "CLN-OS");
  });

  it("drops Gulf / Levantine want verbs from catalog query terms", () => {
    for (const want of ["ابي", "أبي", "ابغى", "بدي", "ودي", "بغيت"]) {
      const expanded = expandCatalogQueryTerms([want, "جزمة"]);
      assert.equal(expanded.includes(want), false, want);
      assert.ok(expanded.some((term) => /جزم|حذاء|shoe/i.test(term)), want);
    }
  });

  it("expands Egyptian جزه to جزمة/حذاء/shoes and ranks footwear first", () => {
    const expanded = expandCatalogQueryTerms(["عايز", "اشتري", "جزه"]);
    assert.ok(expanded.includes("جزه"));
    assert.ok(expanded.includes("جزمه") || expanded.includes("جزمة"));
    assert.ok(expanded.includes("حذاء") || expanded.includes("shoes"));
    assert.equal(expanded.includes("عايز"), false);
    assert.equal(expanded.includes("اشتري"), false);
    const ranked = rankCatalogProducts(
      [
        {
          name: "Office Chair",
          sku: "CH-200",
          brand: "",
          description: "كرسي مكتب",
          categoryName: null,
          tags: [],
        },
        {
          name: "Running Shoes",
          sku: "SH-100",
          brand: "",
          description: "حذاء رياضي",
          categoryName: "Footwear",
          tags: ["shoes"],
          aliases: ["جزمة", "كوتشي"],
        },
      ],
      expanded,
    );
    assert.equal(ranked[0]?.sku, "SH-100");
  });

  it("requires brand tokens so موبايل ايفون does not return a random phone or software", () => {
    const iphoneGroup = catalogSynonymsForTerm("ايفون");
    assert.ok(iphoneGroup.includes("ايفون"));
    assert.ok(iphoneGroup.includes("iphone"));
    const requiredGroups = [iphoneGroup];
    const catalog = [
      {
        name: "Samsung Galaxy A15",
        sku: "SAM-1",
        brand: "Samsung",
        description: "موبايل سامسونج",
        categoryName: "Phones",
        tags: ["موبايل", "phone"],
      },
      {
        name: "iPhone 15",
        sku: "IP-15",
        brand: "Apple",
        description: "Apple smartphone",
        categoryName: "Phones",
        tags: [],
        aliases: [],
      },
      {
        name: "Billing Module",
        sku: "BILL",
        brand: "ValueOR",
        description: "mobile billing platform with phone notifications",
        categoryName: "Software",
        tags: ["billing"],
      },
    ];
    const terms = expandCatalogQueryTerms(["موبايل", "ايفون"]);
    assert.ok(terms.includes("iphone"));
    assert.deepEqual(
      rankCatalogProducts(catalog, terms, { requiredGroups }).map((row) => row.sku),
      ["IP-15"],
    );
    assert.deepEqual(
      rankCatalogProducts(
        catalog.filter((row) => row.sku !== "IP-15"),
        terms,
        { requiredGroups },
      ).map((row) => row.sku),
      [],
    );
    // Category "موبايل" alone must not rank software that only mentions mobile in the description.
    assert.deepEqual(
      rankCatalogProducts(catalog, expandCatalogQueryTerms(["موبايل"])).map((row) => row.sku),
      ["SAM-1"],
    );
  });

  it("expands multi-category colloquial terms without cross-contaminating clusters", () => {
    const phone = expandCatalogQueryTerms(["عاوز", "موبايل"]);
    assert.ok(phone.includes("موبايل"));
    assert.ok(phone.includes("phone") || phone.includes("جوال") || phone.includes("هاتف"));
    assert.equal(phone.includes("عاوز"), false);
    assert.equal(phone.includes("جزه"), false);

    const headphones = expandCatalogQueryTerms(["وريني", "سماعه"]);
    assert.ok(headphones.includes("سماعه"));
    assert.ok(headphones.includes("headphones") || headphones.includes("سماعات"));
    assert.equal(headphones.includes("وريني"), false);
    assert.equal(headphones.includes("موبايل"), false);

    // جزء must not trigger footwear (جزم*/جزه* stems only)
    const part = expandCatalogQueryTerms(["جزء"]);
    assert.equal(part.includes("shoes"), false);
    assert.equal(part.includes("جزمه"), false);

    const rankedPhone = rankCatalogProducts(
      [
        {
          name: "Wireless Headphones",
          sku: "WH-100",
          brand: "",
          description: "سماعة لاسلكية",
          categoryName: "Audio",
          tags: [],
        },
        {
          name: "Galaxy Phone",
          sku: "PH-1",
          brand: "",
          description: "هاتف ذكي",
          categoryName: "Mobiles",
          tags: ["smartphone"],
          aliases: ["موبايل"],
        },
      ],
      phone,
    );
    assert.equal(rankedPhone[0]?.sku, "PH-1");
  });

  it("keeps close name matches together and drops a weak one", () => {
    const ranked = rankCatalogProducts(
      [
        { name: "Wireless Headphones", sku: "WH-100", brand: "", description: "", categoryName: null, tags: [] },
        { name: "Wireless Headphones Studio", sku: "WH-300", brand: "", description: "", categoryName: null, tags: [] },
        { name: "Office Chair", sku: "CH-200", brand: "", description: "", categoryName: null, tags: [] },
      ],
      ["headphones"],
    );
    assert.deepEqual(
      ranked.map((row) => row.sku).sort(),
      ["WH-100", "WH-300"],
    );
    assert.ok(catalogTokenSimilarity("hedphones", "headphones") >= 0.84);
    assert.ok(catalogTokenSimilarity("hedphones", "chair") < 0.84);
  });
});
