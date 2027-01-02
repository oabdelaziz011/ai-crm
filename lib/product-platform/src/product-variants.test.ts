import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  catalogTypeSupportsVariants,
  normalizeProductVariants,
  productVariantSelectionReady,
  sizesForColor,
} from "./product-variants.ts";

describe("product variants", () => {
  it("keeps named colors and sizes and drops unknown combinations", () => {
    const variants = normalizeProductVariants({
      colors: [
        { id: "black", name: "أسود", hex: "#111111", imageUrl: "https://cdn.example/black.jpg" },
        { id: "bad", name: "", hex: "red" },
      ],
      sizes: [{ id: "42", name: "42" }, { name: "43" }],
      combinations: [
        { colorId: "black", sizeId: "42" },
        { colorId: "missing", sizeId: "42" },
      ],
    });
    assert.equal(variants.colors.length, 1);
    assert.equal(variants.colors[0]?.imageUrl, "https://cdn.example/black.jpg");
    assert.equal(variants.sizes.length, 2);
    assert.deepEqual(variants.combinations, [{ colorId: "black", sizeId: "42" }]);
    assert.deepEqual(sizesForColor(variants, "black").map((size) => size.id), ["42"]);
    assert.equal(productVariantSelectionReady(variants, "black", "42"), true);
    assert.equal(productVariantSelectionReady(variants, "black", "43"), false);
    assert.equal(catalogTypeSupportsVariants("product"), true);
    assert.equal(catalogTypeSupportsVariants("service"), false);
    assert.equal(catalogTypeSupportsVariants("subscription"), false);
  });
});
