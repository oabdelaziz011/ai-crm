export type PendingCompanyOnboardingRecord = {
  payload: Record<string, unknown>;
  branches: unknown[] | null;
};

const MAX_PENDING_ONBOARDING_CHARS = 20_000;

export function normalizePendingCompanyOnboarding(input: unknown): PendingCompanyOnboardingRecord | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as { payload?: unknown; branches?: unknown };
  const payload = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
    ? record.payload as Record<string, unknown>
    : input as Record<string, unknown>;
  const name = typeof payload.name === "string" ? payload.name.trim() : "";
  if (!name) return null;
  const branches = Array.isArray(record.branches) ? record.branches : null;
  const normalized = { payload: { ...payload, name }, branches };
  if (JSON.stringify(normalized).length > MAX_PENDING_ONBOARDING_CHARS) return null;
  return normalized;
}
