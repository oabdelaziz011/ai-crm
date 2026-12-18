/** Decode first-party access-token claims without verifying the signature (UI gating only). */

export type FirstPartyAccessClaims = {
  sub: string | null;
  email: string | null;
  companyId: string | null;
  isSuperAdmin: boolean;
};

function decodePayload(token: string): Record<string, unknown> | null {
  if (!token.startsWith("v1.")) return null;
  const encoded = token.split(".")[1] ?? "";
  if (!encoded) return null;
  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(encoded.length / 4) * 4, "=");
    const json =
      typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function readFirstPartyAccessClaims(token: string | null | undefined): FirstPartyAccessClaims {
  const payload = token ? decodePayload(token) : null;
  if (!payload) {
    return { sub: null, email: null, companyId: null, isSuperAdmin: false };
  }
  return {
    sub: typeof payload.sub === "string" ? payload.sub : null,
    email: typeof payload.email === "string" ? payload.email : null,
    companyId: typeof payload.companyId === "string" && payload.companyId.trim() ? payload.companyId.trim() : null,
    isSuperAdmin: payload.isSuperAdmin === true,
  };
}
