#!/usr/bin/env node
/**
 * Bootstrap `.env.localstack` from `supabase status` for VALUEOR_ENV=local.
 * Does not modify root `.env` (production/hosting credentials stay intact).
 *
 * Also ensures a LOCAL-ONLY platform crypto secret exists for Postgres
 * `pgp_sym_encrypt` (WhatsApp / channel / platform AI settings). The secret is
 * stored in ignored `.env.localstack` as PLATFORM_AI_CRYPTO_SECRET and synced
 * into `public.platform_ai_settings` key `crypto_secret` (see migration 172).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertLocalEnvironmentSafety,
  assertNoServerSecretsInViteEnv,
  isProductionWebhookUrl,
} from "./lib/env-mode.mjs";
import { loadProjectEnv, validateApiServerEnv } from "./lib/load-project-env.mjs";
import {
  LOCAL_API_ORIGIN,
  LOCAL_API_PORT,
  readLocalIntegrationEnv,
  resolveLocalPublicWebhookBase,
} from "./lib/local-integration.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localstackPath = resolve(projectRoot, ".env.localstack");

function parseStatusEnv(raw) {
  const env = {};
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

function parseEnvFile(filePath) {
  const env = {};
  if (!existsSync(filePath)) return env;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

async function resolveLocalPlatformCryptoSecret(databaseUrl) {
  const existingFile = parseEnvFile(localstackPath);
  const fromFile = (existingFile.PLATFORM_AI_CRYPTO_SECRET || "").trim();
  if (fromFile) {
    return { secret: fromFile, source: "env.localstack" };
  }

  const { default: pg } = await import("../lib/db/node_modules/pg/lib/index.js");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      `select nullif(trim(value), '') as value
         from public.platform_ai_settings
        where key = 'crypto_secret'
        limit 1`,
    );
    const fromDb = (rows[0]?.value || "").trim();
    if (fromDb) {
      return { secret: fromDb, source: "platform_ai_settings" };
    }
  } finally {
    await client.end();
  }

  return {
    secret: randomBytes(32).toString("hex"),
    source: "generated",
  };
}

async function syncPlatformCryptoSecretToLocalDb(databaseUrl, secret) {
  const { default: pg } = await import("../lib/db/node_modules/pg/lib/index.js");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `insert into public.platform_ai_settings(key, value, updated_at)
       values ('crypto_secret', $1, now())
       on conflict (key) do update
         set value = excluded.value, updated_at = now()`,
      [secret],
    );
    const { rows } = await client.query(
      `select
         (public.platform_ai_crypto_secret() is not null
          and length(trim(public.platform_ai_crypto_secret())) > 0) as configured`,
    );
    if (!rows[0]?.configured) {
      throw new Error("platform_ai_crypto_secret() still empty after local upsert");
    }
  } finally {
    await client.end();
  }
}

function readSupabaseStatusEnv() {
  try {
    const raw = execFileSync("supabase", ["status", "-o", "env"], {
      cwd: projectRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    return parseStatusEnv(raw);
  } catch (error) {
    const stderr = error?.stderr?.toString?.() || error?.message || String(error);
    // PowerShell/CLI may write notices to stderr while still emitting env on stdout.
    if (error?.stdout) {
      return parseStatusEnv(String(error.stdout));
    }
    throw new Error(
      [
        "Failed to read local Supabase credentials via `supabase status -o env`.",
        "Ensure the local stack is running (`supabase start`).",
        stderr,
      ].join("\n"),
    );
  }
}

const status = readSupabaseStatusEnv();
const apiUrl = status.API_URL || "http://127.0.0.1:54321";
const dbUrl = status.DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const anonKey = status.ANON_KEY || status.PUBLISHABLE_KEY;
const serviceRoleKey = status.SERVICE_ROLE_KEY || status.SECRET_KEY;
const publishableKey = status.PUBLISHABLE_KEY || status.ANON_KEY;

if (!anonKey || !serviceRoleKey) {
  console.error("LOCAL ENVIRONMENT SAFETY CHECK FAILED");
  console.error("  - supabase status did not return anon/service_role keys");
  process.exit(1);
}

/** Preserve Development Meta / WhatsApp ES secrets across ensure rewrites (never Production). */
const priorLocalstack = parseEnvFile(localstackPath);

// Local API defaults to 3001 so it never collides with production :3000.
// A loopback override is allowed when this checkout cannot bind 3001.
function localApiPort() {
  const candidates = [process.env.VALUEOR_LOCAL_API_PORT, priorLocalstack.PORT];
  for (const raw of candidates) {
    const port = Number(String(raw ?? "").trim());
    if (Number.isInteger(port) && port > 0 && port !== 3000 && port < 65536) return port;
  }
  return LOCAL_API_PORT;
}
const listenPort = String(localApiPort());
const apiServerUrl = `http://localhost:${listenPort}`;

const cryptoResolved = await resolveLocalPlatformCryptoSecret(dbUrl);
const platformAiCryptoSecret = cryptoResolved.secret;
const firstPartyAuthSecret =
  String(priorLocalstack.FIRST_PARTY_AUTH_SECRET ?? "").trim() || randomBytes(32).toString("hex");
const PRESERVED_META_KEYS = [
  "META_EMBEDDED_SIGNUP_APP_ID",
  "META_EMBEDDED_SIGNUP_APP_SECRET",
  "META_EMBEDDED_SIGNUP_CLOUD_API_CONFIG_ID",
  "META_EMBEDDED_SIGNUP_COEXISTENCE_CONFIG_ID",
  "META_EMBEDDED_SIGNUP_STATE_SECRET",
  "META_EMBEDDED_SIGNUP_GRAPH_VERSION",
  "WHATSAPP_EMBEDDED_SIGNUP_ENABLED",
  "WHATSAPP_COEXISTENCE_ENABLED",
  "WHATSAPP_EMBEDDED_SIGNUP_AUTO_SUBSCRIBE",
  "WHATSAPP_EMBEDDED_SIGNUP_ALLOW_PRODUCTION_SUBSCRIBE",
  "WHATSAPP_EMBEDDED_SIGNUP_REGISTER_PHONE",
  // DEMO / review company allowlist — must survive ensure-localstack-env rewrites (deny-by-default).
  "WHATSAPP_EMBEDDED_SIGNUP_ALLOWED_COMPANY_IDS",
  // Evolution API WhatsApp (local QR) — survive ensure-localstack-env rewrites.
  "EVOLUTION_WHATSAPP_ENABLED",
  "EVOLUTION_API_BASE_URL",
  "EVOLUTION_API_KEY",
  "EVOLUTION_WEBHOOK_BASE_URL",
  // Messenger / Pages / Instagram Login — must survive ensure-localstack-env rewrites.
  "META_PAGES_OAUTH_ENABLED",
  "META_PAGES_OAUTH_APP_ID",
  "META_PAGES_OAUTH_APP_SECRET",
  "META_PAGES_OAUTH_ALLOWED_COMPANY_IDS",
  "META_PAGES_OAUTH_GRAPH_VERSION",
  "VITE_META_PAGES_OAUTH_ENABLED",
  "META_MESSENGER_OAUTH_ENABLED",
  "META_MESSENGER_OAUTH_APP_ID",
  "META_MESSENGER_OAUTH_APP_SECRET",
  "META_MESSENGER_OAUTH_ALLOWED_COMPANY_IDS",
  "META_MESSENGER_OAUTH_REDIRECT_URI",
  "META_MESSENGER_OAUTH_GRAPH_VERSION",
  "VITE_META_MESSENGER_OAUTH_ENABLED",
  "META_INSTAGRAM_LOGIN_ENABLED",
  "META_INSTAGRAM_LOGIN_APP_ID",
  "META_INSTAGRAM_LOGIN_APP_SECRET",
  "META_INSTAGRAM_LOGIN_ALLOWED_COMPANY_IDS",
  "META_INSTAGRAM_LOGIN_REDIRECT_URI",
  "META_INSTAGRAM_LOGIN_GRAPH_VERSION",
  "VITE_META_INSTAGRAM_LOGIN_ENABLED",
  "META_OAUTH_PUBLIC_API_BASE_URL",
];

const lines = [
  "# AUTO-GENERATED by scripts/ensure-localstack-env.mjs — DO NOT COMMIT",
  "# Local Supabase profile (VALUEOR_ENV=local). Root `.env` is left untouched.",
  "VALUEOR_ENV=local",
  "NODE_ENV=development",
  `PORT=${listenPort}`,
  "",
  `SUPABASE_URL=${apiUrl}`,
  `VITE_SUPABASE_URL=${apiUrl}`,
  `SUPABASE_ANON_KEY=${anonKey}`,
  `SUPABASE_PUBLISHABLE_KEY=${publishableKey}`,
  `VITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}`,
  `SUPABASE_SERVICE_ROLE_KEY=${serviceRoleKey}`,
  `SUPABASE_SECRET_KEY=${serviceRoleKey}`,
  "",
  `DATABASE_URL=${dbUrl}`,
  "# Do not set SUPABASE_PROJECT_REF / SUPABASE_DB_PASSWORD in local mode.",
  "",
  `VITE_API_SERVER_URL=${apiServerUrl}`,
  "VITE_APP_ORIGIN=http://localhost:5180",
  "FRONTEND_ORIGIN=http://localhost:5180",
  "LOGIN_APP_URL=http://localhost:5180",
  "",
  "# Local-only: AI catalog search may use product aliases (migration 422). Off in production by default.",
  "VALUEOR_PRODUCT_ALIAS_SEARCH=true",
  "# Local-only: auto-generate product aliases via platform AI after create/update. Off in production by default.",
  "VALUEOR_PRODUCT_ALIAS_GENERATION=true",
  "VITE_VALUEOR_PRODUCT_ALIAS_GENERATION=true",
  "",
  "# Local-only: WhatsApp Embedded Signup UI (Option A Coexistence + Option B Cloud API).",
  "# Server WHATSAPP_* flags stay false until Development Meta App ID/Config/Secret exist.",
  // VITE flags default on for dual-option UI; server flags preserved below when set.
  "VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED=true",
  "VITE_WHATSAPP_COEXISTENCE_ENABLED=true",
  "",
  "# Local-only: run sales follow-up worker ticks. ALLOW_SEND stays false — no real customer sends.",
  "SALES_FOLLOW_UP_WORKER_ENABLED=true",
  "SALES_FOLLOW_UP_WORKER_ALLOW_SEND=false",
  "SALES_FOLLOW_UP_WORKER_INTERVAL_MS=60000",
  "",
];

lines.push("# Preserved Development Meta Embedded Signup keys (from prior .env.localstack).");
lines.push("# Owner supplies APP_SECRET + CONFIG_ID; never commit secrets.");
for (const key of PRESERVED_META_KEYS) {
  const value = String(priorLocalstack[key] ?? "").trim();
  if (value) {
    lines.push(`${key}=${value}`);
  }
}
if (!String(priorLocalstack.WHATSAPP_EMBEDDED_SIGNUP_ENABLED ?? "").trim()) {
  lines.push("WHATSAPP_EMBEDDED_SIGNUP_ENABLED=false");
}
if (!String(priorLocalstack.WHATSAPP_COEXISTENCE_ENABLED ?? "").trim()) {
  lines.push("WHATSAPP_COEXISTENCE_ENABLED=false");
}
if (!String(priorLocalstack.WHATSAPP_EMBEDDED_SIGNUP_AUTO_SUBSCRIBE ?? "").trim()) {
  lines.push("WHATSAPP_EMBEDDED_SIGNUP_AUTO_SUBSCRIBE=false");
}
if (!String(priorLocalstack.WHATSAPP_EMBEDDED_SIGNUP_ALLOW_PRODUCTION_SUBSCRIBE ?? "").trim()) {
  lines.push("WHATSAPP_EMBEDDED_SIGNUP_ALLOW_PRODUCTION_SUBSCRIBE=false");
}
lines.push("");

// Preserve per-developer tunnel bases from `.env.local.integration` (never production).
const integration = readLocalIntegrationEnv(projectRoot);
const integrationWebhookBase = resolveLocalPublicWebhookBase(integration);
if (integrationWebhookBase && !isProductionWebhookUrl(integrationWebhookBase)) {
  lines.push("# From .env.local.integration (per-developer LOCAL tunnel — not webhook.valueor.org).");
  lines.push(`PUBLIC_WEBHOOK_BASE_URL=${integrationWebhookBase}`);
  lines.push(`WEBHOOK_BASE_URL=${integrationWebhookBase}`);
  lines.push(`VITE_WEBHOOK_BASE_URL=${integrationWebhookBase}`);
  if (integration.LOCAL_INTEGRATION_ENABLED?.trim()) {
    lines.push(`LOCAL_INTEGRATION_ENABLED=${integration.LOCAL_INTEGRATION_ENABLED.trim()}`);
  }
  if (integration.ALLOW_LOCAL_EXTERNAL_OUTBOUND?.trim()) {
    lines.push(`ALLOW_LOCAL_EXTERNAL_OUTBOUND=${integration.ALLOW_LOCAL_EXTERNAL_OUTBOUND.trim()}`);
  }
  lines.push("");
} else {
  lines.push("# Webhook bases intentionally unset — do not default to webhook.valueor.org.");
  lines.push("# Set a developer tunnel in .env.local.integration (see docs/operations/local-integration-tunnel.md).");
  lines.push("# WEBHOOK_BASE_URL=");
  lines.push("# VITE_WEBHOOK_BASE_URL=");
  lines.push("# PUBLIC_WEBHOOK_BASE_URL=");
  lines.push("");
}

lines.push("# Local Quote Delivery verification — Fake Provider inside QuoteSendService only.");
lines.push("# No SMTP/Meta. Does NOT bypass assertLocalExternalOutboundAllowed.");
lines.push("VALUEOR_QUOTE_SEND_FAKE_PROVIDER=1");
lines.push("VALUEOR_QUOTE_SEND_FAKE_MODE=success");
lines.push("");
lines.push("SESSION_SECRET=dev-secret-change-me");
lines.push("INTERNAL_API_KEY=dev-internal-api-key");
lines.push("");
lines.push("# Contabo first-party auth is always enabled in this baseline. Local-only secret.");
lines.push("# Preserved across ensure rewrites. Never copy Production FIRST_PARTY_AUTH_SECRET.");
lines.push(`FIRST_PARTY_AUTH_SECRET=${firstPartyAuthSecret}`);
lines.push("VALUEOR_AUTH_HOST_ROOT=localhost");
lines.push("VALUEOR_TOPOLOGY=local");
lines.push(`VALUEOR_FILE_STORAGE_ROOT=${resolve(projectRoot, ".local-storage")}`);
lines.push("");
lines.push("# Keep outbound / live gates off for Local unless intentionally testing.");
lines.push("APPOINTMENT_REMINDER_ALLOW_SEND=false");
lines.push("APPOINTMENT_REMINDER_WORKER_ENABLED=false");
lines.push("VALUEOR_EMAIL_SEND_ENABLED=false");
lines.push("EMBEDDING_WORKER_ENABLED=false");
lines.push("EMAIL_POLL_WORKER_ENABLED=false");
lines.push("BILLING_LIFECYCLE_WORKER_ENABLED=false");
lines.push("BILLING_LIFECYCLE_WORKER_CONFIRMED=false");
// Keep an intentional local true so a login-app restart does not silence inbound AI replies.
const priorExecuteAi = String(priorLocalstack.WEBHOOK_EXECUTE_AI ?? "").trim().toLowerCase();
lines.push(`WEBHOOK_EXECUTE_AI=${priorExecuteAi === "true" ? "true" : "false"}`);
lines.push("ALLOW_LOCAL_EXTERNAL_OUTBOUND=0");
if (!integrationWebhookBase) {
  // No developer tunnel: bind webhook bases to Local API only (never production).
  lines.push(`WEBHOOK_BASE_URL=${apiServerUrl}`);
  lines.push(`VITE_WEBHOOK_BASE_URL=${apiServerUrl}`);
  lines.push(`PUBLIC_WEBHOOK_BASE_URL=${apiServerUrl}`);
}
lines.push("");
lines.push("# LOCAL-ONLY crypto secret for platform_ai_settings / WhatsApp pgp_sym_encrypt.");
lines.push("# Never copy production values. Synced into local DB by this script.");
lines.push(`PLATFORM_AI_CRYPTO_SECRET=${platformAiCryptoSecret}`);
lines.push("");

writeFileSync(localstackPath, `${lines.join("\n")}\n`, "utf8");
console.log(`Wrote ${localstackPath}`);

try {
  await syncPlatformCryptoSecretToLocalDb(dbUrl, platformAiCryptoSecret);
  console.log(
    `Local platform crypto secret OK (source=${cryptoResolved.source}, synced → platform_ai_settings.crypto_secret)`,
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Failed to sync PLATFORM_AI_CRYPTO_SECRET into local platform_ai_settings:");
  console.error(`  ${message}`);
  process.exit(1);
}

process.env.VALUEOR_ENV = "local";
const env = loadProjectEnv(projectRoot, {
  hydrateProcessEnv: false,
  mergeProcessEnv: false,
  assertSafety: true,
});

const validation = validateApiServerEnv(env);
if (!validation.ok) {
  console.error("LOCAL ENVIRONMENT SAFETY CHECK FAILED");
  console.error(`Missing after bootstrap: ${validation.missing.join(", ")}`);
  process.exit(1);
}

assertLocalEnvironmentSafety(env);
assertNoServerSecretsInViteEnv({
  VITE_SUPABASE_URL: env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: env.VITE_SUPABASE_PUBLISHABLE_KEY,
  VITE_API_SERVER_URL: env.VITE_API_SERVER_URL,
  VITE_APP_ORIGIN: env.VITE_APP_ORIGIN,
  VITE_WEBHOOK_BASE_URL: env.VITE_WEBHOOK_BASE_URL,
});

if (!existsSync(localstackPath)) {
  console.error("Failed to create .env.localstack");
  process.exit(1);
}

console.log("Localstack environment OK (VALUEOR_ENV=local)");
console.log(`  SUPABASE_URL → ${env.SUPABASE_URL}`);
console.log(`  DATABASE_URL → local Postgres @ 127.0.0.1:54322`);
console.log(`  VITE_API_SERVER_URL → ${env.VITE_API_SERVER_URL}`);
console.log(`  VITE_APP_ORIGIN → ${env.VITE_APP_ORIGIN}`);
console.log(`  PLATFORM_AI_CRYPTO_SECRET → configured (len=${platformAiCryptoSecret.length}, value not printed)`);
