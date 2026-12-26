import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { processRestaurantDriverNotifications } from "./restaurant-driver-notification-worker.js";

const claim = {
  id: "note-1",
  companyId: "company-1",
  orderId: "order-1",
  assignmentId: "assignment-1",
  driverId: "driver-1",
  eventKey: "driver_assigned",
  language: "en",
};

const recipient = {
  ok: true as const,
  companyId: "company-1",
  driverId: "driver-1",
  driverPhone: "+201001234567",
  purpose: "restaurant_driver_assigned",
  language: "en",
  orderNumber: "R-1",
  branchName: "Nasr City",
  pickupAddress: "12 Abbas",
  deliveryAddress: "8 Makram",
  customerContact: "+201009998887",
  orderSummary: "2x Grill",
  deliveryInstructions: "Call on arrival",
};

describe("restaurant driver notification worker", () => {
  it("sends the assigned driver an approved template and does not include payment totals", async () => {
    const sent: Array<{ phone: string; purpose: string; params: Record<string, string> }> = [];
    const marks: string[] = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(input.state);
      },
      sendTemplate: async (input) => {
        sent.push({ phone: input.driverPhone, purpose: input.purpose, params: input.params });
        return { sent: true, messageId: "wamid-1" };
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(result.sent, 1);
    assert.equal(sent[0]?.phone, "+201001234567");
    assert.equal(sent[0]?.purpose, "restaurant_driver_assigned");
    assert.equal(sent[0]?.params.orderNumber, "R-1");
    assert.equal(sent[0]?.params.pickupAddress, "12 Abbas");
    assert.equal("totalAmount" in (sent[0]?.params ?? {}), false);
    assert.deepEqual(marks, ["processing", "sent"]);
  });

  it("skips a missing or invalid driver WhatsApp contact without sending", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => ({ ok: false, reason: "invalid_driver_whatsapp" }),
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendTemplate: async () => {
        sends += 1;
        return { sent: true };
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "invalid_driver_whatsapp" }]);
  });

  it("does not resend a driver notification that already has a provider message id", async () => {
    let sends = 0;
    const marks: string[] = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [{ ...claim, providerMessageId: "wamid-driver" }],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.providerMessageId ?? ""}`);
      },
      sendTemplate: async () => {
        sends += 1;
        return { sent: true, messageId: "wamid-new" };
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.sent, 1);
    assert.deepEqual(marks, ["sent:wamid-driver"]);
  });

  it("retries a pending driver template instead of skipping it", async () => {
    const marks: string[] = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendTemplate: async () => ({ sent: false, reason: "template_pending" }),
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(result.blocked, 1);
    assert.deepEqual(marks, ["blocked:template_pending"]);
  });

  it("skips when the approved template is missing", async () => {
    const marks: string[] = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendTemplate: async () => ({ sent: false, reason: "template_not_approved" }),
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, ["skipped:template_not_approved"]);
  });

  it("does not resend a driver message after an ambiguous provider failure", async () => {
    const marks: string[] = [];
    let sends = 0;
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
      },
      sendTemplate: async () => {
        sends += 1;
        throw new Error("provider_down");
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(result.blocked, 1);
    assert.equal(sends, 1);
    assert.deepEqual(marks, ["blocked:provider_acceptance_unknown"]);
  });

  it("does not mark a successful driver send as failed when the ledger update fails", async () => {
    const marks: string[] = [];
    let sends = 0;
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(`${input.state}:${input.error ?? ""}`);
        if (input.state === "sent" && !input.error) throw new Error("ledger_down");
        if (input.state === "processing" && input.error === "provider_accepted_pending_ledger") {
          throw new Error("ledger_down");
        }
      },
      sendTemplate: async () => {
        sends += 1;
        return { sent: true, messageId: "wamid-driver-1" };
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(sends, 1);
    assert.equal(result.sent, 1);
    assert.equal(result.failed, 0);
    assert.deepEqual(marks, [
      "processing:provider_accepted_pending_ledger",
      "sent:",
      "sent:provider_accepted_ledger_unconfirmed",
    ]);
  });

  it("does not send a driver notification when provider acceptance is unknown", async () => {
    let sends = 0;
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [{ ...claim, lastError: "provider_send_started" }],
      resolve: async () => recipient,
      mark: async () => undefined,
      sendTemplate: async () => {
        sends += 1;
        return { sent: true, messageId: "wamid-dup" };
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.blocked, 1);
  });

  it("blocks local outbound before any WhatsApp template is sent", async () => {
    let sends = 0;
    const marks: string[] = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => recipient,
      mark: async (input) => {
        marks.push(input.state);
      },
      sendTemplate: async () => {
        sends += 1;
        return { sent: true };
      },
      outboundAllowed: () => false,
      notificationsEnabled: async () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.blocked, 1);
    assert.deepEqual(marks, ["blocked"]);
  });

  it("sends a delivery-completed driver event when the lifecycle supports it", async () => {
    const sent: string[] = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [{ ...claim, eventKey: "delivery_completed" }],
      resolve: async () => ({ ...recipient, purpose: "restaurant_driver_delivery_completed" }),
      mark: async () => undefined,
      sendTemplate: async (input) => {
        sent.push(input.purpose);
        return { sent: true, messageId: "wamid-2" };
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(result.sent, 1);
    assert.deepEqual(sent, ["restaurant_driver_delivery_completed"]);
  });

  it("rejects a resolved driver from another company", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => ({ ...recipient, companyId: "company-2" }),
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendTemplate: async () => {
        sends += 1;
        return { sent: true };
      },
      outboundAllowed: () => true,
      notificationsEnabled: async () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "company_mismatch" }]);
  });

  it("skips a claimed driver notification when the company disables driver notifications", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [claim],
      resolve: async () => recipient,
      notificationsEnabled: async () => false,
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendTemplate: async () => {
        sends += 1;
        return { sent: true };
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "notifications_disabled" }]);
  });

  it("does not send a driver template when a required pickup field is missing", async () => {
    let sends = 0;
    const marks: Array<{ state: string; error?: string | null }> = [];
    const result = await processRestaurantDriverNotifications(5, {
      claim: async () => [{ ...claim, eventKey: "order_ready_for_pickup" }],
      resolve: async () => ({ ...recipient, purpose: "restaurant_driver_ready_for_pickup", pickupAddress: "" }),
      notificationsEnabled: async () => true,
      mark: async (input) => {
        marks.push({ state: input.state, error: input.error });
      },
      sendTemplate: async () => {
        sends += 1;
        return { sent: true };
      },
      outboundAllowed: () => true,
    });
    assert.equal(sends, 0);
    assert.equal(result.skipped, 1);
    assert.deepEqual(marks, [{ state: "skipped", error: "missing_template_params" }]);
  });
});
