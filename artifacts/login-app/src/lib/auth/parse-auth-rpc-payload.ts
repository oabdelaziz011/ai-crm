import type { AuthBootstrapPayload } from "@/lib/auth/load-user-auth-context";
import { normalizeAuthBootstrapProfile } from "@/lib/auth/normalize-auth-bootstrap-profile";

function coerceRpcRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
    return {};
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

/** Test helper — mirrors load-user-auth-context parseRpcPayload without Supabase. */
export function parseRpcPayloadForTest(raw: unknown): AuthBootstrapPayload {
  const record = coerceRpcRecord(raw);
  const profile = normalizeAuthBootstrapProfile(record.profile);
  const company = (record.company as AuthBootstrapPayload["company"]) ?? null;
  const roles = Array.isArray(record.roles) ? (record.roles as AuthBootstrapPayload["roles"]) : [];
  const permissions = Array.isArray(record.permissions)
    ? (record.permissions as AuthBootstrapPayload["permissions"])
    : [];
  return { profile, company, roles, permissions };
}
