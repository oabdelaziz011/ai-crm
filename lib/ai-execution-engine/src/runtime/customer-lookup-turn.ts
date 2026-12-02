/**
 * Deterministic customer lookup routing for Sales agents.
 * Keeps CRM search off the product catalog path.
 */
import type { SalesToolRoute } from "./sales-conversation-turn.js";
import { detectCustomerLanguage } from "./customer-language.js";

type LookupLanguage = "ar" | "en" | "de";

/** Customer CRM lookup (not catalog / not address delivery). */
export function looksLikeCustomerLookup(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Catalog / product asks must stay on search_products.
  if (
    /(?:بكام|سعر|price|sku|منتج|كرسي|جزمة|شوز|catalog|product)\b/iu.test(trimmed) &&
    !/(?:عميل|زبون|customer|client|kontakt)\b/iu.test(trimmed)
  ) {
    return false;
  }
  return (
    /\b(?:search|find|look\s*up|lookup)\s+(?:(?:the|a|an)\s+)?(?:customer|client|contact)\b/iu.test(
      trimmed,
    ) ||
    /\b(?:customer|client)\s+(?:search|lookup|find)\b/iu.test(trimmed) ||
    /(?:دور|دوّر|دوري|ابحث|فتش)\s*(?:على\s*|عن\s*)?(?:العميل|زبون|الزبون)/iu.test(trimmed) ||
    /(?:فين|وين)\s+(?:العميل|الزبون)/iu.test(trimmed) ||
    /(?:kunde|kundin)\s+(?:suchen|finden)|suche\s+(?:den\s+)?kunden/iu.test(trimmed) ||
    /(?:العميل|الزبون)\s+(?:اسمه|رقمه|رقم)/iu.test(trimmed)
  );
}

export function extractCustomerLookupQuery(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const patterns = [
    /(?:دور|دوّر|دوري|ابحث|فتش)\s*(?:على\s*|عن\s*)?(?:العميل|زبون|الزبون)\s*(.+)$/iu,
    /(?:فين|وين)\s+(?:العميل|الزبون)\s*(.+)$/iu,
    /\b(?:search|find|look\s*up|lookup)\s+(?:(?:the|a|an)\s+)?(?:customer|client|contact)\s+(.+)$/iu,
    /\b(?:customer|client)\s+(?:named|name|called)?\s*[:=]?\s*(.+)$/iu,
    /(?:kunde|kundin)\s+(?:suchen|finden)?\s*(.+)$/iu,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(trimmed);
    const raw = match?.[1]?.trim();
    if (!raw) continue;
    const cleaned = raw
      .replace(/^(?:اسمه|اسمها|رقمه|رقمها|or|أو|و)\s+/iu, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 2) return cleaned.slice(0, 120);
  }
  // Fallback: phone-only or bare name after stripping lookup verbs.
  const phone = trimmed.match(/(?:\+?20)?0?1[0125]\d{8}/)?.[0];
  if (phone) return phone;
  return null;
}

function languageOf(text: string): LookupLanguage {
  return detectCustomerLanguage(text) ?? "ar";
}

export async function tryCustomerLookupTurn(input: {
  text: string;
  allowedToolKeys: readonly string[];
  route: SalesToolRoute;
}): Promise<string | null> {
  const text = input.text.trim();
  if (!text || !looksLikeCustomerLookup(text)) return null;
  const language = languageOf(text);
  if (!input.allowedToolKeys.includes("search_customer")) {
    return language === "en"
      ? "Customer lookup is not available on this assistant right now."
      : language === "de"
        ? "Kundensuche ist für diesen Assistenten gerade nicht verfügbar."
        : "البحث عن العميل مش متاح على المساعد دلوقتي.";
  }

  const query = extractCustomerLookupQuery(text);
  if (!query) {
    return language === "en"
      ? "Which customer should I look up? Send a name or mobile number."
      : language === "de"
        ? "Welchen Kunden soll ich suchen? Name oder Handynummer schicken."
        : "دور على أنهي عميل؟ ابعت الاسم أو رقم الموبايل.";
  }

  const result = await input.route("search_customer", { query, limit: 5 });
  if (result.status === "failed") {
    return language === "en"
      ? "I could not search customers right now. Please try again."
      : language === "de"
        ? "Kundensuche ist gerade fehlgeschlagen. Bitte erneut versuchen."
        : "مقدرتش أبحث عن العملاء دلوقتي. جرّب تاني.";
  }

  const output = result.output ?? {};
  const customers = Array.isArray(output.customers)
    ? output.customers
    : Array.isArray(output.results)
      ? output.results
      : [];
  if (customers.length === 0) {
    return language === "en"
      ? `No customer matched «${query}». I will not invent customer details.`
      : language === "de"
        ? `Kein Kunde passt zu «${query}». Ich erfinde keine Kundendaten.`
        : `ملقتش عميل مطابق لـ «${query}». مش هخترع بيانات عميل.`;
  }

  const lines = customers.slice(0, 5).map((row) => {
    const record = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
    const name = String(record.name ?? record.displayName ?? "").trim() || "—";
    const phone = String(record.phoneE164 ?? record.phone ?? "").trim();
    return phone ? `- ${name} (${phone})` : `- ${name}`;
  });

  if (language === "en") {
    return `Customer lookup results:\n${lines.join("\n")}`;
  }
  if (language === "de") {
    return `Kundensuche:\n${lines.join("\n")}`;
  }
  return `نتائج البحث عن العميل:\n${lines.join("\n")}`;
}
