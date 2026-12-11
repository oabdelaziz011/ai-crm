/**
 * CI must not authenticate against hosted or Contabo Production Supabase.
 * Billing/runtime probes run only against disposable local Supabase (127.0.0.1).
 */

export function classifySupabaseGateTarget(url) {
  const raw = String(url ?? "").trim();
  if (!raw) return { ok: false, code: "missing_url", detail: "VITE_SUPABASE_URL is empty" };
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return { ok: false, code: "invalid_url", detail: "VITE_SUPABASE_URL is not a valid URL" };
  }
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") {
    return { ok: true, code: "local", host };
  }
  if (host.endsWith(".supabase.co") || host === "supabase.co") {
    return {
      ok: false,
      code: "hosted_supabase",
      host,
      detail:
        "Hosted *.supabase.co is forbidden in CI production-gate (egress quota / non-disposable). Use local Supabase on 127.0.0.1:54321.",
    };
  }
  if (host === "supabase.valueor.org" || host.endsWith(".valueor.org")) {
    return {
      ok: false,
      code: "production_supabase",
      host,
      detail:
        "Production / Contabo Supabase is forbidden in CI production-gate. Use an isolated local Supabase stack.",
    };
  }
  return {
    ok: false,
    code: "non_local",
    host,
    detail: `Unsupported Supabase host for CI gate: ${host}. Expected 127.0.0.1/localhost.`,
  };
}

export function assertCiProductionGateSupabaseTarget(env = process.env) {
  const ci = String(env.CI ?? "").trim().toLowerCase();
  if (!(ci === "1" || ci === "true" || ci === "yes")) {
    return { ok: true, skipped: true };
  }
  const classified = classifySupabaseGateTarget(env.VITE_SUPABASE_URL);
  if (!classified.ok) {
    const err = new Error(`[production-gate] ${classified.detail}`);
    err.code = classified.code;
    throw err;
  }
  return classified;
}
