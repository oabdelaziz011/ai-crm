import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatRestaurantMenuCustomerReply,
  formatRestaurantOffersCustomerReply,
  formatRestaurantMenuItemCustomerReply,
  looksLikeRestaurantDishOrderTurn,
  looksLikeRestaurantMenuBrowseTurn,
  looksLikeRestaurantOrderStartTurn,
  matchPublishedMenuItemFromCustomerText,
  splitWhatsAppCustomerText,
  WHATSAPP_TEXT_LIMIT,
  withWhatsAppMenuParts,
} from "./restaurant-menu-presentation.js";

describe("restaurant menu presentation", () => {
  it("formats all published items and categories with branch currency", () => {
    const categories = Array.from({ length: 8 }, (_, index) => ({
      categoryId: `cat-${index + 1}`,
      name: `Category ${index + 1}`,
    }));
    const items = Array.from({ length: 36 }, (_, index) => ({
      productId: `item-${index + 1}`,
      categoryId: `cat-${(index % 8) + 1}`,
      name: `Dish ${index + 1}`,
      description: `Desc ${index + 1}`,
      price: 10 + index,
      currency: "EGP",
      available: true,
    }));
    const reply = formatRestaurantMenuCustomerReply({
      language: "en",
      currency: "EGP",
      categories,
      items,
    });
    for (const category of categories) assert.match(reply, new RegExp(category.name));
    for (const item of items) {
      assert.match(reply, new RegExp(item.name));
      assert.match(reply, new RegExp(item.description));
    }
    assert.match(reply, /10\.00 EGP/);
    assert.match(reply, /Available/);
  });

  it("shows offer prices on the menu and can list only the offered dishes", () => {
    const reply = formatRestaurantMenuCustomerReply({
      language: "ar",
      currency: "EGP",
      categories: [{ categoryId: "soups", name: "الشوربات" }],
      items: [
        { productId: "pumpkin", categoryId: "soups", name: "شوربة اليقطين", price: 3, originalPrice: 7.5, offerEnabled: true, available: true },
        { productId: "lentil", categoryId: "soups", name: "شوربة عدس", price: 20, offerEnabled: false, available: true },
      ],
    });
    assert.match(reply, /شوربة اليقطين/);
    assert.match(reply, /3\.00 EGP/);
    assert.match(reply, /قبل الخصم: 7\.50 EGP/);
    assert.match(reply, /شوربة عدس/);
    const offers = formatRestaurantOffersCustomerReply({
      language: "ar",
      currency: "EGP",
      categories: [{ categoryId: "soups", name: "الشوربات" }],
      items: [
        { productId: "pumpkin", categoryId: "soups", name: "شوربة اليقطين", price: 3, originalPrice: 7.5, offerEnabled: true, available: true },
        { productId: "lentil", categoryId: "soups", name: "شوربة عدس", price: 20, offerEnabled: false, available: true },
      ],
    });
    assert.match(offers, /العروض الحالية/);
    assert.match(offers, /شوربة اليقطين/);
    assert.equal(offers.includes("شوربة عدس"), false);
  });

  it("splits a long formatted menu into numbered WhatsApp parts without dropping dishes", () => {
    const items = Array.from({ length: 36 }, (_, index) => ({
      productId: `item-${index + 1}`,
      categoryId: "cat-1",
      name: `Very Long Published Dish Name Number ${index + 1} `.repeat(4).trim(),
      description: `A long published description for dish ${index + 1} `.repeat(8).trim(),
      price: 25,
      currency: "EGP",
      available: true,
    }));
    const reply = formatRestaurantMenuCustomerReply({
      language: "ar",
      currency: "EGP",
      categories: [{ categoryId: "cat-1", name: "البرجر" }],
      items,
    });
    const presentation = withWhatsAppMenuParts(reply, "ar");
    assert.ok(reply.length > WHATSAPP_TEXT_LIMIT);
    assert.ok(presentation.whatsappParts.length > 1);
    assert.match(presentation.whatsappParts[0] ?? "", /الجزء 1 من/);
    for (const part of presentation.whatsappParts) {
      assert.ok(part.length <= WHATSAPP_TEXT_LIMIT);
    }
    const joined = presentation.whatsappParts.join("\n");
    for (const item of items) assert.match(joined, new RegExp(item.name.slice(0, 24)));
  });

  it("lists every size and add-on with live prices and asks for the required size", () => {
    const reply = formatRestaurantMenuItemCustomerReply({
      language: "en",
      currency: "EGP",
      item: {
        name: "Validation Burger",
        description: "Browser validation item",
        price: 50,
        currency: "EGP",
        available: true,
        variantGroups: [{
          name: "Size",
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { name: "Regular", priceDelta: 0 },
            { name: "Large", priceDelta: 15 },
            { name: "Double", priceDelta: 25 },
            { name: "Triple", priceDelta: 40 },
          ],
        }],
        addOnGroups: [{
          name: "Extras",
          minSelect: 0,
          maxSelect: 2,
          options: [
            { name: "Cheese", price: 10 },
            { name: "Sauce", price: 3 },
          ],
        }],
      },
    });
    assert.match(reply, /50\.00 EGP/);
    assert.match(reply, /Regular: base price 50\.00 EGP/);
    assert.match(reply, /Large: 65\.00 EGP \(\+15\.00 EGP\)/);
    assert.match(reply, /Double: 75\.00 EGP \(\+25\.00 EGP\)/);
    assert.match(reply, /Triple: 90\.00 EGP \(\+40\.00 EGP\)/);
    assert.match(reply, /Cheese: \+10\.00 EGP/);
    assert.match(reply, /Sauce: \+3\.00 EGP/);
    assert.match(reply, /required, choose 1 to 1/);
    assert.match(reply, /optional, up to 2/);
    assert.match(reply, /choose the required size/);
  });

  it("does not treat a named dish order as a menu browse", () => {
    assert.equal(looksLikeRestaurantDishOrderTurn("عايز واحد validation burger اضافه تشيز و صوص"), true);
    assert.equal(looksLikeRestaurantMenuBrowseTurn("عايز واحد validation burger اضافه تشيز و صوص"), false);
    assert.equal(looksLikeRestaurantMenuBrowseTurn("ممكن أشوف المنيو؟"), true);
    assert.equal(looksLikeRestaurantOrderStartTurn("عايز اطلب اوردر"), true);
    assert.equal(looksLikeRestaurantDishOrderTurn("عايز اطلب اوردر"), false);
    assert.equal(looksLikeRestaurantMenuBrowseTurn("عايز اطلب اوردر"), true);
    assert.equal(looksLikeRestaurantOrderStartTurn("I want to order"), true);
    assert.equal(looksLikeRestaurantOrderStartTurn("ich möchte bestellen"), true);
    assert.equal(looksLikeRestaurantOrderStartTurn("عايز واحد validation burger اضافه تشيز و صوص"), false);
  });

  it("matches a published dish named in the customer message", () => {
    const matched = matchPublishedMenuItemFromCustomerText(
      "إيه أحجام Validation Burger والإضافات؟",
      [
        { productId: "burger", name: "Validation Burger" },
        { productId: "soup", name: "Pumpkin Soup" },
      ],
    );
    assert.deepEqual(matched, { productId: "burger", name: "Validation Burger" });
  });

  it("keeps a short WhatsApp reply unsplit", () => {
    assert.deepEqual(splitWhatsAppCustomerText("short", "en"), ["short"]);
  });

  it("labels menu and item prices with the operational currency without changing amounts", () => {
    const menu = formatRestaurantMenuCustomerReply({
      language: "en",
      currency: "EGP",
      categories: [{ categoryId: "cat-1", name: "Burgers" }],
      items: [{ name: "Validation Burger", price: 50, currency: "SAR", available: true }],
    });
    assert.match(menu, /50\.00 EGP/);
    assert.doesNotMatch(menu, /SAR/);
    const item = formatRestaurantMenuItemCustomerReply({
      language: "en",
      currency: "EGP",
      item: {
        name: "Validation Burger",
        price: 50,
        currency: "SAR",
        available: true,
        variantGroups: [{ name: "Size", required: true, minSelect: 1, maxSelect: 1, options: [{ name: "Large", priceDelta: 15 }] }],
        addOnGroups: [{ name: "Extras", options: [{ name: "Cheese", price: 10 }] }],
      },
    });
    assert.match(item, /50\.00 EGP/);
    assert.match(item, /65\.00 EGP/);
    assert.match(item, /Cheese: \+10\.00 EGP/);
    assert.doesNotMatch(item, /SAR/);
  });
});
