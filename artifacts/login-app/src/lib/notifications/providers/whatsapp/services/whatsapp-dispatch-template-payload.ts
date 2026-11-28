/**
 * Dispatch-only Meta create payload helpers.
 * Does not alter other purpose specs. Never uses real phone numbers.
 */
import {
  WHATSAPP_PURPOSE_TEMPLATE_SPECS,
  type WhatsAppMessagePurpose,
} from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import { WhatsAppTemplateMetaClientError } from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-client";
import { normalizeWhatsAppTemplateLanguage } from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-status";

const E164_SAMPLE = /^\+[1-9]\d{7,14}$/;
const MASKED_OR_PLACEHOLDER = /x{3,}|placeholder|sample_phone|000000/i;

/** Expected variable order for delivery_worker_dispatch (Meta {{1}}..{{5}}). */
export const DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS = [
  "orderNumber",
  "customerName",
  "deliveryAddress",
  "customerPhone",
  "totalAmount",
] as const;

export function getDeliveryWorkerDispatchExampleValues(): string[] {
  const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch;
  return DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS.map((key) =>
    String(spec.examples[key] ?? "").trim(),
  );
}

/**
 * Validate dispatch BODY examples before any Meta create call.
 * Rejects masked / non-E.164 phone samples and wrong variable arity/order.
 */
export function assertDeliveryWorkerDispatchExamplesValid(
  bodyExampleValues: string[] = getDeliveryWorkerDispatchExampleValues(),
): void {
  const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS.delivery_worker_dispatch;
  if (spec.variableKeys.length !== DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS.length) {
    throw new WhatsAppTemplateMetaClientError(
      "delivery_worker_dispatch variableKeys length mismatch.",
      "template_payload_invalid",
      400,
    );
  }
  for (let i = 0; i < DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS.length; i += 1) {
    if (spec.variableKeys[i] !== DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS[i]) {
      throw new WhatsAppTemplateMetaClientError(
        `delivery_worker_dispatch variable order mismatch at index ${i}.`,
        "template_payload_invalid",
        400,
      );
    }
  }
  if (bodyExampleValues.length !== DELIVERY_WORKER_DISPATCH_VARIABLE_KEYS.length) {
    throw new WhatsAppTemplateMetaClientError(
      "delivery_worker_dispatch requires exactly five BODY example values.",
      "template_payload_invalid",
      400,
    );
  }
  if (bodyExampleValues.some((v) => !String(v ?? "").trim())) {
    throw new WhatsAppTemplateMetaClientError(
      "delivery_worker_dispatch BODY examples must all be non-empty.",
      "template_payload_invalid",
      400,
    );
  }
  const phone = bodyExampleValues[3] ?? "";
  if (MASKED_OR_PLACEHOLDER.test(phone) || !E164_SAMPLE.test(phone)) {
    throw new WhatsAppTemplateMetaClientError(
      "delivery_worker_dispatch customerPhone example must be a fictional valid E.164 number (not masked).",
      "template_payload_invalid",
      400,
    );
  }

  // Meta BODY placeholders must be contiguous {{1}}..{{n}}.
  for (let i = 1; i <= 5; i += 1) {
    if (!spec.body.includes(`{{${i}}}`)) {
      throw new WhatsAppTemplateMetaClientError(
        `delivery_worker_dispatch body is missing {{${i}}}.`,
        "template_payload_invalid",
        400,
      );
    }
  }

  // Meta: variables cannot lead or trail the body (punctuation-only suffix still counts as trailing).
  if (whatsAppTemplateBodyEndsWithVariable(spec.body) || whatsAppTemplateBodyStartsWithVariable(spec.body)) {
    throw new WhatsAppTemplateMetaClientError(
      "delivery_worker_dispatch body must not start or end with a variable placeholder.",
      "template_payload_invalid",
      400,
    );
  }
}

/** True when body ends with {{n}} optionally followed only by whitespace/punctuation. */
export function whatsAppTemplateBodyEndsWithVariable(body: string): boolean {
  return /\{\{\d+\}\}[\s.!?…,;:]*$/u.test(String(body ?? "").trim());
}

export function whatsAppTemplateBodyStartsWithVariable(body: string): boolean {
  return /^\{\{\d+\}\}/u.test(String(body ?? "").trim());
}

/** Structured Meta create shape for inspection/tests (no network). */
export function buildDeliveryWorkerDispatchMetaCreatePayload(input?: {
  languageCode?: string;
}): {
  name: string;
  language: string;
  category: "UTILITY";
  allow_category_change: true;
  components: Array<{
    type: "BODY";
    text: string;
    example: { body_text: [string[]] };
  }>;
} {
  const purpose: WhatsAppMessagePurpose = "delivery_worker_dispatch";
  const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
  const examples = getDeliveryWorkerDispatchExampleValues();
  assertDeliveryWorkerDispatchExamplesValid(examples);
  return {
    name: spec.recommendedMetaName.trim().toLowerCase(),
    language: normalizeWhatsAppTemplateLanguage(input?.languageCode ?? spec.language),
    category: "UTILITY",
    allow_category_change: true,
    components: [
      {
        type: "BODY",
        text: spec.body,
        example: { body_text: [examples] },
      },
    ],
  };
}
