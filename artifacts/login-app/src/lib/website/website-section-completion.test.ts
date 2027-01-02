import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultWebsiteContent, defaultWebsiteSections } from "./website-model.ts";
import { websiteSectionComplete } from "./website-section-completion.ts";

const base = () => ({
  companyName: "ValueOR",
  headline: "",
  description: "",
  sections: defaultWebsiteSections(),
  content: defaultWebsiteContent(),
  serviceCount: 0,
  productCount: 0,
  restaurantItemCount: 0,
  galleryCount: 0,
  hoursCount: 0,
  locationLine: null,
  chatReady: false,
});

describe("website section completion", () => {
  it("marks only sections whose required content is present", () => {
    const ctx = base();
    assert.equal(websiteSectionComplete("header", ctx), true);
    assert.equal(websiteSectionComplete("section:about", ctx), false);
    assert.equal(websiteSectionComplete("section:gallery", ctx), false);
    ctx.description = "A short company story";
    ctx.galleryCount = 1;
    assert.equal(websiteSectionComplete("section:about", ctx), true);
    assert.equal(websiteSectionComplete("section:gallery", ctx), true);
  });

  it("does not require optional styling", () => {
    const ctx = base();
    ctx.content.appearance.backgroundId = "aurora-mesh";
    assert.equal(websiteSectionComplete("hero", ctx), true);
    assert.equal(websiteSectionComplete("section:video", ctx), false);
  });
});
