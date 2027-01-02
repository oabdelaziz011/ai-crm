import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { channelReplyTokenLimit } from "./channel-reply-token-limit.js";

describe("channel reply token limit", () => {
  it("keeps ordinary WhatsApp replies on the short channel cap", () => {
    assert.equal(channelReplyTokenLimit(4096, "المطعم مفتوح دلوقتي؟"), 400);
    assert.equal(channelReplyTokenLimit(4096, "إيه الخدمات اللي عندكم؟"), 400);
  });

  it("lets a restaurant menu browse use the published employee limit", () => {
    assert.equal(channelReplyTokenLimit(4096, "ممكن أشوف المنيو؟"), 4096);
    assert.equal(channelReplyTokenLimit(4096, "عايز اطلب اوردر"), 4096);
    assert.equal(channelReplyTokenLimit(4096, "عايز أشوف البرجر"), 4096);
    assert.equal(channelReplyTokenLimit(4096, "وريني قسم البرجر"), 4096);
  });

  it("lets a menu photo request use the published employee limit so the text menu can follow", () => {
    assert.equal(channelReplyTokenLimit(4096, "ابعت صورة المنيو"), 4096);
  });

  it("lets an Arabic size order use the published employee limit", () => {
    assert.equal(channelReplyTokenLimit(4096, "واحد تربل و واحد دبل و اكسترا جبنه"), 4096);
  });

  it("lets a sizes and add-ons question use the published employee limit", () => {
    assert.equal(channelReplyTokenLimit(4096, "إيه أحجام Validation Burger والإضافات؟"), 4096);
  });
});
