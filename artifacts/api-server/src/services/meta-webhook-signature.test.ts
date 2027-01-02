import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  collectMetaWebhookAppSecrets,
  verifyMetaWebhookSignatureAgainstSecrets,
} from "./meta-webhook-signature.js";

describe("meta webhook signature fallbacks", () => {
  it("deduplicates configured secrets", () => {
    assert.deepEqual(
      collectMetaWebhookAppSecrets("ig-secret", ["ig-secret", " fb-secret ", "", null]),
      ["ig-secret", "fb-secret"],
    );
  });

  it("accepts a payload signed with a fallback Facebook app secret", async () => {
    const valid = await verifyMetaWebhookSignatureAgainstSecrets({
      signatureHeader: "sha256=abc",
      rawBody: "{}",
      secrets: ["ig-secret", "fb-secret"],
      requireSecret: true,
      verify: async ({ appSecret }) => appSecret === "fb-secret",
    });
    assert.equal(valid, true);
  });

  it("rejects production payloads that match none of the configured secrets", async () => {
    const valid = await verifyMetaWebhookSignatureAgainstSecrets({
      signatureHeader: "sha256=abc",
      rawBody: "{}",
      secrets: ["ig-secret", "fb-secret"],
      requireSecret: true,
      verify: async () => false,
    });
    assert.equal(valid, false);
  });
});
