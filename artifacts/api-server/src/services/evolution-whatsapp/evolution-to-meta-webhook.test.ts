import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseEvolutionInboundMessages } from "./evolution-to-meta-webhook.js";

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


