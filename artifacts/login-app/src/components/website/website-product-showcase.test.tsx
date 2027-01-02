// Run: pnpm exec tsx --tsconfig tsconfig.test.json src/components/website/website-product-showcase.test.tsx
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WebsiteProductShowcase } from "@/components/website/website-product-showcase";
import type { WebsitePreviewProduct, WebsiteProductFrame } from "@/lib/website/website-model";

const products = [
  { id: "p1", name: "Alpha", description: "First product", price: 120, currency: "USD", imageUrl: "https://cdn.example/a.jpg", imageUrls: ["https://cdn.example/a.jpg"] },
  { id: "p2", name: "بيتا", description: "", price: 0, currency: "USD", imageUrl: null, imageUrls: [] },
  { id: "p3", name: "Gamma", description: "Third", price: 9.5, currency: "USD", imageUrl: "https://cdn.example/g1.jpg", imageUrls: ["https://cdn.example/g1.jpg", "https://cdn.example/g2.jpg"] },
];

const frames: WebsiteProductFrame[] = ["shelf", "catalog", "spotlight", "list", "tiles"];

function render(frame: WebsiteProductFrame, extra: { list?: WebsitePreviewProduct[]; showPrice?: boolean; onSelect?: (id: string) => void } = {}) {
  return renderToStaticMarkup(
    createElement(WebsiteProductShowcase, {
      products: extra.list ?? products,
      frame,
      showPrice: extra.showPrice ?? true,
      language: "en",
      title: "Products",
      empty: "No products yet",
      selectedId: null,
      onSelect: extra.onSelect,
    }),
  );
}

describe("website product showcase", () => {
  it("shows the empty message and no cards when there are no products", () => {
    for (const frame of frames) {
      const html = render(frame, { list: [] });
      assert.match(html, /No products yet/);
      assert.doesNotMatch(html, /<button/);
    }
  });

  it("renders every product in order with name in all frames", () => {
    for (const frame of frames) {
      const html = render(frame);
      const order = ["Alpha", "بيتا", "Gamma"].map((name) => html.indexOf(name));
      assert.ok(order.every((index) => index >= 0), `${frame}: all names render`);
      assert.deepEqual([...order].sort((a, b) => a - b), order, `${frame}: keeps product order`);
    }
  });

  it("uses a photo frame for photos and a placeholder tile when the photo is missing", () => {
    const html = render("shelf");
    assert.match(html, /https:\/\/cdn\.example\/a\.jpg/);
    assert.match(html, /https:\/\/cdn\.example\/g2\.jpg/);
    assert.match(html, /aria-hidden="true"[^>]*>(<span[^>]*>)?ب/);
  });

  it("hides prices when showPrice is off and skips zero prices", () => {
    assert.match(render("shelf"), /\$120/);
    assert.doesNotMatch(render("shelf", { showPrice: false }), /\$120/);
    assert.doesNotMatch(render("shelf"), /\$0/);
  });

  it("shows the offer price and the original price on every frame", () => {
    const offered: WebsitePreviewProduct[] = [
      { id: "offer", name: "Clinic", description: "", price: 250, originalPrice: 300, offerEnabled: true, currency: "EGP", imageUrl: null, imageUrls: [] },
    ];
    for (const frame of frames) {
      const html = render(frame, { list: offered });
      assert.match(html, /250/, `${frame}: offer price`);
      assert.match(html, /300/, `${frame}: original price`);
      assert.match(html, /line-through/, `${frame}: original price is struck through`);
    }
  });

  it("shows meal sizes and extras on the homepage card", () => {
    const html = render("spotlight", {
      list: [{ id: "burger", name: "Burger", description: "Crispy", price: 50, currency: "USD", imageUrl: null, imageUrls: [], sizes: [{ name: "Regular", priceLabel: "$50" }, { name: "Large", priceLabel: "$65" }], extras: [{ name: "Cheese", priceLabel: "+$8" }, { name: "Sauce", priceLabel: "+$3" }] }],
    });
    assert.match(html, /Regular/);
    assert.match(html, /Large/);
    assert.match(html, /Cheese/);
    assert.match(html, /Sauce/);
  });

  it("marks cards as opening a dialog only when a click handler is wired", () => {
    assert.doesNotMatch(render("shelf"), /aria-haspopup/);
    assert.match(render("shelf", { onSelect: () => {} }), /aria-haspopup="dialog"/);
  });
});
