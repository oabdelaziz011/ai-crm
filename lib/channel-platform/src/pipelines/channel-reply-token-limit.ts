const DEFAULT_CHANNEL_REPLY_TOKEN_CAP = 400;

/**
 * WhatsApp replies stay short by default. A restaurant menu page cannot finish
 * inside that cap, so menu browsing uses the published employee limit instead.
 */
export function channelReplyTokenLimit(employeeMaxTokens: number, customerText: string): number {
  const employeeLimit = Number.isFinite(employeeMaxTokens) && employeeMaxTokens > 0 ? employeeMaxTokens : DEFAULT_CHANNEL_REPLY_TOKEN_CAP;
  if (
    looksLikeRestaurantMenuBrowseTurn(customerText) ||
    looksLikeRestaurantItemOptionsTurn(customerText) ||
    looksLikeRestaurantSpokenOrderTurn(customerText) ||
    looksLikeRestaurantOrderStartTurn(customerText)
  ) {
    return employeeLimit;
  }
  return Math.min(employeeLimit, DEFAULT_CHANNEL_REPLY_TOKEN_CAP);
}

export function looksLikeRestaurantMenuBrowseTurn(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  return /(?:المنيو|منيو|القائمة|menu|speisekarte|قسم|برجر|burger)/iu.test(value);
}

function looksLikeRestaurantSpokenOrderTurn(text: string): boolean {
  return /(?:تربل|تريبل|دبل|دابل|triple|double|لارج|large)/iu.test(text);
}

function looksLikeRestaurantOrderStartTurn(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (/(?:واحد|واحدة|one|two|\d+|burger|برجر|validation|فالديشن|cheese|sauce|جبن|صوص|تشيز)/iu.test(value)) return false;
  return /(?:عايز|عاوز).{0,16}(?:اطلب|أطلب|اوردر|أوردر)|(?:اطلب|أطلب)(?:\s+(?:اوردر|أوردر))?|(?:want to order|place an order)|(?:bestellen)/iu.test(
    value,
  );
}

export function looksLikeRestaurantItemOptionsTurn(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  return /(?:أحجام|احجام|حجم|إضافات|اضافات|إضافة|اضافة|sizes?|add-?ons?|extras|variants?)/iu.test(value);
}
