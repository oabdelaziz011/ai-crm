/**
 * Browser-side Embedded Signup / Coexistence feature gates.
 *
 * Dual-flag model (intentional):
 * - UI bake: `VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED` (this module)
 * - API runtime: `WHATSAPP_EMBEDDED_SIGNUP_ENABLED` (+ company allowlist)
 *
 * Self-serve Connect UI only appears when the VITE bake flag is true.
 * API calls still fail closed if the server master flag/allowlist deny the company.
 * Production mismatch (server true / VITE false) hides UI without breaking Meta Cloud send/receive.
 */

export function envFlagTrue(value: unknown): boolean {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

type ViteEnvLike = {
  VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED?: unknown;
  VITE_WHATSAPP_COEXISTENCE_ENABLED?: unknown;
};

function readViteEnv(): ViteEnvLike {
  if (typeof import.meta !== "undefined" && import.meta.env && typeof import.meta.env === "object") {
    return import.meta.env as ViteEnvLike;
  }
  return {};
}

/**
 * Browser-side gate for Embedded Signup UI. Default false (missing/empty/invalid → off).
 * Server still enforces WHATSAPP_EMBEDDED_SIGNUP_ENABLED independently.
 */
export function isWhatsAppEmbeddedSignupUiEnabled(
  env: ViteEnvLike = readViteEnv(),
): boolean {
  return envFlagTrue(env.VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED);
}

/**
 * Coexistence extras plumbing only. Default false.
 * Does not generate QR codes — Meta owns that UI.
 */
export function isWhatsAppCoexistenceUiEnabled(
  env: ViteEnvLike = readViteEnv(),
): boolean {
  return envFlagTrue(env.VITE_WHATSAPP_COEXISTENCE_ENABLED);
}
