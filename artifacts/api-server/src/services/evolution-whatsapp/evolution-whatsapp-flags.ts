/** Server-side Evolution WhatsApp feature gate (local-first). */

export function isEvolutionWhatsAppEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = String(env.EVOLUTION_WHATSAPP_ENABLED ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function resolveEvolutionApiBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = String(env.EVOLUTION_API_BASE_URL ?? "http://127.0.0.1:8080").trim();
  return raw.replace(/\/+$/, "") || "http://127.0.0.1:8080";
}

export function resolveEvolutionApiKey(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return String(env.EVOLUTION_API_KEY ?? "").trim();
}

export function buildEvolutionInstanceName(companyId: string): string {
  const compact = companyId.replace(/-/g, "").toLowerCase();
  return `valueor_${compact.slice(0, 24)}`;
}
