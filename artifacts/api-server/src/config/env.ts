const REQUIRED_IN_PRODUCTION = [
  "SESSION_SECRET",
  "DATABASE_URL",
  "FIRST_PARTY_AUTH_SECRET",
  "VALUEOR_FILE_STORAGE_ROOT",
  "INTERNAL_API_KEY",
] as const;

const SIGNATURE_DISABLE_VALUES = new Set(["false", "0", "no", "off"]);

export type PlatformEnv = {
  nodeEnv: string;
  valueorEnv: string;
  sessionSecret: string;
  supabaseUrl: string | undefined;
  supabaseServiceRoleKey: string | undefined;
  internalApiKey: string | undefined;
  redisUrl: string | undefined;
  otelEndpoint: string | undefined;
  webhookRequireSignature: boolean;
  webhookExecuteAi: boolean;
};

function normalizedEnv(value: string | undefined): string {
  return (value ?? "").trim();
}

/**
 * Production is NODE_ENV=production or VALUEOR_ENV=production.
 * Either marker is enough; a missing or non-production NODE_ENV must not
 * weaken a process that is otherwise identified as Production.
 */
export function isProductionRuntime(
  nodeEnv: string | undefined = process.env.NODE_ENV,
  valueorEnv: string | undefined = process.env.VALUEOR_ENV,
): boolean {
  return normalizedEnv(nodeEnv) === "production" || normalizedEnv(valueorEnv) === "production";
}

export function productionWebhookSignatureDisabled(value: string | undefined): boolean {
  return SIGNATURE_DISABLE_VALUES.has(normalizedEnv(value).toLowerCase());
}

/**
 * Production always requires a valid webhook signature.
 * WEBHOOK_REQUIRE_SIGNATURE cannot turn this off.
 * Development and test keep the documented optional behavior.
 */
export function webhookRequireSecret(env: {
  nodeEnv: string;
  valueorEnv?: string;
}): boolean {
  return isProductionRuntime(env.nodeEnv, env.valueorEnv ?? process.env.VALUEOR_ENV);
}

export function loadPlatformEnv(): PlatformEnv {
  const nodeEnv = normalizedEnv(process.env.NODE_ENV) || "development";
  const valueorEnv = normalizedEnv(process.env.VALUEOR_ENV);
  const production = isProductionRuntime(nodeEnv, valueorEnv);
  const missing = REQUIRED_IN_PRODUCTION.filter((key) => !process.env[key]?.trim());

  if (production && missing.length > 0) {
    throw new Error(`Missing required production environment variables: ${missing.join(", ")}`);
  }

  if (production && productionWebhookSignatureDisabled(process.env.WEBHOOK_REQUIRE_SIGNATURE)) {
    throw new Error("WEBHOOK_REQUIRE_SIGNATURE cannot disable signature verification in production.");
  }

  const sessionSecret = process.env.SESSION_SECRET?.trim();
  if (nodeEnv !== "development" && !production && !sessionSecret) {
    throw new Error("SESSION_SECRET is required outside development.");
  }
  if (production && !sessionSecret) {
    throw new Error("SESSION_SECRET is required outside development.");
  }

  return {
    nodeEnv,
    valueorEnv,
    sessionSecret: sessionSecret ?? "dev-secret",
    supabaseUrl: process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL,
    supabaseServiceRoleKey:
      process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY,
    internalApiKey: process.env.INTERNAL_API_KEY,
    redisUrl: process.env.REDIS_URL,
    otelEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    webhookRequireSignature: production
      ? true
      : process.env.WEBHOOK_REQUIRE_SIGNATURE !== "false",
    webhookExecuteAi: process.env.WEBHOOK_EXECUTE_AI !== "false",
  };
}
