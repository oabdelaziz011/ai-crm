/**
 * Start Vite with VALUEOR_ENV-aware client env (default: local).
 * Syncs login-app/.env.local from `.env.localstack` in local mode — never production root `.env`.
 */
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertNoServerSecretsInViteEnv,
  isProductionSupabaseUrl,
  isProductionWebhookUrl,
  resolveValueorEnv,
  VALUEOR_ENV_LOCAL,
} from "../../../scripts/lib/env-mode.mjs";
import { resolveLocalBrowserApiOrigin } from "../../../scripts/lib/local-integration.mjs";

const loginAppRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = resolve(loginAppRoot, "../..");
const envLocalPath = resolve(loginAppRoot, ".env.local");
const httpOrigin = "http://localhost:5180";
/** Meta Allowed Domains often store https://localhost/ (no port). Default HTTPS binds :443. */
const DEFAULT_HTTPS_PORT = 443;
const FALLBACK_HTTPS_PORT = 5180;

function parseEnvFile(filePath) {
  const env = {};
  if (!existsSync(filePath)) return env;
  try {
    for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (!match) continue;
      env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    /* optional */
  }
  return env;
}

function envFlagTrue(raw) {
  const v = String(raw ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function argvFlagValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx < 0) return null;
  const next = process.argv[idx + 1];
  if (!next || next.startsWith("-")) return null;
  return next;
}

function buildHttpsOrigin(port) {
  return port === 443 ? "https://localhost" : `https://localhost:${port}`;
}

function canBindPort(port) {
  return new Promise((resolvePromise) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolvePromise(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolvePromise(true));
    });
  });
}

const wantsHttps =
  process.argv.includes("--https") ||
  process.argv.includes("--https-5180") ||
  envFlagTrue(process.env.LOGIN_APP_DEV_HTTPS) ||
  envFlagTrue(process.env.VITE_DEV_HTTPS);

const httpsPortFromArgs = process.argv.includes("--https-5180")
  ? FALLBACK_HTTPS_PORT
  : Number(argvFlagValue("--port") || process.env.LOGIN_APP_HTTPS_PORT || process.env.VITE_DEV_PORT || DEFAULT_HTTPS_PORT);

const httpsPort = Number.isFinite(httpsPortFromArgs) && httpsPortFromArgs > 0
  ? httpsPortFromArgs
  : DEFAULT_HTTPS_PORT;
const httpsOrigin = buildHttpsOrigin(httpsPort);
const vitePort = wantsHttps ? httpsPort : Number(process.env.VITE_DEV_PORT || process.env.FRONTEND_PORT || 5180);

const mode = resolveValueorEnv(process.env.VALUEOR_ENV || VALUEOR_ENV_LOCAL);
process.env.VALUEOR_ENV = mode;

if (wantsHttps) {
  const ensureCerts = spawnSync(
    process.execPath,
    [resolve(loginAppRoot, "scripts/ensure-local-https-certs.mjs")],
    { cwd: loginAppRoot, encoding: "utf8", stdio: "inherit" },
  );
  if (ensureCerts.status !== 0) {
    process.exit(ensureCerts.status ?? 1);
  }

  const free = await canBindPort(httpsPort);
  if (!free) {
    console.error(
      `Refusing to start HTTPS login-app: port ${httpsPort} is already in use.`,
    );
    console.error("No process was stopped. Free the port or use the 5180 fallback:");
    console.error("  pnpm --dir artifacts/login-app run dev:https:5180");
    process.exit(1);
  }
}

if (mode === VALUEOR_ENV_LOCAL) {
  const ensure = spawnSync(
    process.execPath,
    [resolve(projectRoot, "scripts/ensure-localstack-env.mjs")],
    { cwd: projectRoot, encoding: "utf8", stdio: "inherit" },
  );
  if (ensure.status !== 0) {
    process.exit(ensure.status ?? 1);
  }
}

const source =
  mode === VALUEOR_ENV_LOCAL
    ? parseEnvFile(resolve(projectRoot, ".env.localstack"))
    : parseEnvFile(resolve(projectRoot, ".env"));

const viteEnv = {
  VITE_SUPABASE_URL: source.VITE_SUPABASE_URL || source.SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY:
    source.VITE_SUPABASE_PUBLISHABLE_KEY ||
    source.SUPABASE_PUBLISHABLE_KEY ||
    source.SUPABASE_ANON_KEY,
  VITE_API_SERVER_URL:
    mode === VALUEOR_ENV_LOCAL
      ? resolveLocalBrowserApiOrigin(source.VITE_API_SERVER_URL)
      : source.VITE_API_SERVER_URL || undefined,
  VITE_APP_ORIGIN: wantsHttps
    ? httpsOrigin
    : source.VITE_APP_ORIGIN ||
      (mode === VALUEOR_ENV_LOCAL ? httpOrigin : source.FRONTEND_ORIGIN) ||
      httpOrigin,
  // Optional local-only feature flags (never force-enable in production mode).
  ...(source.VITE_VALUEOR_PRODUCT_ALIAS_GENERATION
    ? { VITE_VALUEOR_PRODUCT_ALIAS_GENERATION: source.VITE_VALUEOR_PRODUCT_ALIAS_GENERATION }
    : {}),
  ...(source.VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED
    ? { VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED: source.VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED }
    : {}),
  ...(source.VITE_WHATSAPP_COEXISTENCE_ENABLED
    ? { VITE_WHATSAPP_COEXISTENCE_ENABLED: source.VITE_WHATSAPP_COEXISTENCE_ENABLED }
    : {}),
  ...(source.VITE_META_MESSENGER_OAUTH_ENABLED
    ? { VITE_META_MESSENGER_OAUTH_ENABLED: source.VITE_META_MESSENGER_OAUTH_ENABLED }
    : {}),
  ...(source.VITE_META_INSTAGRAM_LOGIN_ENABLED
    ? { VITE_META_INSTAGRAM_LOGIN_ENABLED: source.VITE_META_INSTAGRAM_LOGIN_ENABLED }
    : {}),
  ...(source.VITE_META_PAGES_OAUTH_ENABLED
    ? { VITE_META_PAGES_OAUTH_ENABLED: source.VITE_META_PAGES_OAUTH_ENABLED }
    : {}),
};

if (source.VITE_WEBHOOK_BASE_URL || source.WEBHOOK_BASE_URL) {
  const webhook = source.VITE_WEBHOOK_BASE_URL || source.WEBHOOK_BASE_URL;
  if (!(mode === VALUEOR_ENV_LOCAL && isProductionWebhookUrl(webhook))) {
    viteEnv.VITE_WEBHOOK_BASE_URL = webhook;
  }
}

if (!viteEnv.VITE_SUPABASE_URL || !viteEnv.VITE_SUPABASE_PUBLISHABLE_KEY) {
  console.error(
    mode === VALUEOR_ENV_LOCAL
      ? "Missing local Supabase config. Run: node scripts/ensure-localstack-env.mjs"
      : "Missing Supabase config. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in project .env",
  );
  process.exit(1);
}

if (mode === VALUEOR_ENV_LOCAL && isProductionSupabaseUrl(viteEnv.VITE_SUPABASE_URL)) {
  console.error("LOCAL ENVIRONMENT SAFETY CHECK FAILED");
  console.error("  - VITE_SUPABASE_URL (production supabase.co host)");
  process.exit(1);
}

assertNoServerSecretsInViteEnv(viteEnv);

writeFileSync(
  envLocalPath,
  Object.entries(viteEnv)
    .filter(([, v]) => v != null && String(v).length > 0)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n") + "\n",
  "utf8",
);

const childEnv = {
  ...process.env,
  ...viteEnv,
  VALUEOR_ENV: mode,
  VITE_DEV_PORT: String(vitePort),
  FRONTEND_PORT: String(vitePort),
  ...(wantsHttps
    ? {
        LOGIN_APP_DEV_HTTPS: "true",
        VITE_DEV_HTTPS: "true",
        LOGIN_APP_HTTPS_PORT: String(httpsPort),
        LOGIN_APP_HTTPS_CERT: resolve(loginAppRoot, "certs/local/localhost.pem"),
        LOGIN_APP_HTTPS_KEY: resolve(loginAppRoot, "certs/local/localhost-key.pem"),
      }
    : {
        // Keep plain HTTP unless this process explicitly requested HTTPS.
        LOGIN_APP_DEV_HTTPS: "false",
        VITE_DEV_HTTPS: "false",
      }),
};
delete childEnv.VITE_SUPABASE_ANON_KEY;
delete childEnv.SUPABASE_SERVICE_ROLE_KEY;
delete childEnv.DATABASE_URL;
delete childEnv.SUPABASE_DB_PASSWORD;

if (wantsHttps) {
  console.log("");
  console.log(`login-app HTTPS enabled → open ${httpsOrigin}`);
  console.log(
    httpsPort === 443
      ? "Origin https://localhost matches Meta Allowed Domains entry https://localhost/"
      : `HTTPS fallback port ${httpsPort} — Meta Allowed Domains must include ${httpsOrigin}/ exactly if ports are preserved.`,
  );
  console.log("HTTP :5180 fallback: pnpm --dir artifacts/login-app run dev");
  console.log("HTTPS :5180 fallback: pnpm --dir artifacts/login-app run dev:https:5180");
  console.log("");
}

const viteArgs = [
  "vite",
  "--config",
  "vite.config.ts",
  "--host",
  "0.0.0.0",
  "--port",
  String(vitePort),
];
const child = spawn("pnpm", ["exec", ...viteArgs], {
  cwd: loginAppRoot,
  env: childEnv,
  stdio: "inherit",
  shell: process.platform === "win32",
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
