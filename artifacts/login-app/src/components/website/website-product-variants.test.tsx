import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WebsiteProductVariantPicker, websiteProductPhotos } from "./website-product-variants";
import type { WebsitePreviewProduct } from "@/lib/website/website-model";

const product: WebsitePreviewProduct = {
  id: "shoe",
  name: "حذاء",
  description: "",
  price: 900,
  currency: "SAR",
  imageUrl: "https://cdn.example/shoe.jpg",
  imageUrls: ["https://cdn.example/shoe.jpg"],
  variants: {
    colors: [
      { id: "black", name: "أسود", hex: "#111111", imageUrl: "https://cdn.example/black.jpg" },
      { id: "white", name: "أبيض", hex: "#ffffff", imageUrl: "https://cdn.example/white.jpg" },
    ],
    sizes: [
      { id: "41", name: "41" },
      { id: "42", name: "42" },
    ],
    combinations: [
      { colorId: "black", sizeId: "42" },
      { colorId: "white", sizeId: "41" },
    ],
  },
};

describe("website product variants", () => {
  it("asks for a color before showing sizes", () => {
    const html = renderToStaticMarkup(
      createElement(WebsiteProductVariantPicker, {
        product,
        colorId: null,
        sizeId: null,
        language: "ar",
        onColor: () => undefined,
        onSize: () => undefined,
      }),
    );
    assert.match(html, /أسود/);
    assert.match(html, /أبيض/);
    assert.match(html, /اختر اللون لعرض المقاسات/);
    assert.doesNotMatch(html, />42</);
  });

  it("shows the selected color photo and only that color's sizes", () => {
    const html = renderToStaticMarkup(
      createElement(WebsiteProductVariantPicker, {
        product,
        colorId: "black",
        sizeId: null,
        language: "ar",
        onColor: () => undefined,
        onSize: () => undefined,
      }),
    );
    assert.match(html, />42</);
    assert.doesNotMatch(html, />41</);
    assert.deepEqual(websiteProductPhotos(product, "black")[0], "https://cdn.example/black.jpg");
  });
});
