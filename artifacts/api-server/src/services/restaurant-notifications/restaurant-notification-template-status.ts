/**
 * Classifies a company Meta template status before a restaurant notification send.
 * Only APPROVED is sendable. Pending states retry. Terminal Meta states do not send
 * and are not resubmitted by this classifier.
 */

export type RestaurantTemplateSendDecision =
  | { send: true; reason: null; retry: false }
  | { send: false; reason: string; retry: boolean };

const RETRYABLE = new Set(["", "NOT_CREATED", "UNKNOWN", "PENDING", "IN_APPEAL", "PENDING_DELETION"]);
const TERMINAL = new Set(["REJECTED", "PAUSED", "DISABLED", "DELETED", "ARCHIVED", "LIMIT_EXCEEDED", "LOCKED"]);

export const RESTAURANT_PROVIDER_SEND_STARTED = "provider_send_started";
export const RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN = "provider_acceptance_unknown";

export function restaurantProviderAcceptanceAmbiguous(error: string | null | undefined): boolean {
  const value = String(error ?? "").trim();
  return value === RESTAURANT_PROVIDER_SEND_STARTED || value === RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN;
}

export function classifyRestaurantTemplateSendStatus(
  status: string | null | undefined,
): RestaurantTemplateSendDecision {
  const value = String(status ?? "").trim().toUpperCase();
  if (value === "APPROVED") return { send: true, reason: null, retry: false };
  if (RETRYABLE.has(value)) {
    return { send: false, reason: value === "PENDING" || value === "IN_APPEAL" ? "template_pending" : "template_not_ready", retry: true };
  }
  if (TERMINAL.has(value)) {
    return { send: false, reason: `template_${value.toLowerCase()}`, retry: false };
  }
  return { send: false, reason: "template_not_approved", retry: false };
}

export function restaurantTemplateStatusForLanguage(
  rows: Array<{ purposeKey: string; languageCode: string; metaStatus: string }>,
  purpose: string,
  languageCode: string,
): string | null {
  const wanted = languageCode.trim().toLowerCase();
  const match = rows.find((row) => {
    if (row.purposeKey !== purpose) return false;
    const code = row.languageCode.trim().toLowerCase();
    return code === wanted || (wanted === "en_us" && code === "en") || (wanted === "en" && code === "en_us");
  });
  return match?.metaStatus ?? null;
}
