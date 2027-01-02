import { classifyRestaurantCustomerIntent } from "@workspace/ai-tool-router";
import type { RuntimeGatewayChatRequest } from "../ports/runtime-ports.js";
import {
  looksLikeRestaurantServiceDiscoveryQuestion,
  restaurantServiceDiscoveryReply,
  restaurantToolsOffered,
} from "./restaurant-service-discovery.js";

const BOOKING_TOOL_KEYS = [
  "search_availability",
  "find_next_available",
  "recommend_appointment",
  "create_booking",
  "search_bookings",
  "booking_search",
] as const;

const DEMO_TOOL_KEYS = [
  "list_demo_types",
  "search_demo_availability",
  "find_next_demo",
  "create_demo_booking",
] as const;

export type MultiDomainLanguage = "ar" | "en" | "de";

export function bookingToolsOffered(allowedToolKeys: readonly string[] | null | undefined): boolean {
  const offered = new Set(allowedToolKeys ?? []);
  return BOOKING_TOOL_KEYS.some((key) => offered.has(key));
}

export function demoToolsOffered(allowedToolKeys: readonly string[] | null | undefined): boolean {
  const offered = new Set(allowedToolKeys ?? []);
  return DEMO_TOOL_KEYS.some((key) => offered.has(key));
}

export function productToolsOffered(allowedToolKeys: readonly string[] | null | undefined): boolean {
  const offered = new Set(allowedToolKeys ?? []);
  return offered.has("search_products") || offered.has("get_product_details");
}

export function replyLanguageFor(text: string): MultiDomainLanguage {
  if (/[\u0600-\u06FF]/.test(text)) return "ar";
  if (/\b(?:der|die|das|und|nicht|bitte)\b/i.test(text)) return "de";
  return "en";
}

export function looksLikeCatalogOfferQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/(?:عرض\s*سعر|quotation|\bquote\b|angebot)/iu.test(trimmed)) return false;
  if (/(?:منيو|المنيو|\bmenu\b|مطعم|restaurant|خدمات|services)/iu.test(trimmed)) return false;
  return /(?:خصم|خصومات|تخفيض|تخفيضات|عروض|عندكم\s+عرض|في\s+خصم|\bdiscounts?\b|\boffers?\b|\brabatt)/iu.test(
    trimmed,
  );
}

export function looksLikeRestaurantOrderQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (classifyRestaurantCustomerIntent(trimmed) === "order_request") return true;
  return /(?:order\s+food|food\s+order|اطلب\s+(?:أكل|اكل|طعام)|أطلب\s+(?:أكل|اكل|طعام)|عايز\s+(?:أطلب|اطلب|اعمل|أعمل)|عاوز\s+(?:أطلب|اطلب|اعمل|أعمل))/iu.test(
    trimmed,
  );
}

export function looksLikeAppointmentAvailabilityQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/(?:منيو|menu|منتج|product)/iu.test(trimmed)) return false;
  return /(?:what\s+appointments?\s+are\s+available|appointments?\s+available|available\s+appointments?|المواعيد\s+المتاحة|مواعيد\s+متاحة|مواعيد\s+فاضية)/iu.test(
    trimmed,
  );
}

export function looksLikeGeneralServicesQuestion(text: string): boolean {
  return looksLikeRestaurantServiceDiscoveryQuestion(text);
}

function catalogBlob(messages: RuntimeGatewayChatRequest["messages"]): string {
  return messages.map((message) => String(message.content ?? "")).join("\n");
}

function sectionBetween(blob: string, start: string, end: string): string {
  const startAt = blob.indexOf(start);
  if (startAt < 0) return "";
  const from = startAt + start.length;
  const endAt = blob.indexOf(end, from);
  return endAt < 0 ? blob.slice(from) : blob.slice(from, endAt);
}

function namesFromServiceLines(section: string, options?: { demos?: boolean }): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const pattern = options?.demos
    ? /-\s*([^:\n]+?)\s*:\s*serviceId=[0-9a-f-]{36}\s+offeringId=/gi
    : /-\s*([^:\n]+?)\s*:\s*serviceId=[0-9a-f-]{36}(?!\s+offeringId=)/gi;
  let match: RegExpExecArray | null = pattern.exec(section);
  while (match) {
    const name = match[1]?.trim() ?? "";
    const key = name.toLocaleLowerCase();
    if (name && name !== "(none configured)" && !seen.has(key)) {
      seen.add(key);
      names.push(name);
    }
    match = pattern.exec(section);
  }
  return names;
}

export function listOperationalBookingServiceNames(
  messages: RuntimeGatewayChatRequest["messages"],
): string[] {
  const blob = catalogBlob(messages);
  const operational = sectionBetween(blob, "Operational services", "Sales demo types");
  if (operational) return namesFromServiceLines(operational);
  return namesFromServiceLines(blob);
}

export function listPublishedDemoServiceNames(
  messages: RuntimeGatewayChatRequest["messages"],
): string[] {
  const blob = catalogBlob(messages);
  const demos = sectionBetween(blob, "Sales demo types", "Branches:");
  if (!demos) return [];
  return namesFromServiceLines(demos, { demos: true });
}

export function noActiveBookingServicesReply(language: MultiDomainLanguage): string {
  if (language === "en") return "No active booking services are available right now.";
  if (language === "de") return "Derzeit sind keine aktiven Buchungsleistungen verfügbar.";
  return "مفيش خدمات حجز نشطة متاحة دلوقتي.";
}

export function noPublishedDemoServicesReply(language: MultiDomainLanguage): string {
  if (language === "en") return "No published demo services are available right now.";
  if (language === "de") return "Derzeit sind keine veröffentlichten Demo-Leistungen verfügbar.";
  return "مفيش خدمات تجريبية منشورة متاحة دلوقتي.";
}

export function ambiguousDomainClarifyReply(language: MultiDomainLanguage): string {
  if (language === "en") {
    return "Do you mean a catalog product, a booking appointment, or the restaurant menu?";
  }
  if (language === "de") {
    return "Meinen Sie ein Katalogprodukt, einen Buchungstermin oder die Restaurantkarte?";
  }
  return "تقصد منتج من الكتالوج، ولا موعد حجز، ولا منيو المطعم؟";
}

function bookingServicesSection(
  messages: RuntimeGatewayChatRequest["messages"],
  language: MultiDomainLanguage,
): string {
  const names = listOperationalBookingServiceNames(messages);
  if (names.length === 0) {
    if (language === "en") return "Appointment booking: no appointment services are available to book right now.";
    if (language === "de") return "Terminbuchung: Derzeit sind keine Terminleistungen buchbar.";
    return "حجز المواعيد: مفيش خدمات مواعيد متاحة للحجز دلوقتي.";
  }
  const heading =
    language === "en" ? "Booking services:" : language === "de" ? "Buchungsleistungen:" : "خدمات الحجز:";
  return `${heading}\n${names.map((name) => `- ${name}`).join("\n")}`;
}

function demoServicesSection(
  messages: RuntimeGatewayChatRequest["messages"],
  language: MultiDomainLanguage,
): string {
  const names = listPublishedDemoServiceNames(messages);
  if (names.length === 0) {
    if (language === "en") return "Product demos: no published demo is available right now.";
    if (language === "de") return "Produktdemos: Derzeit ist keine veröffentlichte Demo verfügbar.";
    return "العروض التجريبية: مفيش عرض تجريبي منشور دلوقتي.";
  }
  const heading =
    language === "en" ? "Demo services:" : language === "de" ? "Demo-Leistungen:" : "الخدمات التجريبية:";
  return `${heading}\n${names.map((name) => `- ${name}`).join("\n")}`;
}

function catalogCapabilitySection(language: MultiDomainLanguage): string {
  if (language === "en") {
    return "Catalog products and services: send a name or SKU and I will look it up.";
  }
  if (language === "de") {
    return "Katalogprodukte und Leistungen: Senden Sie einen Namen oder eine SKU, dann prüfe ich das.";
  }
  return "المنتجات وخدمات الكتالوج: ابعت الاسم أو الرمز وأنا أراجعه لك.";
}

/**
 * When restaurant ordering is on and another domain is enabled, answer a general
 * services question from every enabled domain. Catalog SKUs stay out of this reply.
 * Booking and demo names come only from the scheduling catalog.
 */
export function combinedServiceDiscoveryReply(input: {
  messages: RuntimeGatewayChatRequest["messages"];
  latestCustomerText: string;
  allowedToolKeys: readonly string[];
  tools?: readonly unknown[] | null;
}): string | null {
  if (!looksLikeGeneralServicesQuestion(input.latestCustomerText)) return null;
  const restaurantOn = restaurantToolsOffered(input.allowedToolKeys, input.tools);
  const bookingOn = bookingToolsOffered(input.allowedToolKeys);
  const productsOn = productToolsOffered(input.allowedToolKeys);
  const demosOn = demoToolsOffered(input.allowedToolKeys);
  if (!restaurantOn || (!bookingOn && !productsOn && !demosOn)) return null;

  const language = replyLanguageFor(input.latestCustomerText);
  const restaurantReply =
    restaurantServiceDiscoveryReply(input.messages, input.latestCustomerText) ??
    (language === "ar"
      ? "معلومات المطعم غير متاحة مؤقتًا. مش هقدر أأكد خدمات المطعم دلوقتي."
      : language === "de"
        ? "Restaurantinformationen sind vorübergehend nicht verfügbar."
        : "Restaurant information is temporarily unavailable. I cannot confirm restaurant services right now.");

  const intro =
    language === "en"
      ? "Here is what we can help with:"
      : language === "de"
        ? "Dabei können wir helfen:"
        : "نقدر نساعدك في الآتي:";
  const parts = [intro, restaurantReply];
  if (productsOn) parts.push(catalogCapabilitySection(language));
  if (bookingOn) parts.push(bookingServicesSection(input.messages, language));
  if (demosOn) parts.push(demoServicesSection(input.messages, language));
  return parts.join("\n\n");
}

export function emptyBookingCatalogReply(input: {
  messages: RuntimeGatewayChatRequest["messages"];
  latestCustomerText: string;
  allowedToolKeys: readonly string[];
}): string | null {
  if (!bookingToolsOffered(input.allowedToolKeys)) return null;
  if (listOperationalBookingServiceNames(input.messages).length > 0) return null;
  const text = input.latestCustomerText;
  const bookingAsk =
    /(?:احجز|أحجز|هحجز|حجز|ميعاد|موعد|معاد|appointment|booking|\bbook\b)/iu.test(text) ||
    looksLikeAppointmentAvailabilityQuestion(text);
  if (!bookingAsk) return null;
  if (/(?:منتج|product|منيو|menu|أكل|اكل|food)/iu.test(text)) return null;
  return noActiveBookingServicesReply(replyLanguageFor(text));
}

export function ambiguousMultiDomainClarifyReply(input: {
  latestCustomerText: string;
  allowedToolKeys: readonly string[];
  tools?: readonly unknown[] | null;
  hasDomainContext?: boolean;
}): string | null {
  const text = input.latestCustomerText.trim();
  if (!text || input.hasDomainContext) return null;
  const domains = [
    productToolsOffered(input.allowedToolKeys),
    bookingToolsOffered(input.allowedToolKeys),
    restaurantToolsOffered(input.allowedToolKeys, input.tools),
  ].filter(Boolean).length;
  if (domains < 2) return null;
  if (
    /(?:منتج|products?|كتالوج|خصم|discount|offer|منيو|menu|أكل|اكل|food|حجز|موعد|ميعاد|appointment|book|خدمات|services)/iu.test(
      text,
    )
  ) {
    return null;
  }
  if (!/^(?:how much\??|price\??|بكام\??|بكم\??|what do you have\??|i want to order\??|عايز أطلب\??|اطلب\??)$/iu.test(text)) {
    return null;
  }
  return ambiguousDomainClarifyReply(replyLanguageFor(text));
}

export function catalogOfferReply(input: {
  products: Array<Record<string, unknown>>;
  language: MultiDomainLanguage;
  formatLine: (record: Record<string, unknown>) => string;
}): string {
  const offered = input.products.filter((record) => record.offer === true);
  const pricesHidden = input.products.some((record) => {
    const price = record.price;
    return Boolean(price && typeof price === "object" && (price as { status?: unknown }).status === "not_listed");
  });
  if (pricesHidden && offered.length === 0) {
    if (input.language === "en") return "Catalog prices are not shown, so I cannot confirm discounts right now.";
    if (input.language === "de") return "Katalogpreise werden nicht angezeigt, daher kann ich Rabatte gerade nicht bestätigen.";
    return "أسعار الكتالوج مش ظاهرة، ومش هقدر أأكد الخصومات دلوقتي.";
  }
  if (offered.length === 0) {
    if (input.language === "en") return "No active catalog offers are available right now.";
    if (input.language === "de") return "Derzeit sind keine aktiven Katalogangebote verfügbar.";
    return "مفيش عروض كتالوج نشطة دلوقتي.";
  }
  const heading =
    input.language === "en"
      ? "Active catalog offers:"
      : input.language === "de"
        ? "Aktive Katalogangebote:"
        : "عروض الكتالوج النشطة:";
  return [heading, ...offered.map((record) => `- ${input.formatLine(record)}`)].join("\n");
}
