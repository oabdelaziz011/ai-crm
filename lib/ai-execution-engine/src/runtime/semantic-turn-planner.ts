/**
 * LLM-first semantic turn planner.
 * Produces a validated structured plan; trusted executors still enforce tenant,
 * confirmation, and tool permissions. On failure/low confidence, callers fall back
 * to deterministic entity resolution (not phrase dictionaries).
 */

import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import type { ConversationEntityMemory, MemoryProduct } from "./conversation-entity-memory.js";

export const SEMANTIC_TURN_INTENTS = [
  "product_search",
  "product_followup",
  "sales_collect",
  "sales_confirm",
  "sales_objection",
  "booking_inquiry",
  "booking_confirm",
  "support",
  "handoff",
  "clarify",
  "chitchat",
  "unknown",
] as const;

export type SemanticTurnIntent = (typeof SEMANTIC_TURN_INTENTS)[number];

export type SemanticProductRef = "none" | "primary" | "offered_index" | "explicit";

export type SemanticTurnPlan = {
  intent: SemanticTurnIntent;
  productRef: SemanticProductRef;
  offeredIndex?: number | null;
  explicitProductQuery?: string | null;
  quantity?: number | null;
  needsClarification: boolean;
  clarificationPrompt?: string | null;
  suggestedToolKeys: string[];
  confidence: number;
  rawText?: string;
};

const PLANNER_SYSTEM = `You are the ValueOR AI Employee semantic planner.
Return ONLY valid JSON (no markdown) with this shape:
{"intent":"product_followup|product_search|sales_collect|sales_confirm|sales_objection|booking_inquiry|booking_confirm|support|handoff|clarify|chitchat|unknown","productRef":"none|primary|offered_index|explicit","offeredIndex":null,"explicitProductQuery":null,"quantity":null,"needsClarification":false,"clarificationPrompt":null,"suggestedToolKeys":[],"confidence":0.0}
Rules:
- Use conversation entity memory for pronouns and follow-ups (it/that/this one/price/damage/expensive).
- productRef=primary when the customer refers to the currently focused product.
- productRef=offered_index when they pick first/second/other/cheaper from the offered list (0-based offeredIndex).
- productRef=explicit only when they name a product/SKU in the message; put that name/SKU in explicitProductQuery.
- Never invent prices, discounts, stock, bookings, or order IDs.
- needsClarification=true when the referent is ambiguous.
- suggestedToolKeys must be a subset of allowed tools.
- confidence 0..1.`;

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  const body = fenced ? fenced[1]!.trim() : trimmed;
  try {
    const parsed = JSON.parse(body) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(body.slice(start, end + 1)) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function validateSemanticTurnPlan(
  raw: unknown,
  allowedToolKeys: string[],
): SemanticTurnPlan | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const intentRaw = asString(row.intent);
  const intent = (SEMANTIC_TURN_INTENTS as readonly string[]).includes(intentRaw)
    ? (intentRaw as SemanticTurnIntent)
    : "unknown";
  const productRefRaw = asString(row.productRef) || "none";
  const productRef = (["none", "primary", "offered_index", "explicit"] as const).includes(
    productRefRaw as SemanticProductRef,
  )
    ? (productRefRaw as SemanticProductRef)
    : "none";
  const allowed = new Set(allowedToolKeys);
  const suggestedToolKeys = Array.isArray(row.suggestedToolKeys)
    ? row.suggestedToolKeys
        .map((key) => asString(key))
        .filter((key) => key && allowed.has(key))
    : [];
  const confidence = asNumber(row.confidence);
  const quantity = asNumber(row.quantity);
  const offeredIndex = asNumber(row.offeredIndex);
  return {
    intent,
    productRef,
    offeredIndex: offeredIndex != null ? Math.max(0, Math.floor(offeredIndex)) : null,
    explicitProductQuery: asString(row.explicitProductQuery) || null,
    quantity,
    needsClarification: row.needsClarification === true,
    clarificationPrompt: asString(row.clarificationPrompt) || null,
    suggestedToolKeys,
    confidence: confidence == null ? 0 : Math.min(1, Math.max(0, confidence)),
  };
}

export function resolveProductQueryFromPlan(
  plan: SemanticTurnPlan,
  memory: ConversationEntityMemory | null | undefined,
): { query: string; product?: MemoryProduct } | { clarify: true; prompt?: string } | null {
  if (plan.needsClarification && plan.confidence < 0.55) {
    return { clarify: true, prompt: plan.clarificationPrompt ?? undefined };
  }
  const primary = memory?.product?.primary;
  const offered = memory?.product?.offered ?? [];
  if (plan.productRef === "primary" && primary) {
    return { query: primary.sku || primary.name, product: primary };
  }
  if (plan.productRef === "offered_index") {
    const idx = plan.offeredIndex ?? -1;
    const item = idx >= 0 ? offered[idx] : undefined;
    if (!item) return { clarify: true, prompt: plan.clarificationPrompt ?? undefined };
    return { query: item.sku || item.name, product: item };
  }
  if (plan.productRef === "explicit" && plan.explicitProductQuery) {
    return { query: plan.explicitProductQuery };
  }
  if (plan.intent === "product_followup" && primary) {
    return { query: primary.sku || primary.name, product: primary };
  }
  if (plan.intent === "clarify") {
    return { clarify: true, prompt: plan.clarificationPrompt ?? undefined };
  }
  return null;
}

function summarizeMemory(memory: ConversationEntityMemory | null | undefined): string {
  if (!memory) return "entityMemory: none";
  const primary = memory.product?.primary;
  const offered = memory.product?.offered ?? [];
  return JSON.stringify({
    workflow: memory.workflow ?? null,
    primary: primary
      ? { sku: primary.sku, name: primary.name, productId: primary.productId }
      : null,
    offered: offered.map((item, index) => ({
      index,
      sku: item.sku,
      name: item.name,
      unitPrice: item.unitPrice ?? null,
      currency: item.currency ?? null,
    })),
    quantity: memory.product?.quantity ?? null,
    orderAwaitingConfirmation: memory.order?.awaitingConfirmation ?? false,
  });
}

export async function planSemanticTurn(input: {
  gateway: RuntimeGatewayPort;
  utterance: string;
  recentMessages: Array<{ role: string; content: string }>;
  entityMemory?: ConversationEntityMemory | null;
  allowedToolKeys: string[];
  providerKey?: string;
  model?: string;
  companyId: string;
  conversationId: string;
  userId?: string | null;
}): Promise<SemanticTurnPlan | null> {
  const utterance = input.utterance.trim();
  if (!utterance) return null;

  const history = input.recentMessages
    .slice(-8)
    .map((message) => `${message.role}: ${String(message.content ?? "").slice(0, 400)}`)
    .join("\n");

  const response = await input.gateway.chatCompletion({
    messages: [
      { role: "system", content: PLANNER_SYSTEM },
      {
        role: "user",
        content: [
          `allowedTools: ${input.allowedToolKeys.join(", ")}`,
          summarizeMemory(input.entityMemory),
          "recentTurns:",
          history || "(none)",
          `latestCustomerMessage: ${utterance}`,
        ].join("\n"),
      },
    ],
    providerKey: input.providerKey,
    model: input.model,
    temperature: 0.2,
    maxTokens: 400,
    context: {
      companyId: input.companyId,
      conversationId: input.conversationId,
      userId: input.userId ?? undefined,
    },
    metadata: { semanticTurnPlanner: true },
  });

  const parsed = parseJsonObject(response.text ?? "");
  const plan = validateSemanticTurnPlan(parsed, input.allowedToolKeys);
  if (!plan) return null;
  return { ...plan, rawText: response.text };
}
