import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  mergeRestaurantMenuItems,
  parseRestaurantPrice,
  resolveRestaurantContentText,
  restaurantMenuErrorKey,
  restaurantRpcRows,
  restaurantTranslationsFor,
} from "./restaurant-menu.ts";
import { isGeneratedMenuPlaceholderUrl } from "./restaurant-menu-auto-image.ts";

describe("restaurant menu phase 2", () => {
  it("resolves requested, then default, then original text", () => {
    const translations = { ar: "شاورما", de: "Schawarma" };
    assert.equal(resolveRestaurantContentText("de", "ar", "Shawarma", translations), "Schawarma");
    assert.equal(resolveRestaurantContentText("en", "ar", "Shawarma", translations), "شاورما");
    assert.equal(resolveRestaurantContentText("en", null, "Shawarma", translations), "Shawarma");
    assert.equal(resolveRestaurantContentText("en", "en", "Shawarma", {}), "Shawarma");
  });

  it("skips blank translations and never invents text", () => {
    assert.equal(resolveRestaurantContentText("de", "ar", "Shawarma", { de: "  ", ar: null }), "Shawarma");
    assert.equal(resolveRestaurantContentText("de", "ar", "  ", {}), null);
    assert.equal(resolveRestaurantContentText("de", "ar", null, {}), null);
  });

  it("does not fall back to a language nobody asked for", () => {
    assert.equal(resolveRestaurantContentText("de", "en", null, { ar: "شاورما" }), null);
  });

  it("ignores languages other than ar, en, and de", () => {
    const translations = { fr: "Chawarma", en: "Shawarma" } as Record<string, string>;
    assert.equal(resolveRestaurantContentText("fr", "en", "Original", translations), "Shawarma");
    assert.equal(resolveRestaurantContentText("fr", "fr", "Original", translations), "Original");
    assert.deepEqual(
      restaurantTranslationsFor(
        [
          { field_name: "name", language: "ar", value: "شاورما" },
          { field_name: "name", language: "fr", value: "Chawarma" },
          { field_name: "description", language: "en", value: "Grilled" },
        ],
        "name",
      ),
      { ar: "شاورما" },
    );
  });

  it("accepts only plain prices with up to two decimals", () => {
    assert.equal(parseRestaurantPrice("12.50"), 12.5);
    assert.equal(parseRestaurantPrice("٥٠"), 50);
    assert.equal(parseRestaurantPrice("0"), 0);
    assert.equal(parseRestaurantPrice(""), null);
    assert.equal(parseRestaurantPrice("12.505"), null);
    assert.equal(parseRestaurantPrice("abc"), null);
    assert.equal(parseRestaurantPrice("-2"), null);
    assert.equal(parseRestaurantPrice("-2", { allowNegative: true }), -2);
  });

  it("normalizes single-row RPC results", () => {
    assert.deepEqual(restaurantRpcRows(null), []);
    assert.deepEqual(restaurantRpcRows({ id: "a" }), [{ id: "a" }]);
    assert.deepEqual(restaurantRpcRows([{ id: "a" }, { id: "b" }]), [{ id: "a" }, { id: "b" }]);
  });

  it("joins profiles to products in profile order and drops archived products", () => {
    const product = {
      category_id: null, description: null, currency: "EGP", image_urls: null, base_price: "45.00",
    };
    const items = mergeRestaurantMenuItems(
      [
        { product_id: "b", sort_order: 0, is_published: true, source_language: "ar" },
        { product_id: "gone", sort_order: 1, is_published: true, source_language: "ar" },
        { product_id: "a", sort_order: 2, is_published: false, source_language: "en" },
      ],
      [{ ...product, id: "a", name: "A" }, { ...product, id: "b", name: "B" }],
    );
    assert.deepEqual(items.map((item) => item.id), ["b", "a"]);
    assert.equal(items[0]?.basePrice, 45);
    assert.deepEqual(items[0]?.imageUrls, []);
    assert.equal(items[0]?.imageCleared, false);
  });

  it("treats stored upload URLs as real photos, including English item names", () => {
    assert.equal(
      isGeneratedMenuPlaceholderUrl(
        "http://localhost:3001/api/storage/object/company-branding/company/product-gallery/d64cba76-c992-46f3-9582-45ce459933ba-Validation-Burger.png",
        "Validation Burger",
      ),
      false,
    );
    assert.equal(isGeneratedMenuPlaceholderUrl("Validation-Burger.png", "Validation Burger"), true);
    assert.equal(
      isGeneratedMenuPlaceholderUrl("item-1-Validation-Burger.png", "Validation Burger", "item-1"),
      true,
    );
    assert.equal(isGeneratedMenuPlaceholderUrl("data:image/svg+xml,placeholder", "Validation Burger"), true);
  });

  it("maps known RPC errors and leaves unknown ones alone", () => {
    assert.equal(restaurantMenuErrorKey("module_disabled"), "restaurantMenu.errors.moduleDisabled");
    assert.equal(restaurantMenuErrorKey("category_forbidden"), "restaurantMenu.errors.forbidden");
    assert.equal(
      restaurantMenuErrorKey("product_permission_denied: products.pricing"),
      "restaurantMenu.errors.productPermission",
    );
    assert.equal(restaurantMenuErrorKey("item_still_published"), "restaurantMenu.errors.stillPublished");
    assert.equal(restaurantMenuErrorKey("duplicate_category"), "restaurantMenu.errors.duplicateCategory");
    assert.equal(restaurantMenuErrorKey("duplicate_item"), "restaurantMenu.errors.duplicateItem");
    assert.equal(restaurantMenuErrorKey("connection reset"), null);
  });
});
