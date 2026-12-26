/**
 * Mocked normalization tests for restaurant menu import.
 * These do not call a live AI provider. They check local file validation,
 * price parsing, confidence, duplicate flags, and JSON normalization only.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RESTAURANT_MENU_IMPORT_MAX_BYTES,
  RESTAURANT_MENU_IMPORT_MAX_FILES,
  normalizeRestaurantMenuImportExtraction,
  parseExtractedMenuPrice,
  restaurantMenuImportErrorKey,
  validateRestaurantMenuImportFiles,
} from "./restaurant-menu-import.ts";

function file(name: string, type: string, size = 4): File {
  return new File([new Uint8Array(size)], name, { type });
}

describe("restaurant menu import normalization (no live provider)", () => {
  it("accepts jpeg, png, webp, and pdf files", () => {
    const files = [
      file("menu.jpg", "image/jpeg"),
      file("menu.png", "image/png"),
      file("menu.webp", "image/webp"),
      file("menu.pdf", "application/pdf"),
      file("scan.JPG", ""),
    ];
    const result = validateRestaurantMenuImportFiles(files);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.mimeTypes, [
        "image/jpeg",
        "image/png",
        "image/webp",
        "application/pdf",
        "image/jpeg",
      ]);
    }
  });

  it("rejects unsupported, empty, executable, oversized, and too many files", () => {
    assert.equal(validateRestaurantMenuImportFiles([file("notes.txt", "text/plain")]).ok, false);
    assert.equal(
      validateRestaurantMenuImportFiles([file("notes.txt", "text/plain")]).ok ? "" : "unsupported_type",
      "unsupported_type",
    );
    const unsupported = validateRestaurantMenuImportFiles([file("notes.gif", "image/gif")]);
    assert.equal(unsupported.ok, false);
    if (!unsupported.ok) assert.equal(unsupported.reason, "unsupported_type");

    const empty = validateRestaurantMenuImportFiles([file("blank.png", "image/png", 0)]);
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.reason, "empty");

    const executable = validateRestaurantMenuImportFiles([file("setup.exe", "application/octet-stream")]);
    assert.equal(executable.ok, false);
    if (!executable.ok) assert.equal(executable.reason, "executable");

    const disguised = validateRestaurantMenuImportFiles([file("photo.jpg.exe", "image/jpeg")]);
    assert.equal(disguised.ok, false);
    if (!disguised.ok) assert.equal(disguised.reason, "executable");

    assert.equal(RESTAURANT_MENU_IMPORT_MAX_BYTES, 10 * 1024 * 1024);
    const tooLarge = validateRestaurantMenuImportFiles([file("big.jpg", "image/jpeg", 8)], { maxBytes: 4 });
    assert.equal(tooLarge.ok, false);
    if (!tooLarge.ok) assert.equal(tooLarge.reason, "too_large");

    const many = Array.from({ length: RESTAURANT_MENU_IMPORT_MAX_FILES + 1 }, (_, index) => (
      file(`page-${index}.png`, "image/png")
    ));
    const tooMany = validateRestaurantMenuImportFiles(many);
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) assert.equal(tooMany.reason, "too_many");
  });

  it("normalizes Arabic, English, and German prices and does not invent missing ones", () => {
    assert.equal(parseExtractedMenuPrice("12.50"), 12.5);
    assert.equal(parseExtractedMenuPrice("$12.50"), 12.5);
    assert.equal(parseExtractedMenuPrice("19,90 €"), 19.9);
    assert.equal(parseExtractedMenuPrice("٤٥"), 45);
    assert.equal(parseExtractedMenuPrice("١٢,٥٠"), 12.5);
    assert.equal(parseExtractedMenuPrice("١٢.٥٠"), 12.5);
    assert.equal(parseExtractedMenuPrice("\u06f1\u06f2"), 12);
    assert.equal(parseExtractedMenuPrice(""), null);
    assert.equal(parseExtractedMenuPrice("ask"), null);
    assert.equal(parseExtractedMenuPrice(null), null);
    assert.equal(parseExtractedMenuPrice(-3), null);
    assert.equal(parseExtractedMenuPrice("free of charge"), null);

    const extracted = normalizeRestaurantMenuImportExtraction({
      source_language: "ar",
      currency: "egp",
      categories: [{
        name: "مشاوي",
        items: [
          { name: "كباب", base_price: "٤٥", confidence: "high" },
          { name: "شوربة", price: "auf Anfrage", confidence: "high" },
          { name: "Salat", base_price: "12,50", confidence: "low" },
        ],
      }],
    });
    assert.equal(extracted.source_language, "ar");
    assert.equal(extracted.currency, "EGP");
    assert.equal(extracted.categories[0]?.items[0]?.base_price, 45);
    assert.equal(extracted.categories[0]?.items[0]?.price_missing, false);
    assert.equal(extracted.categories[0]?.items[1]?.base_price, null);
    assert.equal(extracted.categories[0]?.items[1]?.price_missing, true);
    assert.equal(extracted.categories[0]?.items[2]?.base_price, 12.5);
  });

  it("keeps confidence and never promotes a missing price to a guessed number", () => {
    const extracted = normalizeRestaurantMenuImportExtraction({
      categories: [{
        name: "Mains",
        items: [
          { name: "Soup", confidence: "high" },
          { name: "Steak", base_price: 18, confidence: "sure", ambiguous: true },
          { name: "Juice", base_price: 4, confidence: "high" },
          { name: "Cake", base_price: null, confidence: "low" },
        ],
      }],
    });
    const [soup, steak, juice, cake] = extracted.categories[0]?.items ?? [];
    assert.equal(soup?.base_price, null);
    assert.equal(soup?.confidence, "missing");
    assert.equal(soup?.confirmed, false);
    assert.equal(steak?.confidence, "ambiguous");
    assert.equal(steak?.base_price, 18);
    assert.equal(juice?.confidence, "high");
    assert.equal(cake?.base_price, null);
    assert.equal(cake?.confidence, "low");
  });

  it("flags exact name and price duplicates without removing them", () => {
    const extracted = normalizeRestaurantMenuImportExtraction({
      source_language: "de",
      categories: [{
        name: "Hauptgerichte",
        items: [
          { name: "Kebab", base_price: 10, confidence: "high" },
          { name: "kebab", base_price: "10,00", confidence: "high" },
          { name: "Kebab", base_price: 11, confidence: "high" },
        ],
      }],
    });
    const items = extracted.categories[0]?.items ?? [];
    assert.equal(items[0]?.duplicate_of, null);
    assert.equal(items[1]?.duplicate_of, items[0]?.client_id);
    assert.equal(items[1]?.confidence, "ambiguous");
    assert.equal(items[2]?.duplicate_of, null);
    assert.equal(items[2]?.base_price, 11);
    assert.equal(items.length, 3);
  });

  it("turns empty or garbage model JSON into an empty category list", () => {
    assert.deepEqual(normalizeRestaurantMenuImportExtraction(null).categories, []);
    assert.deepEqual(normalizeRestaurantMenuImportExtraction("not json").categories, []);
    assert.deepEqual(normalizeRestaurantMenuImportExtraction({}).categories, []);
    assert.deepEqual(normalizeRestaurantMenuImportExtraction([]).categories, []);
    assert.deepEqual(
      normalizeRestaurantMenuImportExtraction({
        categories: [{ name: " ", items: [{ name: "" }, { price: 9 }] }],
      }).categories,
      [],
    );
    const kept = normalizeRestaurantMenuImportExtraction({
      menu: { categories: [{ name: "Drinks", items: [{ name: "Tea" }] }] },
    });
    assert.equal(kept.categories.length, 1);
    assert.equal(kept.categories[0]?.items[0]?.name, "Tea");
    assert.equal(kept.categories[0]?.items[0]?.base_price, null);
    assert.equal(kept.categories[0]?.items[0]?.item_number, null);
    const numbered = normalizeRestaurantMenuImportExtraction({
      categories: [{ name: "Mains", items: [{ name: "Soup", item_number: "12", base_price: 8 }] }],
    });
    assert.equal(numbered.categories[0]?.items[0]?.item_number, "12");
    assert.equal(kept.source_language, "en");
  });

  it("does not treat a scanned-page limit as the 20-page limit", () => {
    assert.equal(
      restaurantMenuImportErrorKey("too_many_raster_pages: 9 textless pages exceeds 8"),
      "restaurantMenu.import.errors.tooManyRasterPages",
    );
    assert.equal(
      restaurantMenuImportErrorKey("too_many_pages"),
      "restaurantMenu.import.errors.tooManyPages",
    );
    assert.equal(
      restaurantMenuImportErrorKey("page 2: renderer_unavailable"),
      null,
    );
    assert.equal(
      restaurantMenuImportErrorKey("feature_not_entitled:restaurants"),
      "restaurantMenu.import.errors.featureNotEntitled",
    );
  });
});
