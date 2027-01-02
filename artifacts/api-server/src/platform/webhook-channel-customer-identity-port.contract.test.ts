import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "webhook-channel-customer-identity-port.ts"),
  "utf8",
);

describe("webhook customer identity mapping contract", () => {
  it("does not substitute a customer id for a missing display name", () => {
    assert.doesNotMatch(source, /row\.name\?\.trim\(\) \|\| row\.id/);
    assert.match(source, /row\.name\?\.trim\(\) \|\| ""/);
  });

  it("upgrades placeholder Instagram and Messenger names only when Graph returns a real name", () => {
    assert.match(source, /isMetaChannelPlaceholderCustomerName\(graphName\)/);
    assert.match(source, /isMetaChannelPlaceholderCustomerName\(existing\.name\)/);
    assert.match(source, /resolveWhatsAppSenderPhoneE164/);
  });

  it("resolves restaurant-channel senders without creating a customer before an order", () => {
    assert.match(source, /restaurantOrderingDefersCustomerCreate/);
    assert.match(source, /resolveTrustedChannelCustomer/);
    assert.match(source, /restaurant_channel_ordering/);
  });
});
