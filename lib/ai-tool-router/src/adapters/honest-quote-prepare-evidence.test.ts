import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { extractSalesEvidenceFromConversation } from "@workspace/lead-platform";
import { buildHonestQuotePrepareTexts } from "./supabase-quote-agent-ports.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("honest quote prepare evidence", () => {
  it("buildHonestQuotePrepareTexts keeps only non-empty customer texts", () => {
    assert.deepEqual(
      buildHonestQuotePrepareTexts(["", "  عرض سعر للكرسي  ", "عايز اشتري", null as unknown as string]),
      ["عرض سعر للكرسي", "عايز اشتري"],
    );
  });

  it("real quote ask yields buying intent; price-only ask does not", () => {
    const quote = extractSalesEvidenceFromConversation(["ابعتلي عرض سعر للكرسي", "رقمي 01012345678"]);
    assert.equal(quote.explicitBuyingIntent, true);
    assert.equal(quote.contactAvailable, true);

    const priceOnly = extractSalesEvidenceFromConversation(["بكام الكرسي؟"]);
    assert.equal(priceOnly.explicitBuyingIntent ?? false, false);
  });

  it("prepareLeadForQuoteDraft source never seeds synthetic buy phrases", () => {
    const source = readFileSync(join(here, "supabase-quote-agent-ports.ts"), "utf8");
    assert.equal(source.includes('"عايز اشتري"'), false);
    assert.equal(source.includes('"I want to buy"'), false);
    assert.equal(source.includes('"send me a quote"'), false);
    assert.match(source, /buildHonestQuotePrepareTexts|loadIncomingConversationTexts/);
    assert.match(source, /conversation_messages/);
  });
});
