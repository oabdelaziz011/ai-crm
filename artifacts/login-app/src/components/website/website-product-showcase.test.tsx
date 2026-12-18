// Run: pnpm exec tsx --tsconfig tsconfig.test.json src/components/website/website-product-showcase.test.tsx
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WebsiteProductShowcase } from "@/components/website/website-product-showcase";
import type { WebsiteProductFrame } from "@/lib/website/website-model";

const products = [
  { id: "p1", name: "Alpha", description: "First product", price: 120, currency: "USD", imageUrl: "https://cdn.example/a.jpg", imageUrls: ["https://cdn.example/a.jpg"] },
  { id: "p2", name: "بيتا", description: "", price: 0, currency: "USD", imageUrl: null, imageUrls: [] },
  { id: "p3", name: "Gamma", description: "Third", price: 9.5, currency: "USD", imageUrl: "https://cdn.example/g1.jpg", imageUrls: ["https://cdn.example/g1.jpg", "https://cdn.example/g2.jpg"] },
];

const frames: WebsiteProductFrame[] = ["shelf", "catalog", "spotlight", "list", "tiles"];

function render(frame: WebsiteProductFrame, extra: { list?: typeof products; showPrice?: boolean; onSelect?: (id: string) => void } = {}) {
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

  it("marks cards as opening a dialog only when a click handler is wired", () => {
    assert.doesNotMatch(render("shelf"), /aria-haspopup/);
    assert.match(render("shelf", { onSelect: () => {} }), /aria-haspopup="dialog"/);
  });
});
