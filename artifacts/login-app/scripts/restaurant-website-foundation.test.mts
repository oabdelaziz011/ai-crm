/**
 * Phase 5 public restaurant ordering on the company website.
 * Run: pnpm exec tsx --test scripts/restaurant-website-foundation.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  WEBSITE_BODY_SECTION_KEYS,
  WEBSITE_SECTION_KEYS,
  defaultWebsiteContent,
  defaultWebsiteSections,
  readWebsiteSections,
  sanitizeWebsiteContent,
} from "../src/lib/website/website-model.ts";
import { parseRestaurantWebsiteMenu, parseRestaurantWebsiteOrder, parseRestaurantWebsitePricing } from "../src/lib/website/restaurant-website-menu.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

function read(rel: string) {
  return readFileSync(resolve(root, rel), "utf8");
}

function leafKeys(value: unknown, prefix = ""): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) => leafKeys(entry, prefix ? `${prefix}.${key}` : key));
}

describe("restaurant website phase 5", () => {
  it("adds a restaurant section that stays hidden for other companies", () => {
    assert.ok(WEBSITE_SECTION_KEYS.includes("restaurant"));
    assert.ok(WEBSITE_BODY_SECTION_KEYS.includes("restaurant"));
    assert.equal(defaultWebsiteSections().restaurant, false);
    assert.equal(readWebsiteSections({ products: true, about: true }).restaurant, false);
    assert.equal(defaultWebsiteContent().order.includes("restaurant"), true);
    assert.equal(defaultWebsiteContent().restaurant.layout, "grid");
  });

  it("keeps only presentation fields on content.restaurant", () => {
    const content = sanitizeWebsiteContent({
      order: ["restaurant", "nope", "restaurant"],
      restaurant: {
        layout: "list",
        showPrices: false,
        showImages: false,
        showBranchPicker: false,
        items: [{ id: "item-1", name: "Burger", price: 9 }],
        menu: [{ name: "Hidden" }],
      },
    });
    assert.equal(content.order[0], "restaurant");
    assert.equal(content.order.filter((key) => key === "restaurant").length, 1);
    assert.equal(content.order.includes("nope" as never), false);
    assert.deepEqual(content.restaurant, {
      layout: "list",
      showPrices: false,
      showImages: false,
      showBranchPicker: false,
      showOnSite: true,
      homepageMode: "all",
      homepageIds: [],
      homepageFrame: "shelf",
      menuTitle: "",
      orderButton: { enabled: false, label: "", placement: "header", style: "solid" },
    });
    assert.equal("items" in content.restaurant, false);
    assert.equal("menu" in content.restaurant, false);
  });

  it("lists the public restaurant RPCs and does not price the cart in the browser", () => {
    const executor = read("lib/contabo-runtime/src/data-executor.ts");
    const list = executor.slice(executor.indexOf("const PUBLIC_RPCS"), executor.indexOf("export function isPublicRpc"));
    assert.match(list, /"website_public_restaurant_menu"/);
    assert.match(list, /"website_public_restaurant_order_track"/);
    const page = read("artifacts/login-app/src/pages/portal/public-company-website-page.tsx");
    assert.match(page, /sections\.products/);
    assert.match(page, /sections\.restaurant/);
    assert.match(page, /fetchRestaurantWebsiteMenu/);
    assert.match(page, /website_public_restaurant_menu/);
    assert.match(page, /website_public_products/);
    const ui = read("artifacts/login-app/src/components/website/website-restaurant-section.tsx");
    assert.match(ui, /priceRestaurantWebsiteCart/);
    assert.match(ui, /confirmRestaurantWebsiteCheckout/);
    assert.doesNotMatch(ui, /website_public_products/);
    assert.doesNotMatch(ui, /chooseBranch|showBranchPicker/);
    assert.match(ui, /restaurant_website|createRestaurantWebsiteCart/);
    assert.match(ui, /kitchenProgress/);
    assert.match(ui, /deliveryProgress/);
    assert.match(ui, /websiteRestaurant\.refresh/);
    assert.match(ui, /searchParams\.delete\("token"\)/);
    assert.match(ui, /previewCart \? previewLineAmount/);
    assert.match(ui, /priceRestaurantWebsiteCart/);
    assert.doesNotMatch(ui, /lineSubtotal\s*\+/);
    const editor = read("artifacts/login-app/src/lib/website/website-editor-state.ts");
    assert.match(editor, /"restaurant"/);
  });

  it("parses the server menu and pricing without inventing a total", () => {
    const menu = parseRestaurantWebsiteMenu({
      currency: "EGP",
      branches: [{ id: "11111111-1111-4111-8111-111111111111", name: "Downtown", pickupEnabled: true, deliveryEnabled: true, acceptingOrders: true, deliveryZones: [] }],
      categories: [{ id: "22222222-2222-4222-8222-222222222222", name: "Mains", sortOrder: 1 }],
      items: [{ id: "33333333-3333-4333-8333-333333333333", categoryId: "22222222-2222-4222-8222-222222222222", name: "Kebab", price: "42.50", currency: "EGP", imageUrls: ["javascript:alert(1)"], variants: [], modifiers: [] }],
    });
    assert.equal(menu.items[0]?.price, 42.5);
    assert.deepEqual(menu.items[0]?.imageUrls, []);
    const mixed = parseRestaurantWebsiteMenu({
      currency: "EGP",
      branches: [{ id: "11111111-1111-4111-8111-111111111111", name: "Downtown", pickupEnabled: true, deliveryEnabled: true, acceptingOrders: true, deliveryZones: [] }],
      categories: [{ id: "22222222-2222-4222-8222-222222222222", name: "Mains", sortOrder: 1 }],
      items: [{ id: "33333333-3333-4333-8333-333333333333", categoryId: "22222222-2222-4222-8222-222222222222", name: "Kebab", price: "42.50", currency: "SAR", imageUrls: [], variants: [], modifiers: [] }],
    });
    assert.equal(mixed?.items[0]?.currency, "SAR");
    assert.equal(mixed?.items[0]?.price, 42.5);
    assert.equal(mixed?.currency, "EGP");
    const pricing = parseRestaurantWebsitePricing({
      currency: "EGP",
      subtotal: "40.00",
      delivery_fee: "10.00",
      tax_amount: "0",
      total: "50.00",
      items: [{ cart_item_id: "a", product_name: "Kebab", line_subtotal: "40.00" }],
    });
    assert.equal(pricing?.total, 50);
    assert.equal(pricing?.deliveryFee, 10);
    assert.equal(pricing?.items[0]?.lineSubtotal, 40);
    const tracked = parseRestaurantWebsiteOrder({
      orderNumber: "R-100",
      kitchenProgress: "preparing",
      deliveryProgress: "assigned",
      guestPhone: "01000000000",
      driverPhone: "201000000099",
      items: [],
    });
    assert.equal(tracked?.kitchenProgress, "preparing");
    assert.equal(tracked?.deliveryProgress, "assigned");
    assert.equal(JSON.stringify(tracked).includes("01000000000"), false);
    assert.equal(JSON.stringify(tracked).includes("201000000099"), false);
  });

  it("keeps restaurant copy aligned in en, ar, and de", () => {
    const locales = ["en", "ar", "de"].map((locale) => {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        websiteBuilder: { section: Record<string, string>; builder: { visual: { block: Record<string, string> } } };
        websiteRestaurant: Record<string, unknown>;
      };
      assert.ok(common.websiteBuilder.section.restaurant, locale);
      assert.ok(common.websiteBuilder.builder.visual.block.restaurant, locale);
      assert.equal(typeof common.websiteRestaurant.codOnly, "string", locale);
      assert.equal(typeof common.websiteRestaurant.onlinePaymentUnavailable, "string", locale);
      return leafKeys(common.websiteRestaurant).sort();
    });
    assert.deepEqual(locales[1], locales[0]);
    assert.deepEqual(locales[2], locales[0]);
  });
});
