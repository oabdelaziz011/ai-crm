import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/602_restaurant_pos_customer_notifications.sql"), "utf8");

describe("migration 602 restaurant POS customer notifications", () => {
  it("notifies POS, website, and internal orders on the saved customer WhatsApp number", () => {
    assert.match(sql, /source_channel in \('pos', 'website', 'internal'\)/);
    assert.match(sql, /restaurant_order_notification_phone/);
    assert.match(sql, /recipientPhone/);
    assert.match(sql, /invalid_customer_phone/);
    assert.doesNotMatch(sql, /update public\.restaurant_order_customer_notifications/);
  });

  it("keeps social orders on the originating conversation", () => {
    assert.match(sql, /social:\(\[0-9a-f\]/);
    assert.match(sql, /cart_conversation_mismatch/);
    assert.match(sql, /v_note\.channel is distinct from v_order\.source_channel/);
  });
});
