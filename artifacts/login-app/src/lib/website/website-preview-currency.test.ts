import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const previewPage = readFileSync(new URL("../../pages/portal/public-company-website-page.tsx", import.meta.url), "utf8");
const orderPage = readFileSync(new URL("../../pages/portal/public-website-order-page.tsx", import.meta.url), "utf8");
const studioPage = readFileSync(new URL("../../pages/dashboard/website/website-studio-page.tsx", import.meta.url), "utf8");

describe("website preview restaurant currency", () => {
  it("does not stamp the first accepting branch currency onto preview menu prices", () => {
    assert.match(previewPage, /resolveRestaurantMenuDisplayCurrency/);
    assert.match(previewPage, /restaurantMenuItemDisplayCurrency/);
    assert.doesNotMatch(previewPage, /accepting_orders === true/);
    assert.doesNotMatch(previewPage, /items\.map\(\(item\) => \(\{ \.\.\.item, currency: previewCurrency \}\)\)/);
  });

  it("does not stamp the first accepting branch currency onto preview order prices", () => {
    assert.match(orderPage, /resolveRestaurantMenuDisplayCurrency/);
    assert.match(orderPage, /restaurantMenuItemDisplayCurrency/);
    assert.doesNotMatch(orderPage, /branch\.acceptingOrders && branch\.currency/);
    assert.doesNotMatch(orderPage, /currency: selectedCurrency/);
  });

  it("does not fall back to USD for studio restaurant menu currency", () => {
    assert.match(studioPage, /resolveRestaurantMenuDisplayCurrency/);
    assert.doesNotMatch(studioPage, /row\.currency \|\| "USD"/);
    assert.doesNotMatch(studioPage, /items\[0\]\?\.currency \|\| "USD"/);
  });
});
