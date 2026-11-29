/**
 * LLM-first semantic turn planner.
 * Produces a validated structured plan; trusted executors still enforce tenant,
 * confirmation, and tool permissions. On failure/low confidence, callers fall back
 * to deterministic entity resolution (not phrase dictionaries).
 *
 * Never authorizes orders or bookings — sales_confirm / booking_confirm are advisory only.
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

/** Minimum confidence to let planner override product query. */
export const SEMANTIC_PLANNER_CONFIDENCE_THRESHOLD = 0.7;

export const SEMANTIC_PLANNER_TIMEOUT_MS = 2500;

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60_000;

export type SemanticPlannerMetrics = {
  invocations: number;
  successes: number;
  failures: number;
  timeouts: number;
  skips: number;
  parseRetries: number;
  latenciesMs: number[];
};

const metrics: SemanticPlannerMetrics = {
  invocations: 0,
  successes: 0,
  failures: 0,
  timeouts: 0,
  skips: 0,
  parseRetries: 0,
  latenciesMs: [],
};

let circuitFailures = 0;
let circuitOpenUntil = 0;

export function getSemanticPlannerMetrics(): SemanticPlannerMetrics {
  return {
    ...metrics,
    latenciesMs: [...metrics.latenciesMs],
  };
}

export function resetSemanticPlannerMetricsForTests(): void {
  metrics.invocations = 0;
  metrics.successes = 0;
  metrics.failures = 0;
  metrics.timeouts = 0;
  metrics.skips = 0;
  metrics.parseRetries = 0;
  metrics.latenciesMs = [];
  circuitFailures = 0;
  circuitOpenUntil = 0;
}

export function semanticPlannerMedianLatencyMs(): number | null {
  const samples = [...metrics.latenciesMs].sort((a, b) => a - b);
  if (samples.length === 0) return null;
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 === 0
    ? Math.round((samples[mid - 1]! + samples[mid]!) / 2)
    : samples[mid]!;
}

export function semanticPlannerP95LatencyMs(): number | null {
  const samples = [...metrics.latenciesMs].sort((a, b) => a - b);
  if (samples.length < 5) return null;
  const idx = Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1);
  return samples[idx]!;
}

const PLANNER_SYSTEM = `You are the ValueOR AI Employee semantic planner.
Return ONLY valid JSON (no markdown) with this shape:
{"intent":"product_followup|product_search|sales_collect|sales_confirm|sales_objection|booking_inquiry|booking_confirm|support|handoff|clarify|chitchat|unknown","productRef":"none|primary|offered_index|explicit","offeredIndex":null,"explicitProductQuery":null,"quantity":null,"needsClarification":false,"clarificationPrompt":null,"suggestedToolKeys":[],"confidence":0.0}
Rules:
- Use conversation entity memory for pronouns and follow-ups (it/that/this one/price/damage/expensive).
- productRef=primary when the customer refers to the currently focused product.
- productRef=offered_index when they pick first/second/other/cheaper from the offered list (0-based offeredIndex).
- productRef=explicit only when they name a product/SKU in the message; put that name/SKU in explicitProductQuery.
- Never invent prices, discounts, stock, bookings, or order IDs.
- Never authorize orders or bookings; suggestedToolKeys must not imply write authorization.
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

/** Write-auth intents are advisory only — never treat as authorization. */
const NON_AUTHORIZING_INTENTS = new Set<SemanticTurnIntent>(["sales_confirm", "booking_confirm"]);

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
  // Never let planner suggest create/confirm write tools as authoritative.
  const writeBlocked = new Set([
    "create_sales_order",
    "create_sales_order_from_conversation",
    "confirm_sales_order",
    "create_booking",
    "confirm_booking",
  ]);
  const suggestedToolKeys = Array.isArray(row.suggestedToolKeys)
    ? row.suggestedToolKeys
        .map((key) => asString(key))
        .filter((key) => key && allowed.has(key) && !writeBlocked.has(key))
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

export function isPlannerPlanActionable(plan: SemanticTurnPlan | null | undefined): boolean {
  if (!plan) return false;
  if (plan.needsClarification) return false;
  if (plan.confidence < SEMANTIC_PLANNER_CONFIDENCE_THRESHOLD) return false;
  // Confirm intents never drive product/tool override as authorization.
  if (NON_AUTHORIZING_INTENTS.has(plan.intent)) return false;
  return true;
}

export function resolveProductQueryFromPlan(
  plan: SemanticTurnPlan,
  memory: ConversationEntityMemory | null | undefined,
): { query: string; product?: MemoryProduct } | { clarify: true; prompt?: string } | null {
  if (!isPlannerPlanActionable(plan) && plan.needsClarification) {
    return { clarify: true, prompt: plan.clarificationPrompt ?? undefined };
  }
  if (!isPlannerPlanActionable(plan)) {
    // Low confidence: do not override; caller falls back to deterministic resolver.
    if (plan.intent === "clarify" || plan.needsClarification) {
      return { clarify: true, prompt: plan.clarificationPrompt ?? undefined };
    }
    return null;
  }
  const primary = memory?.product?.primary;
  const offered = memory?.product?.offered ?? [];
  if (plan.productRef === "primary") {
    if (!primary) return { clarify: true, prompt: plan.clarificationPrompt ?? undefined };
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

/**
 * When planner and deterministic resolver disagree, prefer the deterministic hit
 * when it came from an explicit / offered selection reason.
 */
export function preferDeterministicOnDisagreement(input: {
  planQuery: string | null | undefined;
  resolverQuery: string | null | undefined;
  resolverReason?: string | null;
}): string | null {
  const planQ = (input.planQuery ?? "").trim();
  const resQ = (input.resolverQuery ?? "").trim();
  if (!planQ) return resQ || null;
  if (!resQ) return planQ;
  if (planQ.toLowerCase() === resQ.toLowerCase()) return resQ;
  const reason = input.resolverReason ?? "";
  if (
    reason.startsWith("explicit") ||
    reason.startsWith("offered_") ||
    reason === "utterance_matches_offered"
  ) {
    return resQ;
  }
  return planQ;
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

/** Skip planner when deterministic context already resolves the turn. */
export function shouldSkipSemanticPlanner(input: {
  companyId?: string | null;
  utterance: string;
  entityMemory?: ConversationEntityMemory | null;
  hasExplicitProductInUtterance?: boolean;
  isSimplePrimaryFollowUp?: boolean;
  multiOfferAmbiguous?: boolean;
}): { skip: true; reason: string } | { skip: false } {
  const companyId = typeof input.companyId === "string" ? input.companyId.trim() : "";
  if (!companyId) return { skip: true, reason: "missing_company_id" };
  if (!input.utterance.trim()) return { skip: true, reason: "empty_utterance" };
  if (Date.now() < circuitOpenUntil) return { skip: true, reason: "circuit_open" };
  if (input.hasExplicitProductInUtterance) return { skip: true, reason: "explicit_product" };
  if (input.isSimplePrimaryFollowUp && !input.multiOfferAmbiguous) {
    return { skip: true, reason: "simple_primary_followup" };
  }
  return { skip: false };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("semantic_planner_timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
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
  timeoutMs?: number;
}): Promise<SemanticTurnPlan | null> {
  const utterance = input.utterance.trim();
  if (!utterance) {
    metrics.skips += 1;
    return null;
  }
  const companyId = input.companyId.trim();
  if (!companyId) {
    metrics.skips += 1;
    return null;
  }
  if (Date.now() < circuitOpenUntil) {
    metrics.skips += 1;
    return null;
  }

  const history = input.recentMessages
    .slice(-8)
    .map((message) => `${message.role}: ${String(message.content ?? "").slice(0, 400)}`)
    .join("\n");

  const timeoutMs = input.timeoutMs ?? SEMANTIC_PLANNER_TIMEOUT_MS;
  metrics.invocations += 1;
  const started = Date.now();

  const runOnce = async (): Promise<SemanticTurnPlan | null> => {
    const response = await withTimeout(
      input.gateway.chatCompletion({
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
          companyId,
          conversationId: input.conversationId,
          userId: input.userId ?? undefined,
        },
        metadata: { semanticTurnPlanner: true },
      }),
      timeoutMs,
    );
    const parsed = parseJsonObject(response.text ?? "");
    const plan = validateSemanticTurnPlan(parsed, input.allowedToolKeys);
    if (!plan) return null;
    return { ...plan, rawText: response.text };
  };

  try {
    let plan = await runOnce();
    if (!plan) {
      // One bounded retry only for empty/invalid JSON (idempotent read-only).
      metrics.parseRetries += 1;
      plan = await runOnce();
    }
    const latency = Date.now() - started;
    metrics.latenciesMs.push(latency);
    if (metrics.latenciesMs.length > 200) metrics.latenciesMs.shift();
    if (plan) {
      metrics.successes += 1;
      circuitFailures = 0;
      return plan;
    }
    metrics.failures += 1;
    circuitFailures += 1;
    if (circuitFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
      circuitFailures = 0;
    }
    return null;
  } catch (err) {
    const latency = Date.now() - started;
    metrics.latenciesMs.push(latency);
    if (metrics.latenciesMs.length > 200) metrics.latenciesMs.shift();
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("semantic_planner_timeout")) {
      metrics.timeouts += 1;
    } else {
      metrics.failures += 1;
    }
    circuitFailures += 1;
    if (circuitFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
      circuitFailures = 0;
    }
    return null;
  }
}
