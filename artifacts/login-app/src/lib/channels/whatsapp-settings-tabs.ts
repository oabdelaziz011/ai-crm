/**
 * WhatsApp Settings internal tabs — overview, business profile, Meta Cloud, Evolution.
 */

export const WHATSAPP_SETTINGS_TAB_IDS = ["overview", "profile", "meta", "evolution"] as const;

export type WhatsAppSettingsTabId = (typeof WHATSAPP_SETTINGS_TAB_IDS)[number];

const TAB_SET = new Set<string>(WHATSAPP_SETTINGS_TAB_IDS);

export function isWhatsAppSettingsTab(tab: string): tab is WhatsAppSettingsTabId {
  return TAB_SET.has(tab);
}

export function parseWhatsAppSettingsTab(raw: string | null | undefined): WhatsAppSettingsTabId {
  if (!raw) return "overview";
  if (isWhatsAppSettingsTab(raw)) return raw;
  return "overview";
}

export function resolveWhatsAppSettingsTab(input: {
  search: string;
  hash?: string | null;
}): WhatsAppSettingsTabId {
  const query = input.search.startsWith("?") ? input.search.slice(1) : input.search;
  const params = new URLSearchParams(query);
  const fromQuery = params.get("tab");
  if (fromQuery) return parseWhatsAppSettingsTab(fromQuery);
  const hash = (input.hash ?? "").replace(/^#/, "");
  if (hash === "evolution") return "evolution";
  if (hash === "meta") return "meta";
  if (hash === "profile") return "profile";
  if (hash === "overview") return "overview";
  return "overview";
}

/** Nest-safe href for WhatsApp Settings local tabs (wouter `~` absolute). */
export function whatsappSettingsTabHref(tab: WhatsAppSettingsTabId | string): string {
  const canonical = parseWhatsAppSettingsTab(tab);
  return `~/dashboard/settings/whatsapp?tab=${canonical}`;
}

export type ActiveWhatsAppProvider = "meta_cloud" | "evolution_api" | "none";
