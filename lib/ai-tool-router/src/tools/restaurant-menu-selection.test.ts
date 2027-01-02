import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RestaurantMenu } from "./restaurant-order-ports.js";
import {
  looksLikeRestaurantSpokenOrder,
  matchPublishedMenuItemFromSpeech,
  matchPublishedMenuItemsFromSpeech,
  formatRestaurantCartAddedReply,
  formatRestaurantCartSummaryReply,
  parseRestaurantSpokenAddons,
  parseRestaurantSpokenOrder,
  resolveRestaurantMenuItem,
  resolveRestaurantModifierIds,
  resolveRestaurantOptionId,
} from "./restaurant-menu-selection.js";

const menu: RestaurantMenu = {
  defaultLanguage: "en",
  currency: "EGP",
  branches: [],
  categories: [],
  items: [
    {
      id: "d12dd78c-2dbc-47e8-81d9-f4e995aff7aa",
      categoryId: "cat",
      name: "Validation Burger",
      description: null,
      price: 50,
      currency: "EGP",
      variants: [
        {
          id: "size",
          name: "Size",
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: "regular", name: "Regular", priceDelta: 0 },
            { id: "triple", name: "تربل", priceDelta: 40 },
            { id: "double", name: "دابل", priceDelta: 25 },
            { id: "large", name: "Large", priceDelta: 15 },
          ],
        },
      ],
      modifiers: [
        {
          id: "extras",
          name: "Extras",
          minSelect: 0,
          maxSelect: 2,
          options: [
            { id: "cheese", name: "جبنه", price: 10 },
            { id: "sauce", name: "صوص", price: 3 },
          ],
        },
      ],
    },
  ],
};

describe("restaurant spoken menu selection", () => {
  it("resolves an English dish name, Arabic sizes, and cheese onto published ids", () => {
    const item = resolveRestaurantMenuItem(menu, "Validation Burger");
    assert.equal(item?.id, "d12dd78c-2dbc-47e8-81d9-f4e995aff7aa");
    assert.equal(resolveRestaurantOptionId(item!.variants[0]!.options, "تربل", "size"), "triple");
    assert.equal(resolveRestaurantOptionId(item!.variants[0]!.options, "دبل", "size"), "double");
    assert.deepEqual(resolveRestaurantModifierIds(item!, ["جبنه"]), ["cheese"]);
  });

  it("matches an Arabic transliteration of an English dish name", () => {
    const matched = matchPublishedMenuItemFromSpeech("عايز فالديشن برجر", [
      { productId: "d12dd78c-2dbc-47e8-81d9-f4e995aff7aa", name: "Validation Burger" },
    ]);
    assert.equal(matched?.productId, "d12dd78c-2dbc-47e8-81d9-f4e995aff7aa");
  });

  it("parses one triple and one double with extra cheese", () => {
    assert.equal(looksLikeRestaurantSpokenOrder("واحد تربل و واحد دبل و اكسترا جبنه"), true);
    assert.deepEqual(parseRestaurantSpokenOrder("واحد تربل و واحد دبل و اكسترا جبنه"), [
      { quantity: 1, variantName: "تربل", modifierNames: ["جبنه"] },
      { quantity: 1, variantName: "دبل", modifierNames: ["جبنه"] },
    ]);
    assert.deepEqual(parseRestaurantSpokenOrder("حجم تربل و واحد حجم دبل و اتنين اضافه جبنه"), [
      { quantity: 1, variantName: "تربل", modifierNames: ["جبنه"] },
      { quantity: 1, variantName: "دبل", modifierNames: ["جبنه"] },
    ]);
    assert.deepEqual(parseRestaurantSpokenOrder("فالديشن برجر تربل و واحد دبل و واحد اساسي و اتنين اضافه جبنه"), [
      { quantity: 1, variantName: "تربل", modifierNames: ["جبنه"] },
      { quantity: 1, variantName: "دبل", modifierNames: ["جبنه"] },
      { quantity: 1, variantName: "اساسي", modifierNames: [] },
    ]);
    assert.deepEqual(parseRestaurantSpokenOrder("برجر فالديشن تربل و وتحد دبل و واحد اساسي مع ٣ اضافات جبنه و ٣ صوص"), [
      { quantity: 1, variantName: "تربل", modifierNames: ["جبنه", "صوص"] },
      { quantity: 1, variantName: "دبل", modifierNames: ["جبنه", "صوص"] },
      { quantity: 1, variantName: "اساسي", modifierNames: ["جبنه", "صوص"] },
    ]);
    assert.equal(resolveRestaurantOptionId(menu.items[0]!.variants[0]!.options, "اساسي", "size"), "regular");
  });

  it("reads quantity and add-ons from a dish order that does not name a size", () => {
    const text = "عايز واحد validation burger اضافه تشيز و صوص";
    assert.equal(looksLikeRestaurantSpokenOrder(text), true);
    assert.deepEqual(parseRestaurantSpokenOrder(text), [
      { quantity: 1, variantName: "", modifierNames: ["تشيز", "صوص"] },
    ]);
    assert.equal(
      matchPublishedMenuItemFromSpeech(text, [{ productId: "burger", name: "Validation Burger" }])?.productId,
      "burger",
    );
    assert.equal(
      matchPublishedMenuItemFromSpeech("ممكن برجر فالديشن ؟", [{ productId: "burger", name: "Validation Burger" }])
        ?.productId,
      "burger",
    );
    assert.deepEqual(parseRestaurantSpokenOrder("٣ شوربة عدس"), [
      { quantity: 3, variantName: "", modifierNames: [] },
    ]);
    assert.equal(parseRestaurantSpokenOrder("ضيف خمسه برجر")[0]?.quantity, 5);
    assert.equal(parseRestaurantSpokenOrder("شيل اتنين برجر")[0]?.quantity, 2);
    assert.equal(parseRestaurantSpokenOrder("Bitte entferne zwei Suppen")[0]?.quantity, 2);
    const priced = formatRestaurantCartSummaryReply({
      language: "ar",
      cart: {
        currency: "EGP",
        subtotal: 100,
        deliveryFee: 12,
        taxAmount: 0,
        total: 112,
        lines: [{
          quantity: 1,
          name: "Validation Burger",
          variant: "Regular",
          addOns: ["جبنه"],
          addOnDetails: [{ name: "جبنه", price: 10 }],
          lineTotal: 100,
        }],
      },
    });
    assert.match(priced, /جبنه \(\+10\.00 EGP\)/);
    assert.match(priced, /التوصيل: 12\.00 EGP/);
  });

  it("matches every published dish named in one order message", () => {
    const matched = matchPublishedMenuItemsFromSpeech(
      "عايز اطلب شوربه عدس و شوربه دجاج و برجر validation",
      [
        { productId: "lentil", name: "شوربة عدس" },
        { productId: "chicken", name: "شوربة دجاج بالعدس" },
        { productId: "sambosa", name: "سمبوسة دجاج" },
        { productId: "burger", name: "Validation Burger" },
        { productId: "grill", name: "برجر تشكن كرسبي" },
      ],
    );
    assert.deepEqual(
      matched.map((item) => item.productId).sort(),
      ["burger", "chicken", "lentil"],
    );
  });

  it("matches a misspelled pizza and a transliterated burger in the same order", () => {
    const matched = matchPublishedMenuItemsFromSpeech(
      "عايز واحد بيتزا مكسيكيه و واحد فالديشن برجر مع اضافه جبنه و صوص",
      [
        { productId: "pizza", name: "بيتزا مكسكية" },
        { productId: "veg", name: "بيتزا خضار" },
        { productId: "burger", name: "Validation Burger" },
        { productId: "crispy", name: "برجر تشكن كرسبي" },
        { productId: "grill", name: "تشكن جريل برجر" },
      ],
    );
    assert.deepEqual(
      matched.map((item) => item.productId).sort(),
      ["burger", "pizza"],
    );
  });

  it("keeps a spoken chicken soup order off chicken sambosa", () => {
    const catalog = [
      { productId: "chicken", name: "شوربة دجاج بالعدس" },
      { productId: "sambosa", name: "سمبوسة دجاج" },
      { productId: "lentil", name: "شوربة عدس" },
      { productId: "pizza", name: "بيتزا مارجريتا" },
    ];
    assert.deepEqual(
      matchPublishedMenuItemsFromSpeech("عايز كمان شربه عدس و شربه دجاج", catalog).map((item) => item.productId).sort(),
      ["chicken", "lentil"],
    );
    assert.deepEqual(
      matchPublishedMenuItemsFromSpeech("شوربة دجاج", catalog).map((item) => item.productId),
      ["chicken"],
    );
    assert.deepEqual(matchPublishedMenuItemsFromSpeech("شربه دجاج فقط", catalog), []);
    assert.deepEqual(
      matchPublishedMenuItemsFromSpeech("شربه العدس بالدجاج", catalog).map((item) => item.productId),
      ["chicken"],
    );
  });

  it("reads a limited add-on quantity and reports the amount added this turn", () => {
    assert.deepEqual(parseRestaurantSpokenAddons("اتنين اضافه جبنه"), [{ name: "جبنه", quantity: 2 }]);
    const reply = formatRestaurantCartAddedReply({
      language: "ar",
      lines: [{ quantity: 1, name: "شوربة عدس", variantName: "", modifierNames: [], currency: "EGP", lineTotal: 20 }],
      cartLines: [{ quantity: 4, name: "شوربة عدس", variantName: "", modifierNames: [], currency: "EGP", lineTotal: 80 }],
    });
    assert.match(reply, /1 × شوربة عدس/);
    assert.match(reply, /السلة دلوقتي فيها/);
    assert.match(reply, /4 × شوربة عدس/);
    const summary = formatRestaurantCartSummaryReply({
      language: "ar",
      cart: { currency: "EGP", total: 313, lines: [{ quantity: 3, name: "Validation Burger", variant: "تربل", addOns: ["جبنه"], lineTotal: 300 }] },
    });
    assert.match(summary, /313\.00 EGP/);
  });
});
