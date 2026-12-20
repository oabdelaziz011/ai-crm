import type { UsageLimitOverride } from "@/lib/billing/usage-overage";

export const USAGE_LIMIT_METRIC_CODES = [
  "ai_tokens",
  "storage_bytes",
  "api_calls",
  "users",
  "emails_sent",
  "ai_email_routing",
  "ai_employee_email",
  "whatsapp_messages",
  "sms_sent",
] as const;

export type UsageLimitMetricCode = (typeof USAGE_LIMIT_METRIC_CODES)[number];
export type PackageLimitCode = "trial" | "basic" | "pro" | "enterprise";

const GB = 1024 * 1024 * 1024;

/** Included quantities from the approved usage-limit plan. Yearly uses the same monthly caps. */
export const PACKAGE_USAGE_LIMITS: Record<PackageLimitCode, Record<UsageLimitMetricCode, number>> = {
  trial: {
    ai_tokens: 25_000,
    storage_bytes: 1 * GB,
    api_calls: 1_000,
    users: 5,
    emails_sent: 50,
    ai_email_routing: 40,
    ai_employee_email: 10,
    whatsapp_messages: 100,
    sms_sent: 0,
  },
  basic: {
    ai_tokens: 50_000,
    storage_bytes: 5 * GB,
    api_calls: 5_000,
    users: 5,
    emails_sent: 500,
    ai_email_routing: 150,
    ai_employee_email: 50,
    whatsapp_messages: 1_000,
    sms_sent: 0,
  },
  pro: {
    ai_tokens: 250_000,
    storage_bytes: 15 * GB,
    api_calls: 25_000,
    users: 25,
    emails_sent: 3_000,
    ai_email_routing: 800,
    ai_employee_email: 300,
    whatsapp_messages: 5_000,
    sms_sent: 0,
  },
  enterprise: {
    ai_tokens: 750_000,
    storage_bytes: 25 * GB,
    api_calls: 100_000,
    users: 50,
    emails_sent: 10_000,
    ai_email_routing: 3_000,
    ai_employee_email: 1_000,
    whatsapp_messages: 15_000,
    sms_sent: 0,
  },
};

/** Official OpenAI output price per 1M tokens, reviewed 20 Dec 2026. Ceiling assumes every token is output. */
export const OPENAI_OUTPUT_USD_PER_MILLION: Record<string, number> = {
  "gpt-5.5": 30,
  "gpt-4o-mini": 0.6,
  "gpt-4.1-mini": 1.6,
  "gpt-4.1": 8,
  "gpt-4o": 10,
};

export function resolvePackageLimitCode(input: {
  commercialPath?: string | null;
  planCode?: string | null;
  trialing?: boolean;
}): PackageLimitCode | null {
  if (input.commercialPath === "trial" || input.trialing) return "trial";
  const code = String(input.planCode ?? "").trim().toLowerCase();
  if (code === "basic" || code.startsWith("basic") || code === "starter" || code.startsWith("starter")) return "basic";
  if (code === "pro" || code.startsWith("pro") || code === "growth" || code.startsWith("growth")) return "pro";
  if (code === "enterprise" || code.startsWith("enterprise")) return "enterprise";
  return null;
}

export function packageUsageLimitRows(packageCode: PackageLimitCode): UsageLimitOverride[] {
  const limits = PACKAGE_USAGE_LIMITS[packageCode];
  return USAGE_LIMIT_METRIC_CODES.map((metric) => ({
    metric_code: metric,
    included_quantity: limits[metric],
    is_unlimited: false,
    overage_allowed: false,
    overage_unit_size: null,
    overage_unit_price: null,
  }));
}

export type LimitCostEstimate =
  | { kind: "amount"; usd: number; model: string | null }
  | { kind: "zero" }
  | { kind: "unknown" };

export function estimateLimitCostUsd(input: {
  metricCode: string;
  includedQuantity: number | null | undefined;
  model?: string | null;
}): LimitCostEstimate {
  const quantity = Number(input.includedQuantity);
  if (!Number.isFinite(quantity) || quantity < 0) return { kind: "unknown" };
  if (input.metricCode === "whatsapp_messages" || input.metricCode === "sms_sent") {
    return { kind: "zero" };
  }
  if (input.metricCode !== "ai_tokens") return { kind: "unknown" };
  const model = String(input.model ?? "").trim();
  const outputPrice = OPENAI_OUTPUT_USD_PER_MILLION[model];
  if (outputPrice == null) return { kind: "unknown" };
  return { kind: "amount", usd: (quantity * outputPrice) / 1_000_000, model };
}

export function formatLimitCostUsd(estimate: LimitCostEstimate): string | null {
  if (estimate.kind !== "amount") return null;
  return estimate.usd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

export function storageBytesToGb(bytes: number | null | undefined): number | null {
  if (bytes == null || !Number.isFinite(bytes)) return null;
  return bytes / GB;
}

export function storageGbToBytes(gb: number): number {
  return Math.round(gb * GB);
}

export function formatUsageQuantity(metricCode: string, quantity: number | null | undefined): string {
  if (quantity == null || !Number.isFinite(quantity)) return "—";
  if (metricCode === "storage_bytes") {
    const gb = quantity / GB;
    return `${gb.toLocaleString("en-US", { maximumFractionDigits: 2 })} GB`;
  }
  return quantity.toLocaleString("en-US");
}
