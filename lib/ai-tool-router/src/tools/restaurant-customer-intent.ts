/**
 * Lightweight restaurant intent labels from the latest customer text.
 * These hints do not replace trusted backend context or tool results.
 */

export type RestaurantCustomerIntent =
  | "greeting"
  | "service_discovery"
  | "order_request"
  | "menu_image"
  | "menu_browse"
  | "item_selection"
  | "cart_update"
  | "fulfillment"
  | "hours"
  | "order_status"
  | "human_handoff"
  | "unknown";

const INTENT_PATTERNS: Array<{ intent: RestaurantCustomerIntent; pattern: RegExp }> = [
  { intent: "human_handoff", pattern: /(?:موظف|انسان|إنسان|حد من المطعم|كلم(?:ني)? حد|human|agent|representative|mitarbeiter)/iu },
  { intent: "order_request", pattern: /(?:اطلب|أطلب|اعمل اوردر|أعمل أوردر|اعمل أوردر|أعمل اوردر|place an order|want to order|bestellen)/iu },
  { intent: "order_status", pattern: /(?:حالة.{0,24}(?:طلب|اوردر|أوردر)|(?:طلب|اوردر|أوردر|الأوردر|الاوردر).{0,16}(?:فين|وين|حالة)|طلبي|order status|where is my order|bestellstatus)/iu },
  { intent: "menu_image", pattern: /(?:منيو|المنيو|menu).{0,24}(?:صور|صورة|صوره|photo|image|picture)|(?:صور|صورة|صوره|photo|image|picture).{0,24}(?:منيو|المنيو|menu)/iu },
  { intent: "hours", pattern: /(?:فاتح|مفتوح|مقفول|مواعيد|الساعة كام|لحد امتى|opening hours|open now|geschlossen|öffnungszeiten)/iu },
  { intent: "service_discovery", pattern: /(?:خدمات|عندكم ايه|عندكم إيه|بتوصلوا|بتعملوا ايه|بتعملوا إيه|what services|do you deliver|liefern)/iu },
  { intent: "fulfillment", pattern: /(?:استلام|توصيل|دليفري|هستلم|pickup|delivery|abholung|lieferung)/iu },
  { intent: "cart_update", pattern: /(?:شيل|امسح|زود|قلل|عدل|السلة|الكارت|cart|remove|quantity|warenkorb)/iu },
  { intent: "item_selection", pattern: /(?:هات|ضيف|رقم\s*\d+|add the|ich möchte)/iu },
  { intent: "menu_browse", pattern: /(?:المنيو|منيو|القائمة|menu|speisekarte)/iu },
  { intent: "greeting", pattern: /(?:السلام عليكم|اهلا|أهلا|هاي|hello|hi|hallo|guten tag)/iu },
];

const CART_QUESTION =
  /(?:السلة|السله|العربة|العربه|الكارت|\bcart\b|warenkorb)|(?:الحساب|الاجمالي|الإجمالي|المجموع|total).{0,16}(?:كام|كم|how much)|(?:كام|كم|how much).{0,16}(?:الحساب|الاجمالي|الإجمالي|المجموع|total)|(?:عندي|عندى|فيه|فيها|في|فى).{0,16}(?:السلة|السله|العربة|الاوردر|الأوردر|الطلب)|(?:السلة|السله|الاوردر|الأوردر|الطلب).{0,16}(?:فيه|فيها|ايه|إيه|ايش)|what(?:'s| is| are)?\s+(?:in|on)\s+(?:my\s+)?(?:cart|order)|how much(?:\s+is)?(?:\s+the)?\s+(?:total|cart|bill)|was ist im warenkorb/iu;

const CART_REMOVAL = /(?:بلاش|شيل|امسح|الغي|ألغي|مش\s*عايز|remove|cancel|stornieren)/iu;
const NAMED_DISH = /(?:برجر|burger|بيتزا|pizza|شورب|صنف|طبق|ساندوتش)/iu;

export function looksLikeRestaurantOffersQuestion(text: string): boolean {
  const value = text.trim();
  if (!value || /عرض\s*سعر|quote/iu.test(value)) return false;
  return /(?:العروض|عروض|عندكم عرض|فيه عرض|في عرض|\boffers?\b|angebote)/iu.test(value);
}

export function looksLikeRestaurantCartQuestion(text: string): boolean {
  const value = text.trim();
  if (!value || CART_REMOVAL.test(value) || NAMED_DISH.test(value)) return false;
  return CART_QUESTION.test(value);
}

const EXPLICIT_CONFIRM =
  /(?:^|\s)(?:أيوه|ايوه|أيوة|ايوة|اه|آه|أكد|اكد|أكدت|اكدت|أكد الطلب|اكد الطلب|تمام أكد|تمام اكد|yes|confirm|i confirm|yes confirm|ja|bestätigen|bestaetigen|ich bestätige)(?:\s|$|[!.,،?؟])/iu;
const NEGATIVE_CONFIRM =
  /(?:^|\s)(?:لا|لأ|لاء|مش|بلاش|الغي|ألغي|no|nope|cancel|nein|nicht)(?:\s|$|[!.,،?؟])/iu;

export function isExplicitRestaurantOrderConfirmation(text: string): boolean {
  const value = text.trim();
  if (!value || NEGATIVE_CONFIRM.test(value)) return false;
  return EXPLICIT_CONFIRM.test(value);
}

export function parseRestaurantCartReplacement(text: string): Array<{ from: string; to: string }> {
  const folded = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/\u0649/g, "\u064a")
    .replace(/\u0629/g, "\u0647")
    .replace(/[أإآ]/g, "ا")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const body = folded.replace(/^(?:(?:عايزك|عايز|عاوز|ممكن)\s+)?(?:تبدل|بدل|استبدل|استبدال|replace)\s+/u, "");
  const changed = body !== folded ? body : folded.replace(/^(?:غير|غيّر)\s+/u, "");
  if (!changed || changed === folded) return [];
  const tokens = changed.split(" ").filter(Boolean);
  const splits: Array<{ from: string; to: string }> = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === "ب" || token === "with") {
      const from = tokens.slice(0, index).join(" ");
      const to = tokens.slice(index + 1).join(" ");
      if (from && to) splits.push({ from, to });
      continue;
    }
    if (token.startsWith("ب") && token.length > 2) {
      const from = tokens.slice(0, index).join(" ");
      const to = [token.slice(1), ...tokens.slice(index + 1)].join(" ").trim();
      if (from && to) splits.push({ from, to });
    }
  }
  return splits.sort((left, right) => right.from.length - left.from.length);
}

export function classifyRestaurantCustomerIntent(text: string): RestaurantCustomerIntent {
  const value = text.trim();
  if (!value) return "unknown";
  if (looksLikeRestaurantCartQuestion(value)) return "cart_update";
  return INTENT_PATTERNS.find((row) => row.pattern.test(value))?.intent ?? "unknown";
}

export function restaurantIntentBriefing(intent: RestaurantCustomerIntent): string {
  switch (intent) {
    case "greeting":
      return "Customer intent hint: greeting. Greet briefly, then use the restaurant briefing. Do not ask which restaurant this is.";
    case "service_discovery":
      return "Customer intent hint: service discovery. List every enabled service from this briefing before asking a follow-up.";
    case "order_request":
      return "Customer intent hint: ordering. If the restaurant is closed, say so and give the next opening time. Do not start an immediate order while closed. If the customer did not name a dish, call restaurant_browse_menu with no query and present every published item. Ask what they want to order. Do not reuse a dish from earlier in the conversation.";
    case "menu_image":
      return "Customer intent hint: menu image. Use the published menu-image availability in this briefing. If no safe image exists, say the image is unavailable and offer the published text menu.";
    case "menu_browse":
      return "Customer intent hint: menu browsing. Call restaurant_browse_menu and answer only from that result. Present every returned published item, category, price, description, and availability. Do not omit items. Finish the reply; do not stop mid-item. Do not invent dishes or prices.";
    case "item_selection":
      return "Customer intent hint: item selection. Call restaurant_get_menu_item and list every size, variant, and add-on with prices and required or optional rules. Never assume a default size.";
    case "cart_update":
      return "Customer intent hint: cart update. Immediate cart changes are blocked while closed. Cart inspection stays available.";
    case "fulfillment":
      return "Customer intent hint: pickup or delivery. Use enabled services only. Ask for a map pin when fulfillment needs a location.";
    case "hours":
      return "Customer intent hint: hours. Use the local time, open/closed status, hours, and next opening from this briefing. Do not invent hours.";
    case "order_status":
      return "Customer intent hint: existing order status. Answer from order-status tools. Do not block this because the restaurant is currently closed.";
    case "human_handoff":
      return "Customer intent hint: human handoff. Call escalate_to_human when that tool is available.";
    default:
      return "Customer intent hint: unclear. Use the restaurant briefing and ask only for a missing essential detail.";
  }
}
