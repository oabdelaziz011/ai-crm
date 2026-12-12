import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  findLeadSourceForChannel,
  leadSourceSlugForChannel,
  missingDefaultLeadSources,
} from "./default-lead-sources.js";

describe("default lead sources", () => {
  it("adds Instagram and WhatsApp when an existing company is missing them", () => {
    const missing = missingDefaultLeadSources([
      { slug: "website", name: "Website" },
      { slug: "referral", name: "Referral" },
      { slug: "email", name: "Email" },
      { slug: "phone", name: "Phone" },
    ]);
    assert.deepEqual(
      missing.map((source) => source.slug),
      ["whatsapp", "instagram", "messenger", "facebook"],
    );
  });

  it("maps WhatsApp and Instagram channels onto their source slugs", () => {
    assert.equal(leadSourceSlugForChannel("whatsapp"), "whatsapp");
    assert.equal(leadSourceSlugForChannel("Instagram"), "instagram");
    assert.equal(leadSourceSlugForChannel("messenger"), "messenger");
    assert.equal(leadSourceSlugForChannel("web"), "website");
  });

  it("selects the active source that matches the conversation channel", () => {
    const sources = [
      { id: "wa", slug: "whatsapp", channelType: "whatsapp", isActive: true },
      { id: "ig", slug: "instagram", channelType: "instagram", isActive: true },
      { id: "old", slug: "instagram", channelType: "instagram", isActive: false },
    ];
    assert.equal(findLeadSourceForChannel(sources, "instagram")?.id, "ig");
    assert.equal(findLeadSourceForChannel(sources, "whatsapp")?.id, "wa");
  });
});
