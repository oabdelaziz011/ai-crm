import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertDeliveryWorkerDispatchExamplesValid,
  buildDeliveryWorkerDispatchMetaCreatePayload,
  DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS,
  getDeliveryWorkerDispatchExampleValues,
} from "./whatsapp-dispatch-template-payload";
import {
  WHATSAPP_PURPOSE_TEMPLATE_SPECS,
  WHATSAPP_MESSAGE_PURPOSES,
} from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import { WhatsAppTemplateMetaClientError } from "./whatsapp-template-meta-client";

/** Snapshot of non-dispatch transactional specs — must remain unchanged by this hotfix. */
const PROTECTED_META_NAMES = [
  "valueor_order_confirmed",
  "valueor_order_delivered",
  "valueor_order_out_for_delivery",
  "valueor_order_processing",
  "valueor_order_cancelled",
  "valueor_order_pending_approval",
  "valueor_delivery_worker_cancellation",
  "hello_world",
] as const;

describe("whatsapp-dispatch-template-payload", () => {
  it("validates five-variable order and fictional E.164 customerPhone example", () => {
    const examples = getDeliveryWorkerDispatchExampleValues();
    assert.equal(examples.length, 5);
    assert.deepEqual(
      [...DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS],
      WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch.variableKeys,
    );
    assert.match(examples[3]!, /^\+[1-9]\d{7,14}$/);
    assert.doesNotMatch(examples[3]!, /x{3,}/i);
    assertDeliveryWorkerDispatchExamplesValid(examples);
  });

  it("rejects masked or invalid customerPhone sample values", () => {
    const base = getDeliveryWorkerDispatchExampleValues();
    assert.throws(
      () =>
        assertDeliveryWorkerDispatchExamplesValid([
          base[0]!,
          base[1]!,
          base[2]!,
          "+2010xxxxxxx",
          base[4]!,
        ]),
      (err: unknown) =>
        err instanceof WhatsAppTemplateMetaClientError &&
        err.code === "template_payload_invalid",
    );
    assert.throws(
      () =>
        assertDeliveryWorkerDispatchExamplesValid([
          base[0]!,
          base[1]!,
          base[2]!,
          "01001234567",
          base[4]!,
        ]),
      (err: unknown) =>
        err instanceof WhatsAppTemplateMetaClientError &&
        err.code === "template_payload_invalid",
    );
  });

  it("builds Meta create payload with BODY example body_text nested array", () => {
    const payload = buildDeliveryWorkerDispatchMetaCreatePayload();
    assert.equal(payload.name, "valueor_delivery_worker_dispatch");
    assert.equal(payload.language, "en_US");
    assert.equal(payload.category, "UTILITY");
    assert.equal(payload.components.length, 1);
    assert.equal(payload.components[0]!.type, "BODY");
    assert.equal(payload.components[0]!.example.body_text[0]!.length, 5);
    assert.equal(
      payload.components[0]!.example.body_text[0]![3],
      WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch.examples.customerPhone,
    );
  });

  it("leaves the other seven transactional + hello_world specs structurally intact", () => {
    for (const name of PROTECTED_META_NAMES) {
      const spec = Object.values(WHATSAPP_PURPOSE_TEMPLATE_SPECS).find(
        (s) => s.recommendedMetaName === name,
      );
      assert.ok(spec, `missing spec for ${name}`);
      assert.ok(spec.body.length > 0);
      assert.ok(["UTILITY", "MARKETING", "AUTHENTICATION"].includes(spec.category) || name === "hello_world");
    }
    assert.ok(WHATSAPP_MESSAGE_PURPOSES.includes("delivery_worker_dispatch"));
    // Dispatch is the only catalog field this hotfix may touch (sample phone).
    assert.equal(
      WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch.examples.customerPhone,
      "+201001234567",
    );
  });
});
