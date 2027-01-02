import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DeliveryTrackingEngine, shouldApplyDeliveryStatus } from "./delivery-tracking-engine.js";
import type { ChannelDeliveryEventRecord } from "../types.js";

function delivery(overrides: Partial<ChannelDeliveryEventRecord> = {}): ChannelDeliveryEventRecord {
  return {
    id: "delivery-1",
    company_id: "company-1",
    company_channel_id: "cc-wa-1",
    channel_key: "whatsapp",
    conversation_id: "conv-1",
    channel_session_id: "session-1",
    outbound_message_id: "msg-out-1",
    external_thread_id: "15551234567",
    external_message_id: "3EB07AF726119C1B19AEA0",
    delivery_status: "sent",
    attempt_count: 1,
    payload: {},
    provider_response: {},
    error_message: null,
    sent_at: "2026-12-31T22:49:06.422Z",
    delivered_at: null,
    read_at: null,
    failed_at: null,
    created_at: "2026-12-31T22:49:06.000Z",
    updated_at: "2026-12-31T22:49:06.423Z",
    ...overrides,
  };
}

describe("DeliveryTrackingEngine status synchronization", () => {
  it("advances sent to read and preserves the original sent timestamp", async () => {
    const row = delivery();
    const engine = new DeliveryTrackingEngine({
      createEvent: async () => row,
      findById: async () => row,
      findByExternalMessageId: async () => row,
      updateEvent: async (input) => {
        Object.assign(row, {
          delivery_status: input.deliveryStatus,
          sent_at: input.sentAt ?? row.sent_at,
          delivered_at: input.deliveredAt ?? row.delivered_at,
          read_at: input.readAt ?? row.read_at,
        });
        return row;
      },
    });

    const updated = await engine.applyStatusUpdate({
      deliveryEventId: row.id,
      status: "read",
      externalMessageId: row.external_message_id,
    });

    assert.equal(updated.delivery_status, "read");
    assert.equal(updated.sent_at, "2026-12-31T22:49:06.422Z");
    assert.ok(updated.read_at);
    assert.ok(updated.delivered_at);
  });

  it("does not downgrade read to delivered or sent", () => {
    assert.equal(shouldApplyDeliveryStatus("read", "delivered"), false);
    assert.equal(shouldApplyDeliveryStatus("read", "sent"), false);
    assert.equal(shouldApplyDeliveryStatus("delivered", "sent"), false);
    assert.equal(shouldApplyDeliveryStatus("sent", "delivered"), true);
    assert.equal(shouldApplyDeliveryStatus("delivered", "read"), true);
  });

  it("keeps the first read timestamp on duplicate read events", async () => {
    const row = delivery({
      delivery_status: "read",
      delivered_at: "2026-12-31T22:49:07.000Z",
      read_at: "2026-12-31T22:49:07.800Z",
    });
    const engine = new DeliveryTrackingEngine({
      createEvent: async () => row,
      findById: async () => row,
      findByExternalMessageId: async () => row,
      updateEvent: async (input) => {
        Object.assign(row, {
          delivery_status: input.deliveryStatus,
          sent_at: input.sentAt ?? row.sent_at,
          delivered_at: input.deliveredAt ?? row.delivered_at,
          read_at: input.readAt ?? row.read_at,
        });
        return row;
      },
    });

    const updated = await engine.applyStatusUpdate({
      deliveryEventId: row.id,
      status: "read",
      externalMessageId: row.external_message_id,
    });

    assert.equal(updated.delivery_status, "read");
    assert.equal(updated.read_at, "2026-12-31T22:49:07.800Z");
    assert.equal(updated.sent_at, "2026-12-31T22:49:06.422Z");
  });
});
