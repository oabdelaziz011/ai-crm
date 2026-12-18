/**
 * Hostname checks for the single-VPS production layout.
 * Names problems only. Does not read or return secret values.
 */
import {
  isLocalDatabaseUrl,
  isRecordedProductionDatabaseUrl,
  isRecordedProductionSupabaseUrl,
  isSelfhostSupabaseTopology,
  isSelfhostSupabaseUrl,
} from "./env-mode.mjs";
import { productionRuntimeProblems } from "./production-runtime.mjs";

/** Canonical public URLs for the Hetzner Nginx cutover. Frontend may be app or www during migration. */
export const VPS_PUBLIC_URLS = {
  VITE_APP_ORIGIN: "https://app.valueor.org",
  FRONTEND_ORIGIN: "https://app.valueor.org",
  VITE_SITE_URL: "https://app.valueor.org",
  VITE_API_SERVER_URL: "https://api.valueor.org",
  WEBHOOK_BASE_URL: "https://webhook.valueor.org",
  VITE_WEBHOOK_BASE_URL: "https://webhook.valueor.org",
  PUBLIC_WEBHOOK_BASE_URL: "https://webhook.valueor.org",
};

export const VPS_FRONTEND_ORIGINS = new Set([
  "https://app.valueor.org",
  "https://www.valueor.org",
  // Contabo first-party apex is also a live public origin.
  "https://valueor.org",
]);

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{ topology?: string }} [options]
 * @returns {string[]}
 */
export function vpsProcessProblems(env, options = {}) {
  const topology = String(options.topology || env.VALUEOR_TOPOLOGY || "").trim();
  const selfhost = topology === "selfhost-supabase" || topology === "first-party-contabo" || isSelfhostSupabaseTopology(env);
  const problems = productionRuntimeProblems(env, { ...options, topology: selfhost ? "selfhost-supabase" : topology });
  for (const key of ["VITE_APP_ORIGIN", "FRONTEND_ORIGIN", "VITE_SITE_URL"]) {
    const actual = String(env[key] ?? "").trim().replace(/\/+$/, "");
    // Contabo first-party units may omit FE origin keys; public redirects still use nginx.
    if (!actual && selfhost) continue;
    if (!VPS_FRONTEND_ORIGINS.has(actual)) {
      problems.push(`${key} must be https://app.valueor.org, https://www.valueor.org, or https://valueor.org.`);
    }
  }
  for (const [key, expected] of Object.entries(VPS_PUBLIC_URLS)) {
    if (key === "VITE_APP_ORIGIN" || key === "FRONTEND_ORIGIN" || key === "VITE_SITE_URL") continue;
    const actual = String(env[key] ?? "").trim().replace(/\/+$/, "");
    if (!actual && selfhost) continue;
    if (actual !== expected) problems.push(`${key} must be ${expected}.`);
  }
  for (const key of ["SUPABASE_URL", "VITE_SUPABASE_URL"]) {
    const value = String(env[key] ?? "").trim();
    if (selfhost) {
      if (value && !isSelfhostSupabaseUrl(value)) {
        problems.push(`${key} must be Contabo self-host (https://supabase.valueor.org or http://127.0.0.1:8000).`);
      }
      continue;
    }
    if (value && !isRecordedProductionSupabaseUrl(value)) {
      problems.push(`${key} must be the recorded hosted Production project.`);
    }
  }
  if (env.DATABASE_URL?.trim()) {
    if (selfhost) {
      if (!isLocalDatabaseUrl(env.DATABASE_URL) && !/127\.0\.0\.1|localhost/i.test(String(env.DATABASE_URL))) {
        problems.push("DATABASE_URL must target loopback self-hosted Postgres for selfhost-supabase.");
      }
    } else if (isLocalDatabaseUrl(env.DATABASE_URL) || !isRecordedProductionDatabaseUrl(env.DATABASE_URL)) {
      problems.push("DATABASE_URL must be the hosted Supabase database.");
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (!/localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal|:54321\b|:54322\b/i.test(String(value ?? ""))) {
      continue;
    }
    if (selfhost && (key === "DATABASE_URL" || key === "SUPABASE_URL" || key === "VITE_SUPABASE_URL")) continue;
    problems.push(`${key} contains a local address.`);
  }
  return [...new Set(problems)];
}
