export type DefaultLeadSource = {
  name: string;
  slug: string;
  channelType: string;
};

/** Canonical CRM sources. Channel sources are recorded from the inbound conversation channel. */
export const DEFAULT_LEAD_SOURCES: readonly DefaultLeadSource[] = [
  { name: "Website", slug: "website", channelType: "web" },
  { name: "Referral", slug: "referral", channelType: "referral" },
  { name: "Email", slug: "email", channelType: "email" },
  { name: "Phone", slug: "phone", channelType: "phone" },
  { name: "WhatsApp", slug: "whatsapp", channelType: "whatsapp" },
  { name: "Instagram", slug: "instagram", channelType: "instagram" },
  { name: "Messenger", slug: "messenger", channelType: "messenger" },
  { name: "Facebook", slug: "facebook", channelType: "facebook" },
];

const CHANNEL_TO_SOURCE_SLUG: Record<string, string> = {
  whatsapp: "whatsapp",
  instagram: "instagram",
  facebook: "facebook",
  messenger: "messenger",
  facebook_messenger: "messenger",
  email: "email",
  phone: "phone",
  sms: "phone",
  web: "website",
  website: "website",
  webchat: "website",
  web_chat: "website",
};

export function normalizeLeadSourceKey(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

export function leadSourceSlugForChannel(channel: string | null | undefined): string | null {
  const key = normalizeLeadSourceKey(channel);
  if (!key || key === "unknown") return null;
  return CHANNEL_TO_SOURCE_SLUG[key] ?? (DEFAULT_LEAD_SOURCES.some((source) => source.slug === key) ? key : null);
}

export function missingDefaultLeadSources(
  existing: ReadonlyArray<{ slug?: string | null; name?: string | null }>,
): DefaultLeadSource[] {
  const seen = new Set<string>();
  for (const source of existing) {
    const slug = normalizeLeadSourceKey(source.slug);
    const name = normalizeLeadSourceKey(source.name);
    if (slug) seen.add(slug);
    if (name) seen.add(name);
  }
  return DEFAULT_LEAD_SOURCES.filter((source) => !seen.has(source.slug) && !seen.has(normalizeLeadSourceKey(source.name)));
}

export function findLeadSourceForChannel<T extends { slug?: string | null; channelType?: string | null; isActive?: boolean }>(
  sources: readonly T[],
  channel: string | null | undefined,
): T | null {
  const slug = leadSourceSlugForChannel(channel);
  if (!slug) return null;
  const active = sources.filter((source) => source.isActive !== false);
  return (
    active.find((source) => normalizeLeadSourceKey(source.slug) === slug) ??
    active.find((source) => normalizeLeadSourceKey(source.channelType) === slug) ??
    active.find((source) => normalizeLeadSourceKey(source.channelType) === normalizeLeadSourceKey(channel)) ??
    null
  );
}
