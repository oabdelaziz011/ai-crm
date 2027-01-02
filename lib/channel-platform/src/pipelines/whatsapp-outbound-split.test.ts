import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { splitWhatsAppOutboundText, WHATSAPP_TEXT_LIMIT } from "./whatsapp-outbound-split.js";

describe("WhatsApp outbound split", () => {
  it("keeps a short reply as one message", () => {
    assert.deepEqual(splitWhatsAppOutboundText("المنيو جاهز"), ["المنيو جاهز"]);
  });

  it("splits a long menu into numbered consecutive parts without dropping text", () => {
    const lines = Array.from({ length: 220 }, (_, index) => `- Dish ${index + 1} — 10.00 EGP\n  Available`);
    const source = ["Published menu", ...lines].join("\n");
    assert.ok(source.length > WHATSAPP_TEXT_LIMIT);
    const parts = splitWhatsAppOutboundText(source);
    assert.ok(parts.length > 1);
    for (const [index, part] of parts.entries()) {
      assert.ok(part.length <= WHATSAPP_TEXT_LIMIT);
      assert.match(part, new RegExp(`^Part ${index + 1}/${parts.length}`));
    }
    const restored = parts.map((part) => part.replace(/^Part \d+\/\d+\n/, "")).join("\n");
    for (let index = 1; index <= 220; index += 1) {
      assert.match(restored, new RegExp(`Dish ${index}\\b`));
    }
  });

  it("sends already numbered menu parts as consecutive messages", () => {
    const parts = splitWhatsAppOutboundText("الجزء 1 من 2\nالمنيو أ\n\nالجزء 2 من 2\nالمنيو ب");
    assert.deepEqual(parts, ["الجزء 1 من 2\nالمنيو أ", "الجزء 2 من 2\nالمنيو ب"]);
  });
});
