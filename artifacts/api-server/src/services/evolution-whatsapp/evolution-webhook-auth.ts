import { timingSafeEqual } from "node:crypto";

function normalizeSecret(value: unknown): string {
  return String(value ?? "").trim();
}

function secretsEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Read presented Evolution webhook secret from common header names. */
export function readEvolutionWebhookPresentedSecret(
  headers: Record<string, unknown> | undefined,
): string {
  if (!headers || typeof headers !== "object") return "";
  const pick = (...names: string[]): string => {
    for (const name of names) {
      const raw = headers[name] ?? headers[name.toLowerCase()];
      if (typeof raw === "string" && raw.trim()) return raw.trim();
      if (Array.isArray(raw) && typeof raw[0] === "string" && raw[0].trim()) return raw[0].trim();
    }
    return "";
  };

  const direct = pick("apikey", "x-evolution-secret", "x-api-key", "x-webhook-secret");
  if (direct) return direct;

  const authorization = pick("authorization");
  if (!authorization) return "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? "";
}

export type EvolutionWebhookAuthResult =
  | { ok: true; mode: "unconfigured" | "matched" }
  | { ok: false; code: "missing_secret" | "invalid_secret" };

/**
 * When instance token and/or EVOLUTION_WEBHOOK_SECRET are configured, require a
 * matching header. When neither is set, allow (Contabo readiness / pre-connect).
 */
export function assertEvolutionWebhookSecret(input: {
  presentedSecret: string;
  instanceToken?: string | null;
  envSecret?: string | null;
}): EvolutionWebhookAuthResult {
  const expected = [normalizeSecret(input.instanceToken), normalizeSecret(input.envSecret)].filter(
    Boolean,
  );
  if (expected.length === 0) return { ok: true, mode: "unconfigured" };

  const presented = normalizeSecret(input.presentedSecret);
  if (!presented) return { ok: false, code: "missing_secret" };
  if (!expected.some((secret) => secretsEqual(secret, presented))) {
    return { ok: false, code: "invalid_secret" };
  }
  return { ok: true, mode: "matched" };
}
