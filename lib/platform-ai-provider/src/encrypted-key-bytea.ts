/**
 * PostgREST stores bytea from a hex string (`\x...`).
 * Supabase clients may return the encrypt RPC result as hex, base64, raw bytes,
 * or a JSON Buffer. Inserting the JSON form stores unreadable ciphertext.
 */
export function encryptedKeyToPostgresBytea(value: unknown): string {
  const bytes = decodeEncryptedKeyBytes(value);
  if (!bytes || bytes.length === 0) {
    throw new Error("Encrypted provider key is missing.");
  }
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `\\x${hex}`;
}

function decodeEncryptedKeyBytes(value: unknown): Uint8Array | null {
  if (value == null) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value) && value.every((item) => Number.isInteger(item) && item >= 0 && item <= 255)) {
    return Uint8Array.from(value as number[]);
  }
  if (typeof value === "object") {
    const record = value as { type?: unknown; data?: unknown };
    if (record.type === "Buffer" && Array.isArray(record.data)) {
      return decodeEncryptedKeyBytes(record.data);
    }
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      return decodeEncryptedKeyBytes(JSON.parse(trimmed) as unknown);
    } catch {
      return null;
    }
  }
  if (/^\\x[0-9a-fA-F]+$/.test(trimmed) && trimmed.length % 2 === 0) {
    return hexToBytes(trimmed.slice(2));
  }
  return base64ToBytes(trimmed);
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function base64ToBytes(value: string): Uint8Array | null {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 === 1) return null;
  try {
    const binary = globalThis.atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}
