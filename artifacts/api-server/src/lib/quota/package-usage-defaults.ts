/** Package usage defaults. Keep in sync with login-app package-usage-limits.ts and migration 524. */

const GB = 1024 * 1024 * 1024;

export type PackageLimitCode = "trial" | "basic" | "pro" | "enterprise";

const PACKAGE_USAGE_LIMITS: Record<PackageLimitCode, Record<string, number>> = {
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

export function resolvePackageLimitCode(planCode: string | null | undefined, trialing: boolean): PackageLimitCode | null {
  if (trialing) return "trial";
  const code = String(planCode ?? "").trim().toLowerCase();
  if (code === "basic" || code.startsWith("basic") || code === "starter" || code.startsWith("starter")) return "basic";
  if (code === "pro" || code.startsWith("pro") || code === "growth" || code.startsWith("growth")) return "pro";
  if (code === "enterprise" || code.startsWith("enterprise")) return "enterprise";
  return null;
}

export function packageUsageDefaultQuantity(
  planCode: string | null | undefined,
  trialing: boolean,
  metricCode: string,
): number | null {
  const packageCode = resolvePackageLimitCode(planCode, trialing);
  if (!packageCode) return null;
  const quantity = PACKAGE_USAGE_LIMITS[packageCode][metricCode];
  return typeof quantity === "number" ? quantity : null;
}
