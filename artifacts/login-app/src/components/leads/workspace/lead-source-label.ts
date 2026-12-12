import type { TFunction } from "i18next";

export function normalizeLeadSourceKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Display a stored lead source in the active UI language. Stored names stay unchanged. */
export function translateLeadSourceLabel(
  t: TFunction,
  source: { name?: string | null; slug?: string | null; channelType?: string | null },
): string {
  const candidates = [source.slug, source.channelType, source.name]
    .map((value) => (value ? normalizeLeadSourceKey(value) : ""))
    .filter(Boolean);

  for (const key of candidates) {
    const translationKey = `leads.sources.${key}`;
    const translated = t(translationKey);
    if (translated !== translationKey) return translated;
  }

  const name = source.name?.trim();
  return name || "—";
}
