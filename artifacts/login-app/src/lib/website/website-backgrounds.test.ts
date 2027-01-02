import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WEBSITE_BACKGROUND_CATEGORIES, WEBSITE_BACKGROUNDS, websiteBackgroundById, websitePageBackground, websiteReadableColor } from "./website-backgrounds.ts";

describe("website backgrounds", () => {
  it("covers each category with a modern template", () => {
    for (const category of WEBSITE_BACKGROUND_CATEGORIES) {
      assert.equal(WEBSITE_BACKGROUNDS.some((item) => item.category === category), true);
    }
    assert.equal(websiteBackgroundById("classic-marble"), null);
    const style = websitePageBackground({ backgroundId: "aurora-mesh", background: "#0f172a" });
    assert.match(style.background ?? "", /radial-gradient/);
    assert.match(style.background ?? "", /#0f172a/);
    assert.equal(style.backgroundImage, undefined);
    assert.equal(websiteReadableColor("#0f172a", "aurora-mesh"), "#f8fafc");
    assert.equal(websiteReadableColor("#0f172a", "paper-grid"), "#0f172a");
  });
});
