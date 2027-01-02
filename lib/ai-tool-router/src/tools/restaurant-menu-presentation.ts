/**
 * Customer-facing restaurant menu copy built only from published tool results.
 * Prices, names, variants, and add-ons are never invented here.
 */
import type { RestaurantContentLanguage, RestaurantMenuItem } from "./restaurant-order-ports.js";
import { matchPublishedMenuItemFromSpeech, matchPublishedMenuItemsFromSpeech } from "./restaurant-menu-selection.js";

export const WHATSAPP_TEXT_LIMIT = 4096;

export type RestaurantMenuPresentationItem = {
  productId?: string;
  categoryId?: string | null;
  name?: string;
  description?: string | null;
  price?: number;
  originalPrice?: number | null;
  offerEnabled?: boolean;
  currency?: string;
  available?: boolean;
};

export type RestaurantMenuPresentationCategory = {
  categoryId?: string;
  name?: string;
};

type VariantGroup = {
  name?: string;
  required?: boolean;
  minSelect?: number;
  maxSelect?: number;
  options?: Array<{ name?: string; priceDelta?: number }>;
};

type AddOnGroup = {
  name?: string;
  minSelect?: number;
  maxSelect?: number;
  options?: Array<{ name?: string; price?: number }>;
};

const lastPresentationByConversation = new Map<string, string>();

export function rememberRestaurantMenuPresentation(conversationId: string, text: string): void {
  const id = conversationId.trim();
  const value = text.trim();
  if (!id || !value) return;
  lastPresentationByConversation.set(id, value);
}

export function readRestaurantMenuPresentation(conversationId: string): string | null {
  return lastPresentationByConversation.get(conversationId.trim()) ?? null;
}

function hasRestaurantDishSignal(text: string): boolean {
  const folded = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const filler = new Set(["عايز", "عاوز", "اطلب", "أطلب", "اوردر", "order", "want", "please", "من", "فضلك", "و", "the", "a", "an", "ممكن", "اشوف", "أشوف", "وريني", "اعرض", "المنيو", "منيو", "menu", "show", "see", "to", "i", "ich", "möchte", "mochte", "bestellen", "bitte"]);
  const content = folded.filter((token) => token.length >= 3 && !filler.has(token));
  return content.length > 0 || /(?:واحد|واحدة|\bone\b|\btwo\b|\d+|اضافة|إضافة|cheese|sauce|جبن|صوص|تشيز)/iu.test(text);
}

export function looksLikeRestaurantOrderStartTurn(text: string): boolean {
  const value = text.trim();
  if (!value || hasRestaurantDishSignal(value)) return false;
  return /(?:عايز|عاوز|ابي|أبي|بدي|ودي).{0,16}(?:اطلب|أطلب|اوردر|أوردر|اكل|أكل)|(?:اطلب|أطلب)(?:\s+(?:اوردر|أوردر|اكل|أكل|طعام))?|(?:i(?:'d| would)?\s+(?:like|want)\s+to\s+order|place an order|want to order)|(?:ich möchte bestellen|möchte bestellen|\bbestellen\b)/iu.test(
    value,
  );
}

export function looksLikeRestaurantDishOrderTurn(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (looksLikeRestaurantOrderStartTurn(value)) return false;
  if (/(?:المنيو|منيو|القائمة|\bmenu\b|speisekarte)/iu.test(value) && !/(?:واحد|واحدة|one|zwei|eins|\d)/iu.test(value)) {
    return false;
  }
  if (!hasRestaurantDishSignal(value)) return false;
  return /(?:عايز|عاوز|هات|ضيف|اطلب|أطلب|واحد|واحدة|one|two|eins|eine|zwei|\d+|اضافة|إضافة|اضافه|add-?on|cheese|sauce|جبن|صوص|تشيز|käse)/iu.test(
    value,
  );
}

export function looksLikeRestaurantMenuBrowseTurn(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (looksLikeRestaurantDishOrderTurn(value)) return false;
  if (looksLikeRestaurantOrderStartTurn(value)) return true;
  return /(?:المنيو|منيو|القائمة|menu|speisekarte|قسم|برجر|burger)/iu.test(value);
}

export function looksLikeRestaurantItemOptionsTurn(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  return /(?:أحجام|احجام|حجم|إضافات|اضافات|إضافة|اضافة|sizes?|add-?ons?|extras|variants?)/iu.test(value);
}

function languageOf(value: string | null | undefined): RestaurantContentLanguage {
  return value === "en" || value === "de" ? value : "ar";
}

function money(amount: number, currency: string): string {
  return `${amount.toFixed(2)} ${currency}`.trim();
}

function discountPercent(original: number, price: number): string | null {
  if (!(original > 0) || !(original > price)) return null;
  const percent = Math.round(((original - price) / original) * 10000) / 100;
  if (!(percent > 0)) return null;
  return `${Number.isInteger(percent) ? String(percent) : percent.toFixed(2)}%`;
}

function offerPriceLines(
  price: number,
  originalPrice: number | null,
  currency: string,
  language: RestaurantContentLanguage,
  indent = "",
): string[] {
  const current = money(price, currency);
  if (originalPrice == null || !(originalPrice > price)) {
    if (language === "en") return [`${indent}Price: ${current}`];
    if (language === "de") return [`${indent}Preis: ${current}`];
    return [`${indent}السعر: ${current}`];
  }
  const before = money(originalPrice, currency);
  const percent = discountPercent(originalPrice, price);
  if (language === "en") {
    return [
      `${indent}Price: ${current}`,
      `${indent}Was: ${before}`,
      percent ? `${indent}Discount: ${percent}` : `${indent}Offer`,
    ];
  }
  if (language === "de") {
    return [
      `${indent}Preis: ${current}`,
      `${indent}Vorher: ${before}`,
      percent ? `${indent}Rabatt: ${percent}` : `${indent}Angebot`,
    ];
  }
  return [
    `${indent}السعر: ${current}`,
    `${indent}قبل الخصم: ${before}`,
    percent ? `${indent}الخصم: ${percent}` : `${indent}عرض`,
  ];
}

function availabilityLabel(available: boolean, language: RestaurantContentLanguage): string {
  if (language === "en") return available ? "Available" : "Unavailable";
  if (language === "de") return available ? "Verfügbar" : "Nicht verfügbar";
  return available ? "متاح" : "غير متاح";
}

function partHeader(index: number, total: number, language: RestaurantContentLanguage): string {
  if (total <= 1) return "";
  if (language === "en") return `Part ${index}/${total}`;
  if (language === "de") return `Teil ${index}/${total}`;
  return `الجزء ${index} من ${total}`;
}

export function splitWhatsAppCustomerText(
  text: string,
  language: RestaurantContentLanguage = "ar",
  limit = WHATSAPP_TEXT_LIMIT,
): string[] {
  const source = text.trim();
  if (!source) return [];
  const numbered = source.split(/\n\n(?=(?:الجزء \d+ من \d+|Part \d+\/\d+|Teil \d+\/\d+)\n)/);
  if (numbered.length > 1) return numbered.map((part) => part.trim()).filter(Boolean);
  if (source.length <= limit) return [source];

  const headerReserve = 24;
  const bodyLimit = Math.max(32, limit - headerReserve);
  const rawParts: string[] = [];
  let remaining = source;
  while (remaining.length > 0) {
    if (remaining.length <= bodyLimit) {
      rawParts.push(remaining);
      break;
    }
    const window = remaining.slice(0, bodyLimit);
    const breakAt = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const cut = breakAt >= Math.floor(bodyLimit * 0.5) ? breakAt : bodyLimit;
    rawParts.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }

  return rawParts.map((part, index) => `${partHeader(index + 1, rawParts.length, language)}\n${part}`);
}

export function formatRestaurantOffersCustomerReply(input: {
  language?: string | null;
  currency: string;
  categories: RestaurantMenuPresentationCategory[];
  items: RestaurantMenuPresentationItem[];
}): string {
  const language = languageOf(input.language);
  const offered = input.items.filter((item) => item.offerEnabled === true && typeof item.price === "number");
  if (offered.length === 0) {
    if (language === "en") return "There are no current offers on the published menu.";
    if (language === "de") return "Auf der veröffentlichten Speisekarte gibt es gerade keine Angebote.";
    return "مفيش عروض حالية على المنيو المنشور.";
  }
  const menu = formatRestaurantMenuCustomerReply({
    language,
    currency: input.currency,
    categories: input.categories,
    items: offered,
  });
  if (language === "en") return menu.replace(/^Published menu/, "Current offers");
  if (language === "de") return menu.replace(/^Veröffentlichte Speisekarte/, "Aktuelle Angebote");
  return menu.replace(/^المنيو المنشور/, "العروض الحالية");
}

export function formatRestaurantMenuCustomerReply(input: {
  language?: string | null;
  currency: string;
  categories: RestaurantMenuPresentationCategory[];
  items: RestaurantMenuPresentationItem[];
  totalMatched?: number;
  truncated?: boolean;
  nextOffset?: number | null;
}): string {
  const language = languageOf(input.language);
  const currency = input.currency.trim().toUpperCase();
  const categoryName = new Map(
    input.categories.map((category) => [String(category.categoryId ?? ""), String(category.name ?? "").trim()]),
  );
  const grouped = new Map<string, RestaurantMenuPresentationItem[]>();
  for (const item of input.items) {
    const key = String(item.categoryId ?? "");
    const list = grouped.get(key) ?? [];
    list.push(item);
    grouped.set(key, list);
  }

  const lines: string[] = [];
  if (language === "en") lines.push("Published menu");
  else if (language === "de") lines.push("Veröffentlichte Speisekarte");
  else lines.push("المنيو المنشور");

  const categoryOrder = [
    ...input.categories.map((category) => String(category.categoryId ?? "")),
    ...[...grouped.keys()].filter((key) => !categoryName.has(key)),
  ];
  const seen = new Set<string>();
  for (const categoryId of categoryOrder) {
    if (seen.has(categoryId)) continue;
    seen.add(categoryId);
    const items = grouped.get(categoryId) ?? [];
    if (items.length === 0) continue;
    const heading = categoryName.get(categoryId) || (language === "en" ? "Other" : language === "de" ? "Weitere" : "أخرى");
    lines.push("");
    lines.push(heading);
    for (const item of items) {
      const name = String(item.name ?? "").trim();
      if (!name) continue;
      lines.push(`- ${name}`);
      if (typeof item.price === "number") {
        const original = item.offerEnabled && typeof item.originalPrice === "number" ? item.originalPrice : null;
        lines.push(...offerPriceLines(item.price, original, currency, language, "  "));
      }
      const description = String(item.description ?? "").trim();
      if (description) lines.push(`  ${description}`);
      lines.push(`  ${availabilityLabel(item.available !== false, language)}`);
    }
  }

  if (input.truncated) {
    const shown = input.items.length;
    const total = input.totalMatched ?? shown;
    if (language === "en") {
      lines.push("");
      lines.push(`Showing ${shown} of ${total} published items. Ask for the next page to see the rest.`);
    } else if (language === "de") {
      lines.push("");
      lines.push(`${shown} von ${total} veröffentlichten Gerichten. Die nächste Seite zeigt den Rest.`);
    } else {
      lines.push("");
      lines.push(`ظاهر ${shown} من ${total} صنف منشور. اطلب الصفحة التالية لباقي المنيو.`);
    }
  }

  return lines.join("\n").trim();
}

function selectionRule(
  required: boolean,
  minSelect: number,
  maxSelect: number,
  language: RestaurantContentLanguage,
): string {
  if (language === "en") {
    if (required || minSelect > 0) return `required, choose ${Math.max(minSelect, 1)}${maxSelect > 0 ? ` to ${maxSelect}` : ""}`;
    return `optional${maxSelect > 0 ? `, up to ${maxSelect}` : ""}`;
  }
  if (language === "de") {
    if (required || minSelect > 0) return `pflicht, ${Math.max(minSelect, 1)}${maxSelect > 0 ? ` bis ${maxSelect}` : ""} wählen`;
    return `optional${maxSelect > 0 ? `, bis ${maxSelect}` : ""}`;
  }
  if (required || minSelect > 0) return `مطلوب، اختار ${Math.max(minSelect, 1)}${maxSelect > 0 ? ` لحد ${maxSelect}` : ""}`;
  return `اختياري${maxSelect > 0 ? `، لحد ${maxSelect}` : ""}`;
}

export function formatRestaurantMenuItemCustomerReply(input: {
  language?: string | null;
  currency: string;
  item: {
    name?: string;
    description?: string | null;
    price?: number;
    originalPrice?: number | null;
    offerEnabled?: boolean;
    currency?: string;
    available?: boolean;
    variantGroups?: VariantGroup[];
    addOnGroups?: AddOnGroup[];
  };
}): string {
  const language = languageOf(input.language);
  const currency = input.currency.trim().toUpperCase();
  const name = String(input.item.name ?? "").trim();
  const basePrice = typeof input.item.price === "number" ? input.item.price : null;
  const lines: string[] = [];
  const originalPrice = input.item.offerEnabled && typeof input.item.originalPrice === "number" ? input.item.originalPrice : null;
  lines.push(name);
  if (basePrice != null) {
    lines.push(...offerPriceLines(basePrice, originalPrice, currency, language));
  }
  const description = String(input.item.description ?? "").trim();
  if (description) lines.push(description);
  lines.push(availabilityLabel(input.item.available !== false, language));

  const variantGroups = input.item.variantGroups ?? [];
  for (const group of variantGroups) {
    const options = group.options ?? [];
    if (options.length === 0) continue;
    lines.push("");
    const groupName = String(group.name ?? (language === "en" ? "Sizes" : language === "de" ? "Größen" : "الأحجام")).trim();
    lines.push(`${groupName} (${selectionRule(group.required === true, group.minSelect ?? 0, group.maxSelect ?? 0, language)})`);
    for (const option of options) {
      const optionName = String(option.name ?? "").trim();
      if (!optionName) continue;
      const delta = typeof option.priceDelta === "number" ? option.priceDelta : 0;
      const priced = basePrice != null ? money(basePrice + delta, currency) : money(delta, currency);
      if (delta === 0) {
        const baseLabel = language === "en" ? "base price" : language === "de" ? "Grundpreis" : "السعر الأساسي";
        lines.push(`- ${optionName}: ${baseLabel} ${priced}`);
      } else if (language === "en") {
        lines.push(`- ${optionName}: ${priced} (+${money(delta, currency)})`);
      } else if (language === "de") {
        lines.push(`- ${optionName}: ${priced} (+${money(delta, currency)})`);
      } else {
        lines.push(`- ${optionName}: ${priced} (زيادة ${money(delta, currency)})`);
      }
    }
  }

  const addOnGroups = input.item.addOnGroups ?? [];
  for (const group of addOnGroups) {
    const options = group.options ?? [];
    if (options.length === 0) continue;
    lines.push("");
    const groupName = String(group.name ?? (language === "en" ? "Add-ons" : language === "de" ? "Extras" : "الإضافات")).trim();
    lines.push(`${groupName} (${selectionRule((group.minSelect ?? 0) > 0, group.minSelect ?? 0, group.maxSelect ?? 0, language)})`);
    for (const option of options) {
      const optionName = String(option.name ?? "").trim();
      if (!optionName) continue;
      const price = typeof option.price === "number" ? option.price : 0;
      lines.push(`- ${optionName}: +${money(price, currency)}`);
    }
  }

  const needsSize = variantGroups.some((group) => (group.required === true || (group.minSelect ?? 0) > 0) && (group.options ?? []).length > 0);
  lines.push("");
  if (needsSize) {
    if (language === "en") lines.push("Please choose the required size and any add-ons before I add this item to the cart.");
    else if (language === "de") lines.push("Bitte wählen Sie die erforderliche Größe und gewünschte Extras, bevor ich den Artikel in den Warenkorb lege.");
    else lines.push("اختار الحجم المطلوب والإضافات قبل ما أضيف الصنف للسلة.");
  } else if (addOnGroups.some((group) => (group.options ?? []).length > 0)) {
    if (language === "en") lines.push("You can choose add-ons, then tell me the quantity to add this item.");
    else if (language === "de") lines.push("Sie können Extras wählen und danach die Menge nennen.");
    else lines.push("تقدر تختار الإضافات، وبعدين قولي الكمية عشان أضيف الصنف.");
  }

  return lines.join("\n").trim();
}

export function matchPublishedMenuItemFromCustomerText(
  text: string,
  items: Array<{ productId?: string; name?: string }>,
): { productId: string; name: string } | null {
  return matchPublishedMenuItemFromSpeech(text, items);
}

export function matchPublishedMenuItemsFromCustomerText(
  text: string,
  items: Array<{ productId?: string; name?: string }>,
): Array<{ productId: string; name: string }> {
  return matchPublishedMenuItemsFromSpeech(text, items);
}

export function menuPresentationFromBrowseResult(output: Record<string, unknown> | null | undefined): string | null {
  if (!output || output.success === false) return null;
  if (typeof output.customerReply === "string" && output.customerReply.trim()) return output.customerReply.trim();
  return null;
}

export function withWhatsAppMenuParts(
  customerReply: string,
  language: string | null | undefined,
): { customerReply: string; whatsappParts: string[] } {
  const whatsappParts = splitWhatsAppCustomerText(customerReply, languageOf(language));
  return {
    customerReply: whatsappParts.join("\n\n"),
    whatsappParts,
  };
}

export function publishedMenuItemFromRecord(item: RestaurantMenuItem): RestaurantMenuPresentationItem {
  return {
    productId: item.id,
    categoryId: item.categoryId,
    name: item.name,
    description: item.description,
    price: item.price,
    originalPrice: item.originalPrice ?? null,
    offerEnabled: item.offerEnabled === true,
    currency: item.currency,
    available: item.available !== false,
  };
}
