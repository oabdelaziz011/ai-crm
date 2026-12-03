/**
 * Direct Meta outbound bypass — production hard-block + active-provider lifecycle gate.
 * No Meta Graph calls — pure allow/deny + payload + active_provider assertions.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertWhatsAppDirectOutboundBypassActiveProvider,
  assertWhatsAppDirectOutboundBypassPayload,
  isWhatsAppDirectOutboundBypassAllowed,
  sendWhatsAppDirectOutboundBypass,
  WHATSAPP_DIRECT_OUTBOUND_BYPASS_PAYLOAD,
} from "./whatsapp-direct-outbound-bypass.js";

describe("WhatsApp direct outbound bypass", () => {
  it("production cannot enable bypass even when flag is true", () => {
    assert.equal(
      isWhatsAppDirectOutboundBypassAllowed({
        WHATSAPP_DIRECT_OUTBOUND_BYPASS: "true",
        NODE_ENV: "production",
      }),
      false,
    );
    assert.equal(
      isWhatsAppDirectOutboundBypassAllowed({
        WHATSAPP_DIRECT_OUTBOUND_BYPASS: "true",
        NODE_ENV: "development",
        VALUEOR_ENV: "production",
      }),
      false,
    );
  });

  it("flag unset disables bypass in any env", () => {
    assert.equal(
      isWhatsAppDirectOutboundBypassAllowed({
        NODE_ENV: "development",
      }),
      false,
    );
  });

  it("non-production + flag allows env gate (still requires active_provider=meta_cloud)", () => {
    assert.equal(
      isWhatsAppDirectOutboundBypassAllowed({
        WHATSAPP_DIRECT_OUTBOUND_BYPASS: "true",
        NODE_ENV: "development",
      }),
      true,
    );
  });

  it("bypass payload requires canonical E.164 to", () => {
    assert.doesNotThrow(() =>
      assertWhatsAppDirectOutboundBypassPayload(WHATSAPP_DIRECT_OUTBOUND_BYPASS_PAYLOAD),
    );
    assert.match(WHATSAPP_DIRECT_OUTBOUND_BYPASS_PAYLOAD.to, /^\+/);
    assert.throws(
      () =>
        assertWhatsAppDirectOutboundBypassPayload({
          ...WHATSAPP_DIRECT_OUTBOUND_BYPASS_PAYLOAD,
          to: "01023169075",
        }),
      /E\.164/i,
    );
  });

  it("refuses when active_provider is none — no Meta invent", () => {
    assert.throws(
      () => assertWhatsAppDirectOutboundBypassActiveProvider("none"),
      /not meta_cloud|refused/i,
    );
  });

  it("refuses when active_provider is evolution_api — no dual/fallback dispatch", () => {
    assert.throws(
      () => assertWhatsAppDirectOutboundBypassActiveProvider("evolution_api"),
      /not meta_cloud|refused/i,
    );
  });

  it("allows only when active_provider is meta_cloud", () => {
    assert.doesNotThrow(() => assertWhatsAppDirectOutboundBypassActiveProvider("meta_cloud"));
  });

  it("sendWhatsAppDirectOutboundBypass never reaches Graph when active is none", async () => {
    const previous = process.env.WHATSAPP_DIRECT_OUTBOUND_BYPASS;
    const previousNode = process.env.NODE_ENV;
    process.env.WHATSAPP_DIRECT_OUTBOUND_BYPASS = "true";
    process.env.NODE_ENV = "development";
    try {
      await assert.rejects(
        () =>
          sendWhatsAppDirectOutboundBypass({
            companyId: "d0000010-0001-4001-8001-000000000002",
            companyChannelConfiguration: {},
            credentialsLoader: {
              async loadByCompanyId() {
                throw new Error("credentials loader must not run when active_provider is none");
              },
            },
            resolveActiveProvider: async () => "none",
          }),
        /not meta_cloud|refused/i,
      );
    } finally {
      if (previous === undefined) delete process.env.WHATSAPP_DIRECT_OUTBOUND_BYPASS;
      else process.env.WHATSAPP_DIRECT_OUTBOUND_BYPASS = previous;
      if (previousNode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNode;
    }
  });
});
