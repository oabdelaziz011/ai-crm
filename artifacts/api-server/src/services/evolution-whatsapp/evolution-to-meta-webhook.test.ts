import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildMetaShapedWhatsAppStatusWebhook,
  buildMetaShapedWhatsAppWebhook,
  parseEvolutionDeliveryStatuses,
  parseEvolutionInboundMessages,
} from "./evolution-to-meta-webhook.js";

describe("parseEvolutionInboundMessages", () => {
  it("keeps normal inbound messages", () => {
    const out = parseEvolutionInboundMessages({
      event: "messages.upsert",
      data: {
        key: { remoteJid: "201000000001@s.whatsapp.net", fromMe: false, id: "ABC" },
        message: { conversation: "hello" },
        messageTimestamp: 1700000000,
      },
    });
    assert.equal(out.length, 1);
    assert.equal(out[0]?.from, "201000000001");
    assert.equal(out[0]?.text, "hello");
  });

  it("skips fromMe to other contacts", () => {
    const out = parseEvolutionInboundMessages(
      {
        event: "messages.upsert",
        data: {
          key: { remoteJid: "201000000002@s.whatsapp.net", fromMe: true, id: "OUT" },
          message: { conversation: "sent by me" },
          messageTimestamp: 1700000000,
        },
      },
      { ownerPhoneDigits: "201011404109" },
    );
    assert.equal(out.length, 0);
  });

  it("keeps fromMe self-chat when owner phone matches", () => {
    const out = parseEvolutionInboundMessages(
      {
        event: "messages.upsert",
        data: {
          key: { remoteJid: "201011404109@s.whatsapp.net", fromMe: true, id: "SELF" },
          message: { conversation: "testing myself" },
          messageTimestamp: 1700000000,
        },
      },
      { ownerPhoneDigits: "201011404109" },
    );
    assert.equal(out.length, 1);
    assert.equal(out[0]?.from, "201011404109");
    assert.equal(out[0]?.fromMe, true);
    assert.equal(out[0]?.text, "testing myself");
  });

  it("skips fromMe echoes when owner phone is unknown (prevents inbound loops)", () => {
    const out = parseEvolutionInboundMessages({
      event: "messages.upsert",
      data: {
        key: { remoteJid: "201000000099@s.whatsapp.net", fromMe: true, id: "ECHO" },
        message: { conversation: "outbound echo" },
        messageTimestamp: 1700000000,
      },
    });
    assert.equal(out.length, 0);
  });

  it("skips fromMe when owner phone is set but remote jid differs", () => {
    const out = parseEvolutionInboundMessages(
      {
        event: "messages.upsert",
        data: {
          key: { remoteJid: "201099999999@s.whatsapp.net", fromMe: true, id: "LOOP" },
          message: { conversation: "should not ingest" },
          messageTimestamp: 1700000000,
        },
      },
      { ownerPhoneDigits: "201011404109" },
    );
    assert.equal(out.length, 0);
  });

  it("ignores SEND_MESSAGE events entirely", () => {
    const out = parseEvolutionInboundMessages({
      event: "send.message",
      data: {
        key: { remoteJid: "201000000001@s.whatsapp.net", fromMe: false, id: "SEND" },
        message: { conversation: "should not ingest" },
        messageTimestamp: 1700000000,
      },
    });
    assert.equal(out.length, 0);
  });

  it("keeps a location pin as coordinates", () => {
    const out = parseEvolutionInboundMessages({
      event: "messages.upsert",
      data: {
        key: { remoteJid: "201000000001@s.whatsapp.net", fromMe: false, id: "LOC" },
        message: { locationMessage: { degreesLatitude: 30.05, degreesLongitude: 31.23, address: "12 Tahrir St" } },
        messageTimestamp: 1700000000,
      },
    });
    assert.equal(out.length, 1);
    assert.equal(out[0]?.latitude, 30.05);
    assert.equal(out[0]?.longitude, 31.23);
    assert.match(out[0]?.text ?? "", /30\.05, 31\.23/);
    const payload = buildMetaShapedWhatsAppWebhook({
      message: out[0]!,
      phoneNumberId: "evolution:201000000001",
    });
    const message = (
      payload.entry as Array<{ changes: Array<{ value: { messages: Array<Record<string, unknown>> } }> }>
    )[0]?.changes[0]?.value.messages[0];
    assert.equal(message?.type, "location");
    assert.deepEqual(message?.location, { latitude: 30.05, longitude: 31.23, address: "12 Tahrir St" });
  });

  it("reads a live location pin separately from a phone number or address text", () => {
    const out = parseEvolutionInboundMessages({
      event: "messages.upsert",
      data: {
        key: { remoteJid: "201011404109@s.whatsapp.net", fromMe: false, id: "LIVE" },
        message: {
          liveLocationMessage: {
            degreesLatitude: 30.037214279174805,
            degreesLongitude: 31.346052169799805,
            caption: "Nasr City",
          },
        },
        messageTimestamp: 1700000000,
      },
    });
    assert.equal(out.length, 1);
    assert.equal(out[0]?.from, "201011404109");
    assert.equal(out[0]?.liveLocation, true);
    assert.equal(out[0]?.latitude, 30.037214279174805);
    assert.equal(out[0]?.longitude, 31.346052169799805);
    assert.equal(out[0]?.text.includes("201011404109"), false);
  });

  it("drops a location payload whose coordinates are out of range", () => {
    const out = parseEvolutionInboundMessages({
      event: "messages.upsert",
      data: {
        key: { remoteJid: "201000000001@s.whatsapp.net", fromMe: false, id: "BAD" },
        message: { locationMessage: { degreesLatitude: 120, degreesLongitude: 31.23 } },
        messageTimestamp: 1700000000,
      },
    });
    assert.equal(out.length, 0);
  });

  it("ignores group JIDs", () => {
    const out = parseEvolutionInboundMessages({
      event: "messages.upsert",
      data: {
        key: { remoteJid: "120363@g.us", fromMe: false, id: "G1" },
        message: { conversation: "group" },
        messageTimestamp: 1700000000,
      },
    });
    assert.equal(out.length, 0);
  });
});

describe("parseEvolutionDeliveryStatuses", () => {
  it("maps Evolution READ receipts from keyId", () => {
    const out = parseEvolutionDeliveryStatuses({
      event: "messages.update",
      data: {
        keyId: "3EB07AF726119C1B19AEA0",
        remoteJid: "123456789012345@lid",
        fromMe: true,
        status: "READ",
      },
    });
    assert.equal(out.length, 1);
    assert.equal(out[0]?.messageId, "3EB07AF726119C1B19AEA0");
    assert.equal(out[0]?.status, "read");
  });

  it("maps DELIVERY_ACK and SERVER_ACK", () => {
    assert.equal(
      parseEvolutionDeliveryStatuses({
        event: "MESSAGES_UPDATE",
        data: { key: { id: "OUT1", fromMe: true }, status: "DELIVERY_ACK" },
      })[0]?.status,
      "delivered",
    );
    assert.equal(
      parseEvolutionDeliveryStatuses({
        event: "messages.update",
        data: { keyId: "OUT2", fromMe: true, status: "SERVER_ACK" },
      })[0]?.status,
      "sent",
    );
  });

  it("ignores inbound customer receipts and non-update events", () => {
    assert.equal(
      parseEvolutionDeliveryStatuses({
        event: "messages.update",
        data: { keyId: "IN1", fromMe: false, status: "READ" },
      }).length,
      0,
    );
    assert.equal(
      parseEvolutionDeliveryStatuses({
        event: "messages.upsert",
        data: { keyId: "OUT3", fromMe: true, status: "READ" },
      }).length,
      0,
    );
  });

  it("builds a Meta-shaped status payload the WhatsApp parser can route", () => {
    const payload = buildMetaShapedWhatsAppStatusWebhook({
      status: {
        messageId: "3EB07AF726119C1B19AEA0",
        status: "read",
        timestamp: "1798757347",
        recipientId: "123456789012345",
      },
      phoneNumberId: "evolution:201000000000",
    });
    const statuses = (
      payload.entry as Array<{ changes: Array<{ value: { statuses: Array<{ id: string; status: string }> } }> }>
    )[0]?.changes[0]?.value.statuses;
    assert.equal(statuses?.[0]?.id, "3EB07AF726119C1B19AEA0");
    assert.equal(statuses?.[0]?.status, "read");
  });
});


