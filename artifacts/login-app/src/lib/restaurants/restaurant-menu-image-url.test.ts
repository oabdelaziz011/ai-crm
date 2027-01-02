import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveRestaurantMenuStoredImageUrl } from "./restaurant-menu-save-food-images.ts";

describe("restaurant menu stored image urls", () => {
  it("serves an older localhost branding url from the current API origin", () => {
    const previous = process.env.VITE_API_SERVER_URL;
    process.env.VITE_API_SERVER_URL = "http://localhost:3012";
    try {
      assert.equal(
        resolveRestaurantMenuStoredImageUrl(
          "http://localhost:3001/api/storage/object/company-branding/company/product-gallery/soup.png",
        ),
        "http://localhost:3012/api/storage/object/company-branding/company/product-gallery/soup.png",
      );
    } finally {
      if (previous == null) delete process.env.VITE_API_SERVER_URL;
      else process.env.VITE_API_SERVER_URL = previous;
    }
  });

  it("keeps a non-storage image url unchanged", () => {
    assert.equal(resolveRestaurantMenuStoredImageUrl("https://cdn.example.com/soup.png"), "https://cdn.example.com/soup.png");
    assert.equal(resolveRestaurantMenuStoredImageUrl(""), null);
  });
});
