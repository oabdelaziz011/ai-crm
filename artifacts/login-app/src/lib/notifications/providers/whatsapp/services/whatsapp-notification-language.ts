/**
 * Notification language is independent of the dashboard UI language.
 * Meta sends only an approved language version. Evolution uses the same
 * preference order, then renders local text.
 */

export const NOTIFICATION_LANGUAGES = ["en", "ar", "de"] as const;
export type NotificationLanguage = (typeof NOTIFICATION_LANGUAGES)[number];

export function normalizeNotificationLanguage(value: string | null | undefined): NotificationLanguage | null {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return null;
  if (raw === "en" || raw.startsWith("en_") || raw.startsWith("en-")) return "en";
  if (raw === "ar" || raw.startsWith("ar_") || raw.startsWith("ar-")) return "ar";
  if (raw === "de" || raw.startsWith("de_") || raw.startsWith("de-")) return "de";
  return null;
}

export function metaLanguageCodeForNotificationLanguage(language: NotificationLanguage): string {
  return language === "en" ? "en_US" : language;
}

export function resolveNotificationLanguagePreference(input: {
  preferredLanguage?: string | null;
  restaurantDefaultLanguage?: string | null;
}): NotificationLanguage[] {
  const ordered: NotificationLanguage[] = [];
  for (const candidate of [
    normalizeNotificationLanguage(input.preferredLanguage),
    normalizeNotificationLanguage(input.restaurantDefaultLanguage),
    "en" as const,
  ]) {
    if (candidate && !ordered.includes(candidate)) ordered.push(candidate);
  }
  return ordered;
}

/**
 * Returns the first approved language in preference order.
 * English is used only when an approved English version exists.
 * Returns null when no approved version is available.
 */
export function resolveApprovedNotificationLanguage(input: {
  preferredLanguage?: string | null;
  restaurantDefaultLanguage?: string | null;
  approvedLanguages: Array<string | null | undefined>;
}): NotificationLanguage | null {
  const approved = new Set(
    input.approvedLanguages
      .map((language) => normalizeNotificationLanguage(language))
      .filter((language): language is NotificationLanguage => language != null),
  );
  for (const language of resolveNotificationLanguagePreference(input)) {
    if (approved.has(language)) return language;
  }
  return null;
}

export function isMetaTemplateActivatable(status: string | null | undefined): boolean {
  return String(status ?? "").trim().toUpperCase() === "APPROVED";
}
