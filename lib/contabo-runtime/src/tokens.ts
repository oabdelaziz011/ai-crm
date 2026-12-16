import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type AccessTokenClaims = {
  sub: string;
  role: "authenticated";
  email: string;
  companyId: string | null;
  sessionId: string;
  exp: number;
  iat: number;
};

function base64Url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function issueAccessToken(secret: string, claims: Omit<AccessTokenClaims, "iat" | "exp" | "role">, ttlSeconds = 900): string {
  if (!secret || secret.length < 32) {
    throw new Error("FIRST_PARTY_AUTH_SECRET must be at least 32 characters.");
  }
  const now = Math.floor(Date.now() / 1000);
  const body: AccessTokenClaims = {
    ...claims,
    role: "authenticated",
    iat: now,
    exp: now + ttlSeconds,
  };
  const encoded = base64Url(JSON.stringify(body));
  return `v1.${encoded}.${sign(secret, encoded)}`;
}

export function verifyAccessToken(secret: string, token: string): AccessTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const encoded = parts[1] ?? "";
  const signature = parts[2] ?? "";
  const expected = sign(secret, encoded);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as AccessTokenClaims;
    if (!claims.sub || claims.role !== "authenticated" || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

export function createRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashOpaqueToken(token) };
}

export function hashOpaqueToken(token: string): string {
  return createHmac("sha256", "valueor-opaque-token").update(token).digest("hex");
}

export function createEmailToken(): { token: string; hash: string } {
  return createRefreshToken();
}
