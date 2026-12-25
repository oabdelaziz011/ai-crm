import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const REPLAY_INFO = "valueor.refresh-replay.v1";

export type RefreshReplayPayload = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; email: string; companyId: string | null; isSuperAdmin: boolean };
  verificationRequired: boolean;
  graceEndsAt: string | null;
  successorSessionId: string;
};

function replayKey(secret: string): Buffer {
  if (!secret || secret.length < 32) {
    throw new Error("refresh_replay_key_unavailable");
  }
  return Buffer.from(hkdfSync("sha256", secret, "valueor-refresh-replay", REPLAY_INFO, 32));
}

export function encryptRefreshReplay(secret: string, sessionId: string, payload: RefreshReplayPayload): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", replayKey(secret), iv);
  cipher.setAAD(Buffer.from(sessionId, "utf8"));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptRefreshReplay(secret: string, sessionId: string, ciphertext: string): RefreshReplayPayload {
  const parts = ciphertext.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("malformed_replay_payload");
  const iv = Buffer.from(parts[1] ?? "", "base64url");
  const tag = Buffer.from(parts[2] ?? "", "base64url");
  const encrypted = Buffer.from(parts[3] ?? "", "base64url");
  if (iv.length !== 12 || tag.length !== 16 || encrypted.length === 0) {
    throw new Error("malformed_replay_payload");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", replayKey(secret), iv);
    decipher.setAAD(Buffer.from(sessionId, "utf8"));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(plain) as RefreshReplayPayload;
    if (!parsed?.refreshToken || !parsed.accessToken || !parsed.successorSessionId || !parsed.user?.id) {
      throw new Error("malformed_replay_payload");
    }
    return parsed;
  } catch (error) {
    if (error instanceof Error && error.message === "malformed_replay_payload") throw error;
    throw new Error("refresh_replay_decrypt_failed");
  }
}
