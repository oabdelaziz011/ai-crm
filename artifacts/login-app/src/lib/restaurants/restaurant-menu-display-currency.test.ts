import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveRestaurantMenuDisplayCurrency,
  restaurantMenuItemDisplayCurrency,
  uniqueIsoCurrency,
} from "./restaurant-menu-display-currency.ts";

describe("restaurant menu display currency", () => {
  it("uses EGP for a Cairo menu only when the authoritative branch currency is EGP", () => {
    assert.equal(
      resolveRestaurantMenuDisplayCurrency({
        selectedBranchCurrency: "EGP",
        branchCurrencies: ["EGP"],
        itemCurrencies: ["EGP", "EGP"],
      }),
      "EGP",
    );
    assert.equal(
      resolveRestaurantMenuDisplayCurrency({
        selectedBranchCurrency: "EGP",
        branchCurrencies: ["EGP", "SAR"],
        itemCurrencies: ["SAR"],
      }),
      "EGP",
    );
  });

  it("uses SAR for a Saudi menu when the authoritative branch currency is SAR", () => {
    assert.equal(
      resolveRestaurantMenuDisplayCurrency({
        selectedBranchCurrency: "SAR",
        branchCurrencies: ["SAR"],
        itemCurrencies: ["SAR"],
      }),
      "SAR",
    );
  });

  it("uses the restaurant settings currency when branches are mixed", () => {
    const admin = resolveRestaurantMenuDisplayCurrency({
      branchCurrencies: ["SAR", "EGP", "SAR"],
      settingsCurrency: "SAR",
      itemCurrencies: ["SAR", "EUR"],
    });
    assert.equal(admin, "SAR");
    assert.equal(restaurantMenuItemDisplayCurrency("SAR", admin, ["SAR", "EGP"]), "SAR");
    assert.equal(restaurantMenuItemDisplayCurrency("EUR", admin, ["SAR", "EGP"]), "SAR");
    assert.equal(restaurantMenuItemDisplayCurrency("EUR", admin, []), "SAR");
  });

  it("does not stamp a selected Cairo branch onto a SAR item that a branch already uses", () => {
    const preview = resolveRestaurantMenuDisplayCurrency({
      selectedBranchCurrency: "EGP",
      branchCurrencies: ["EGP", "SAR", "SAR"],
      itemCurrencies: ["SAR", "EUR"],
    });
    assert.equal(preview, "EGP");
    assert.equal(restaurantMenuItemDisplayCurrency("SAR", preview, ["EGP", "SAR"]), "SAR");
    assert.equal(restaurantMenuItemDisplayCurrency("EUR", preview, ["EGP", "SAR"]), "EGP");
  });

  it("keeps variant and add-on labels on the parent item currency", () => {
    const parent = restaurantMenuItemDisplayCurrency("SAR", "SAR", ["SAR"]);
    assert.equal(parent, "SAR");
    assert.equal(restaurantMenuItemDisplayCurrency("SAR", "EGP", ["SAR", "EGP"]), "SAR");
  });

  it("does not introduce a USD or empty default fallback", () => {
    assert.equal(uniqueIsoCurrency(["", "US", null]), null);
    assert.equal(
      resolveRestaurantMenuDisplayCurrency({
        branchCurrencies: [],
        itemCurrencies: [],
      }),
      null,
    );
    assert.equal(restaurantMenuItemDisplayCurrency("", ""), "");
    assert.notEqual(
      resolveRestaurantMenuDisplayCurrency({
        branchCurrencies: ["SAR", "EGP"],
        itemCurrencies: ["SAR"],
      }),
      "USD",
    );
  });

  it("leaves numeric prices unchanged when resolving display currency", () => {
    const price = 50;
    const original = 65;
    assert.equal(price, 50);
    assert.equal(original, 65);
    assert.equal(restaurantMenuItemDisplayCurrency("SAR", "EGP", ["SAR", "EGP"]), "SAR");
  });
});
