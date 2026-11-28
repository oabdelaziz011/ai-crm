import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertDeliveryWorkerDispatchExamplesValid,
  buildDeliveryWorkerDispatchMetaCreatePayload,
  DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS,
  getDeliveryWorkerDispatchExampleValues,
  whatsAppTemplateBodyEndsWithVariable,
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
    const body = payload.components[0]!.text;
    assert.match(body, /\{\{1\}\}/);
    assert.match(body, /\{\{5\}\}/);
    assert.doesNotMatch(body, /\{\{\d+\}\}[\s.!?…,;:]*$/u);
    assert.match(body, /Please proceed with this delivery\.?$/);
  });

  it("rejects bodies that end with a trailing variable (Meta Invalid parameter class)", () => {
    assert.equal(
      whatsAppTemplateBodyEndsWithVariable(
        "New delivery assignment {{1}}. Customer {{2}}. Address {{3}}. Phone {{4}}. Total {{5}}.",
      ),
      true,
    );
    assert.equal(
      whatsAppTemplateBodyEndsWithVariable(
        WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch.body,
      ),
      false,
    );
    assert.equal(
      whatsAppTemplateBodyEndsWithVariable(
        WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_cancellation.body,
      ),
      false,
    );
  });

  it("leaves the other seven transactional + hello_world specs structurally intact", () => {
    const frozenBodies: Record<string, string> = {
      hello_world: "Hello World",
      valueor_delivery_worker_cancellation:
        "Delivery cancelled for order {{1}}. Customer {{2}}. Do not deliver.",
      valueor_order_pending_approval:
        "Hi {{1}}, we received order {{2}}. It is pending team approval. We will update you once it is confirmed.",
      valueor_order_confirmed:
        "Hi {{1}}, order {{2}} is confirmed. We are preparing it for delivery.",
      valueor_order_processing: "Hi {{1}}, order {{2}} is now being processed.",
      valueor_order_out_for_delivery: "Hi {{1}}, order {{2}} is out for delivery.",
      valueor_order_delivered:
        "Hi {{1}}, order {{2}} has been marked delivered. Thank you.",
      valueor_order_cancelled:
        "Hi {{1}}, order {{2}} has been cancelled. If you have questions, reply here.",
    };
    for (const name of PROTECTED_META_NAMES) {
      const spec = Object.values(WHATSAPP_PURPOSE_TEMPLATE_SPECS).find(
        (s) => s.recommendedMetaName === name,
      );
      assert.ok(spec, `missing spec for ${name}`);
      assert.equal(spec.body, frozenBodies[name]);
      assert.equal(spec.category, "UTILITY");
      assert.equal(spec.language, "en_US");
    }
    assert.ok(WHATSAPP_MESSAGE_PURPOSES.includes("delivery_worker_dispatch"));
    assert.equal(
      WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch.examples.customerPhone,
      "+201001234567",
    );
    assert.equal(WHATSAPP_PURPOSE_TEMPLATE_SPECS.connection_test.allowsHelloWorld, true);
    assert.equal(
      WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch.allowsHelloWorld,
      false,
    );
  });
});
