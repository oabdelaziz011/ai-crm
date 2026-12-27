import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { restaurantOrderNotificationText } from "./restaurant-order-notification-copy.js";
import { customerTemplatePurpose, processRestaurantOrderNotifications } from "./restaurant-order-notification-worker.js";

const claim = {
  id: "note-1",
  companyId: "company-1",
  orderId: "order-1",
  eventKey: "kitchen_preparing",
  channel: "whatsapp",
  language: "en",
  orderNumber: "R-1",
};

const recipient = {
  ok: true as const,
  companyId: "company-1",
  conversationId: "conversation-1",
  companyChannelId: "channel-1",
  channel: "whatsapp",
  externalThreadId: "thread-1",
  senderExternalId: "201000000000",
  lastInboundAt: new Date().toISOString(),
  language: "ar",
};

const enabled = { notificationsEnabled: async () => true, eventEnabled: async () => true };

describe("restaurant order notification worker", () => {
  it("sends one in-window conversation message and does not use a guest phone", async () => {
    const sent: string[] = [];
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(input.state);
      },
      sendConversation: async (input) => {
        sent.push(input.text);
        assert.equal(input.externalThreadId, "thread-1");
      },
      outboundAllowed: () => true,
    });
    assert.equal(result.sent, 1);
    assert.deepEqual(marks, ["processing", "processing", "sent"]);
    assert.equal(sent[0], restaurantOrderNotificationText("ar", "kitchen_preparing", "R-1"));
  });

  it("skips an unverified website identity and records the failure without sending", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, channel: "whatsapp" }],
      resolve: async () => ({ ok: false, reason: "unverified_identity" }),
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "unverified_identity" }]);
  });

  it("does not send WhatsApp freeform outside the 24 hour window without an approved template", async () => {
    let sends = 0;
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, eventKey: "order_ready" }],
      resolve: async () => ({ ...recipient, lastInboundAt: "2020-01-01T00:00:00.000Z" }),
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendConversation: async () => {
        sends += 1;
      },
      sendWhatsAppTemplate: async () => ({ sent: false, reason: "template_not_approved" }),
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, ["skipped:template_not_approved"]);
  });

  it("does not resend after an ambiguous provider failure", async () => {
    const marks: string[] = [];
    let sends = 0;
    const failed = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendConversation: async () => {
        sends += 1;
        throw new Error("provider_down");
      },
      outboundAllowed: () => true,
    });
    assert.equal(failed.blocked, 1);
    assert.equal(sends, 1);
    assert.deepEqual(marks, ["processing:provider_send_started", "blocked:provider_acceptance_unknown"]);

    const recovered = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, lastError: "provider_acceptance_unknown" }],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(recovered.blocked, 1);
    assert.equal(sends, 1);
  });

  it("skips Messenger replies after the platform window closes", async () => {
    let sends = 0;
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, channel: "messenger" }],
      resolve: async () => ({
        ...recipient,
        channel: "messenger",
        lastInboundAt: "2020-01-01T00:00:00.000Z",
      }),
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, ["skipped:policy_window_closed"]);
  });

  it("blocks local outbound and keeps the notification unsent", async () => {
    let sends = 0;
    const marks: string[] = [];
    await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(input.state);
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => false,
    });
    assert.equal(sends, 0);
    assert.deepEqual(marks, ["blocked"]);
  });

  it("skips a claimed notification when the company disables notifications before send", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    let checks = 0;
    const result = await processRestaurantOrderNotifications(5, {
      listPaymentReceiptRetries: async () => [],
      claim: async () => [claim],
      resolve: async () => recipient,
      notificationsEnabled: async () => {
        checks += 1;
        return checks === 1;
      },
      eventEnabled: async () => true,
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "notifications_disabled" }]);
  });

  it("records a WhatsApp template provider failure so it can retry", async () => {
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, eventKey: "order_confirmed" }],
      resolve: async () => ({ ...recipient, lastInboundAt: "2020-01-01T00:00:00.000Z" }),
      mark: async (input) => {
        marks.push(input.state);
      },
      sendConversation: async () => {
        throw new Error("freeform_should_not_run");
      },
      sendWhatsAppTemplate: async () => ({ sent: false, reason: "send_failed" }),
      outboundAllowed: () => true,
    });
    assert.equal(result.failed, 1);
    assert.deepEqual(marks, ["failed"]);
  });

  it("does not resend when a claimed row already has a provider message id", async () => {
    let sends = 0;
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, providerMessageId: "wamid-existing" }],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.providerMessageId ?? ""}`);
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.sent, 1);
    assert.deepEqual(marks, ["sent:wamid-existing"]);
  });

  it("retries a pending template instead of skipping it permanently", async () => {
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, eventKey: "order_confirmed" }],
      resolve: async () => ({ ...recipient, lastInboundAt: "2020-01-01T00:00:00.000Z" }),
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendConversation: async () => {
        throw new Error("freeform_should_not_run");
      },
      sendWhatsAppTemplate: async () => ({ sent: false, reason: "template_pending" }),
      outboundAllowed: () => true,
    });
    assert.equal(result.blocked, 1);
    assert.deepEqual(marks, ["blocked:template_pending"]);
  });

  it("does not mark a successful send as failed when the ledger update fails", async () => {
    const marks: string[] = [];
    let sends = 0;
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
        if (input.state === "sent" && !input.error) throw new Error("ledger_down");
        if (input.state === "processing" && input.error === "provider_accepted_pending_ledger") {
          throw new Error("ledger_down");
        }
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 1);
    assert.equal(result.sent, 1);
    assert.equal(result.failed, 0);
    assert.deepEqual(marks, [
      "processing:provider_send_started",
      "processing:provider_accepted_pending_ledger",
      "sent:",
      "sent:provider_accepted_ledger_unconfirmed",
    ]);
  });

  it("does not send when a claimed row already started a provider call", async () => {
    let sends = 0;
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, lastError: "provider_send_started" }],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.blocked, 1);
    assert.deepEqual(marks, ["blocked:provider_acceptance_unknown"]);
  });

  it("does not send an unmapped customer purpose", async () => {
    let sends = 0;
    const marks: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, eventKey: "not_a_real_event" }],
      resolve: async () => ({ ...recipient, lastInboundAt: "2020-01-01T00:00:00.000Z" }),
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendConversation: async () => {
        sends += 1;
      },
      sendWhatsAppTemplate: async (input) => {
        sends += 1;
        assert.equal(input.eventKey, "not_a_real_event");
        return { sent: false, reason: "unsupported_purpose" };
      },
      outboundAllowed: () => true,
    });
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, ["skipped:unsupported_purpose"]);
  });

  it("rejects a resolved recipient from another company", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [claim],
      resolve: async () => ({ ...recipient, companyId: "company-2" }),
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "company_mismatch" }]);
  });

  it("sends Evolution WhatsApp as freeform text and does not require a Meta template", async () => {
    const sent: string[] = [];
    let templates = 0;
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, eventKey: "order_ready" }],
      resolve: async () => ({ ...recipient, lastInboundAt: "2020-01-01T00:00:00.000Z" }),
      resolveProvider: async () => "evolution_api",
      mark: async () => undefined,
      sendConversation: async (input) => {
        sent.push(input.text);
      },
      sendWhatsAppTemplate: async () => {
        templates += 1;
        return { sent: false, reason: "template_not_approved" };
      },
      outboundAllowed: () => true,
    });
    assert.equal(result.sent, 1);
    assert.equal(templates, 0);
    assert.equal(sent.length, 1);
  });

  it("skips a queued customer event that was disabled before send", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    const result = await processRestaurantOrderNotifications(5, {
      listPaymentReceiptRetries: async () => [],
      claim: async () => [claim],
      resolve: async () => recipient,
      notificationsEnabled: async () => true,
      eventEnabled: async () => false,
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendConversation: async () => {
        sends += 1;
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "event_disabled" }]);
  });

  it("sends a POS customer template to the resolved order phone when no conversation exists", async () => {
    const phones: string[] = [];
    const result = await processRestaurantOrderNotifications(5, {
      ...enabled,
      listPaymentReceiptRetries: async () => [],
      claim: async () => [{ ...claim, eventKey: "delivery_started:trip" }],
      resolve: async () => ({
        ...recipient,
        conversationId: "",
        externalThreadId: "+201011404109",
        senderExternalId: "+201011404109",
        recipientPhone: "+201011404109",
        lastInboundAt: null,
      }),
      mark: async () => undefined,
      sendConversation: async () => {
        throw new Error("conversation send should not run");
      },
      sendWhatsAppTemplate: async (input) => {
        phones.push(String(input.recipientPhone ?? ""));
        assert.equal(input.conversationId, "");
        return { sent: true, messageId: "wamid.pos" };
      },
      outboundAllowed: () => true,
      resolveProvider: async () => "meta_cloud",
    });
    assert.equal(result.sent, 1);
    assert.deepEqual(phones, ["+201011404109"]);
  });

  it("maps payment confirmation to the payment template when no purpose is stored", () => {
    assert.equal(customerTemplatePurpose("payment_confirmed", null), "restaurant_customer_payment_confirmed");
    assert.equal(customerTemplatePurpose("order_ready", null), "restaurant_customer_pickup_ready");
    assert.equal(customerTemplatePurpose("delivery_delivered:order", ""), "restaurant_customer_delivery_update");
  });

  it("localizes Arabic, English, and German order updates", () => {
    assert.match(restaurantOrderNotificationText("ar", "delivery_started:abc", "R-9"), /R-9/);
    assert.match(restaurantOrderNotificationText("en", "order_cancelled", "R-9"), /cancelled/);
    assert.match(restaurantOrderNotificationText("de", "order_ready", "R-9"), /bereit/);
  });
});
