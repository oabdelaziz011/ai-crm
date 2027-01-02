/**
 * Structured restaurant turn understanding.
 * The model may propose the turn meaning. A dish is accepted only when the
 * latest customer message names it. Prices and cart writes stay in tools.
 */

import {
  foldRestaurantSpeech,
  looksLikeRestaurantCartQuestion,
  looksLikeRestaurantOffersQuestion,
  parseRestaurantCartReplacement,
  parseRestaurantSpokenOrder,
} from "@workspace/ai-tool-router";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { detectCustomerLanguage } from "./customer-language.js";

export const RESTAURANT_TURN_INTENTS = [
  "greeting",
  "services",
  "order_start",
  "menu",
  "offers",
  "dish",
  "size",
  "cart_update",
  "cart_inspect",
  "fulfillment",
  "location",
  "contact",
  "payment",
  "confirm",
  "status",
  "other",
] as const;

export type RestaurantTurnIntent = (typeof RESTAURANT_TURN_INTENTS)[number];
export type RestaurantTurnLanguage = "ar" | "en" | "de";
export type RestaurantMissingField =
  | "dish"
  | "size"
  | "fulfillment"
  | "location"
  | "address"
  | "mobile"
  | "payment";

export type RestaurantTurnUnderstanding = {
  language: RestaurantTurnLanguage;
  intent: RestaurantTurnIntent;
  dishQuery: string | null;
  quantity: number | null;
  size: string | null;
  addons: string[];
  fulfillment: "pickup" | "delivery" | null;
  missing: RestaurantMissingField[];
  confidence: number;
  source: "model" | "rules";
};

const PLANNER_TIMEOUT_MS = 2500;
const MODEL_CONFIDENCE = 0.7;

const MENU_MARKERS = /(?:المنيو|منيو|القائمة|\bmenu\b|speisekarte)/iu;
const ORDER_FILLER = new Set([
  "عايز", "عاوز", "ابي", "أبي", "بدي", "ودي", "اطلب", "أطلب", "اطب", "اعمل", "أعمل", "اوردر", "أوردر", "اوردو", "طلب",
  "اكل", "أكل", "طعام", "و", "من", "فضلك", "لو", "سمحت", "please", "order", "want", "to", "i",
  "like", "would", "a", "an", "the", "some", "food", "ich", "mochte", "möchte", "bestellen",
  "eine", "einen", "bitte", "und", "ممكن", "اشوف", "أشوف", "وريني", "اعرض", "المنيو", "منيو",
  "القائمة", "القائمه", "menu", "show", "see", "اسعار", "أسعار", "الاصناف", "الأصناف", "المنشور",
  "how", "much", "what", "which", "who", "where", "when", "why", "can", "are", "do", "does",
  "did", "have", "has", "this", "that", "these", "those", "price", "cost", "كم", "كام", "سعر", "السعر", "بكام",
  "لسه", "لسا", "كمان", "برضه", "برده", "حجم", "size", "grosse", "größe", "اضافه", "إضافة", "اضافة",
  "استلام", "هستلم", "توصيل", "دليفري", "لوكيشن", "الموقع", "دبوس", "كاش", "نقد", "اونلاين", "أونلاين",
  "pickup", "delivery", "location", "pin", "cash", "online", "abholung", "lieferung",
  "يلا", "نبدأ", "نبداء", "نبدا", "ابدأ", "ابدا", "ابدء", "نبتدي", "نبتدى", "تمام", "ماشي", "اوك", "أوك", "طيب", "خلاص",
  "حاضر", "اوكي", "ok", "okay", "yes", "start", "ready", "اول", "تاني", "كده", "كدا", "بس",
  "فاهم", "فاهمه", "فاهمة", "فهمت", "وضح", "وضحلي", "فهمني", "اشرح", "ليه", "ازاي", "ازاى",
  "سؤال", "واضح", "استنى", "لحظه", "لحظة", "الطلب", "مش",
  "جعان", "بينا", "تعيد", "اعيد", "تقولي", "اعرف", "ايه", "طب", "ده", "دي",
]);
const FOLDED_ORDER_FILLER = new Set([...ORDER_FILLER].map((token) => foldRestaurantSpeech(token)).filter(Boolean));
const ORDER_START =
  /(?:عايز|عاوز|ابي|أبي|بدي|ودي).{0,16}(?:اطلب|أطلب|اعمل|أعمل|اوردر|أوردر|اكل|أكل)|(?:اطلب|أطلب|اعمل|أعمل)(?:\s+(?:اوردر|أوردر|اكل|أكل|طعام))?|(?:^|\s)يلا(?:\s|$)|(?:يلا\s*)?(?:نبدأ|نبداء|نبدا|ابدأ|ابدا|نبتدي|نبتدى)(?:\s+من\s+اول)?|(?:i(?:'d| would)?\s+(?:like|want)\s+to\s+order|place an order|want to order|let'?s start|start over)|(?:ich möchte bestellen|möchte bestellen|\bbestellen\b)/iu;
const CART_UPDATE =
  /(?:بلاش|شيل|امسح|الغي|ألغي|مش\s*عايز|remove|cancel|stornieren)/iu;
const OTHER_DOMAIN =
  /(?:\bproducts?\b|\bsku\b|\bcatalog\b|\bdiscounts?\b|\boffers?\b|\bappointments?\b|\bbook(?:ing)?\b|\bdemo\b|\bquote\b|منتج|منتجات|خصم|خصومات|عرض\s*سعر|حجز|موعد|مواعيد|ميعاد)/iu;
const PRODUCT_SKU = /\b[A-Z][A-Z0-9]+(?:-[A-Z0-9]+)+\b/;

export function looksLikeNonRestaurantCustomerTurn(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (looksLikeRestaurantOffersQuestion(trimmed)) return false;
  return OTHER_DOMAIN.test(trimmed) || PRODUCT_SKU.test(trimmed);
}

const SIZE_ONLY_STOP = new Set([
  "و",
  "and",
  "und",
  "من",
  "فضلك",
  "please",
  "bitte",
  "عايز",
  "عاوز",
  "هات",
  "the",
  "a",
  "an",
]);

const PLANNER_SYSTEM = `You understand one restaurant customer turn.
Return ONLY valid JSON:
{"language":"ar|en|de","intent":"greeting|services|order_start|menu|offers|dish|size|cart_update|cart_inspect|fulfillment|location|contact|payment|confirm|status|other","dishQuery":null,"quantity":null,"size":null,"addons":[],"fulfillment":null,"missing":[],"confidence":0.0}
Rules:
- Use the latest customer message. Do not choose a dish only because an earlier turn mentioned it.
- order_start means the customer wants to order and did not name a dish.
- dish means the latest message names a dish, quantity, size, or add-on.
- size means the latest message only answers a size or add-on question.
- missing lists only fields the customer still needs to provide for this turn.
- Never invent a dish, price, address, or phone number.
- Match the latest message language: Arabic, English, or German.`;

export function looksLikeGeneralRestaurantTurn(text: string): boolean {
  const trimmed = text.trim().replace(/[!.,،?؟…]+$/gu, "").trim();
  if (!trimmed) return false;
  if (/(?:عايز|عاوز|هات|ضيف|اطلب|أطلب).{0,24}(?:برجر|بيتزا|شورب|صنف|طبق)/iu.test(trimmed)) return false;
  return (
    /^(?:هاي|هااي|هلا|أهل[اًا]?|اهلا|أهلا|مرحبا|مرحباً?|hi|hello|hey|yes|ok|okay|أ?يوه|ايوه|تمام|ماشي|اوك|أوك|thanks|thank you|شكرا|شكراً?|متشكر|تسلم|سلام|السلام عليكم|(?:صباح|مساء)ا?\s*(?:الخير|النور|الفل|الورد)|ازيك|إزيك|عامل(?:ة)?\s+ايه|كيفك|كيف حالك|اخبارك|أخبارك)(?:\s+يا\s+\S+)?$/iu.test(trimmed)
    || /^(?:(?:طب|طيب|قولي|لو\s*سمحت)\s+)*(?:انت|أنت|انتي|أنتي)\s*(?:مين|منو|ايه|إيه|ايش|وش)(?:\s+يا\s+\S+)?$/iu.test(trimmed)
    || /^(?:(?:طب|طيب)\s+)*(?:مين|منو|من)\s*(?:انت|أنت|انتي|أنتي)$/iu.test(trimmed)
    || /^(?:who\s+are\s+you|what(?:'s|\s+is)\s+your\s+name)$/iu.test(trimmed)
    || /(?:تساعدني|how can you help|what can you do|بتعمل\s+(?:ايه|إيه))/iu.test(trimmed)
    || /(?:مش\s*فاهم|وضحلي|فهمني|مش\s*واضح|ليه\s*كده|ازاي)/iu.test(trimmed)
    || (!hasNamedFood(trimmed) && /(?:^|\s)(?:ايه|إيه|فين|امتى|ليه|ازاي|مين|هل|تعيد|تقولي|اعرف|روبوت|اسمك|بينا)(?:\s|$|[!.,،?؟])/iu.test(trimmed))
    || /^(?:مع السلامة|باي|bye|تسلم|حاضر|طيب|اوك)$/iu.test(trimmed)
  );
}

function hasNamedFood(text: string): boolean {
  return /(?:برجر|burger|بيتزا|pizza|شورب|صنف|طبق|ساندوتش|مكرون|سلط|عصير)/iu.test(text);
}

export function looksLikeRestaurantLocationPin(text: string): boolean {
  return /(?:^|\s)-?\d{1,2}\.\d+\s*,\s*-?\d{1,3}\.\d+(?:\s|$)/.test(text);
}

export function looksLikeRestaurantDeliveryContact(text: string): boolean {
  return /(?:شارع|عنوان|منطقة|مدينه|مدينة|حي|عمارة|عماره|الدور|(?:^|\s)ش\s|street|address|building|floor|نفس الرقم|الرقم ده)/iu.test(text);
}

export function looksLikeRestaurantPaymentChoice(text: string): boolean {
  return /(?:كاش|نقد|اونلاين|أونلاين|فيزا|visa|بطاقة|بطاقه|كارت|cash|online|card|bar|karte)/iu.test(text);
}

function looksLikeMenuAsk(text: string): boolean {
  return /(?:عندكم\s*ايه|ايه\s*الموجود|ايه\s*الاسعار|الاسعار|الأسعار|هات\s*المنيو|ابعت\s*المنيو|قولي\s*الاسعار)/iu.test(text);
}

export function understandRestaurantTurn(
  text: string,
  recentMessages: Array<{ role: string; content: string }> = [],
): RestaurantTurnUnderstanding {
  const latest = normalizeRestaurantUtterance(text);
  const recentLanguage = [...recentMessages]
    .reverse()
    .filter((message) => message.role === "user")
    .map((message) => languageOf(normalizeRestaurantUtterance(message.content)))
    .find((value) => value === "ar" || value === "de");
  const language = looksLikeRestaurantLocationPin(latest) && !/[\u0600-\u06FF]/.test(latest) && recentLanguage
    ? recentLanguage
    : languageOf(latest);
  const spoken = parseRestaurantSpokenOrder(latest);
  const deliveryContact = looksLikeRestaurantDeliveryContact(latest);
  const locationPin = looksLikeRestaurantLocationPin(latest);
  const quantity = deliveryContact || locationPin ? null : spoken[0]?.quantity ?? null;
  const size = spoken.find((line) => line.variantName)?.variantName ?? null;
  const addons = spoken[0]?.modifierNames ?? [];
  const dishNamed = !deliveryContact && !locationPin && (orderContentTokens(latest).length > 0 || Boolean(quantity) || addons.length > 0 || Boolean(size));

  if (!latest) return turn("other", language, { confidence: 0 });
  if (/(?:حالة|فين|وين).{0,20}(?:طلب|اوردر|أوردر)|(?:طلب|اوردر|أوردر).{0,16}(?:فين|وين)|where is my order|bestellstatus/iu.test(latest)) {
    return turn("status", language, { confidence: 0.9 });
  }
  if (/(?:الخدمات|خدماتكم|what services|welche leistungen)/iu.test(latest)) {
    return turn("services", language, { confidence: 0.86 });
  }
  if (looksLikeRestaurantCartQuestion(latest)) {
    return turn("cart_inspect", language, { confidence: 0.95 });
  }
  if (looksLikeRestaurantOffersQuestion(latest)) {
    return turn("offers", language, { confidence: 0.94 });
  }
  if (looksLikeNonRestaurantCustomerTurn(latest) && !hasNamedFood(latest)) {
    return turn("other", language, { confidence: 0.9 });
  }
  if ((MENU_MARKERS.test(latest) || looksLikeMenuAsk(latest)) && !hasNamedFood(latest) && !Boolean(quantity) && !size && addons.length === 0) {
    return turn("menu", language, { missing: ["dish"], confidence: 0.92 });
  }
  if ((ORDER_START.test(latest) || /(?:^|\s)(?:يلا\s*بينا|جعان)(?:\s|$|[!.,،?؟])/iu.test(latest)) && !dishNamed) {
    return turn("order_start", language, { missing: ["dish"], confidence: 0.94 });
  }
  if (CART_UPDATE.test(latest) || parseRestaurantCartReplacement(latest).length > 0) {
    return turn("cart_update", language, {
      quantity,
      size,
      addons,
      dishQuery: latest,
      confidence: 0.92,
    });
  }
  if (isSizeFollowUp(latest, recentMessages) && (size || addons.length > 0)) {
    return turn("size", language, {
      quantity,
      size,
      addons,
      missing: size ? [] : ["size"],
      confidence: 0.9,
    });
  }
  if (/(?:توصيل|دليفري|delivery|lieferung)/iu.test(latest) && !/(?:بكام|كام|سعر|price|how much)/iu.test(latest)) {
    return turn("fulfillment", language, { fulfillment: "delivery", missing: ["address", "mobile"], confidence: 0.92 });
  }
  if (locationPin) {
    return turn("location", language, { missing: ["address"], confidence: 0.9 });
  }
  if (deliveryContact) {
    return turn("contact", language, { missing: ["payment"], confidence: 0.9 });
  }
  if (looksLikeRestaurantPaymentChoice(latest) && !hasNamedFood(latest)) {
    return turn("payment", language, { confidence: 0.9 });
  }
  if (/^(?:اه|أيوه|ايوه|تمام|ماشي|أكد|اكد|yes|confirm|ja|bestätigen)(?:\s|$|[!.,،?؟])/iu.test(latest)) {
    return turn("confirm", language, { confidence: 0.7 });
  }
  if (/^(?:السلام عليكم|اهلا|أهلا|هاي|ازيك|hello|hi|hallo|صباح الخير|مساء الخير|شكرا)(?:\s|$|[!.,،?؟])/iu.test(latest)) {
    return turn("greeting", language, { confidence: 0.9 });
  }
  if (looksLikeGeneralRestaurantTurn(latest) && !Boolean(quantity) && !size && addons.length === 0) {
    return turn("other", language, { confidence: 0.86 });
  }
  const checkoutOnly = orderContentTokens(latest).length === 0;
  if (checkoutOnly && /(?:استلام|هستلم|pickup|abholung)/iu.test(latest) && !/(?:توصيل|دليفري|delivery|lieferung)/iu.test(latest)) {
    return turn("fulfillment", language, { fulfillment: "pickup", missing: ["location"], confidence: 0.9 });
  }
  if (checkoutOnly && /(?:توصيل|دليفري|delivery|lieferung)/iu.test(latest) && !/(?:بكام|كام|سعر|price|how much)/iu.test(latest)) {
    return turn("fulfillment", language, { fulfillment: "delivery", missing: ["location", "address"], confidence: 0.9 });
  }
  if (checkoutOnly && /(?:لوكيشن|الموقع|دبوس|location|pin|standort)/iu.test(latest)) {
    return turn("location", language, { missing: ["address"], confidence: 0.84 });
  }
  if (!locationPin && /(?:\+?\d[\d\s-]{8,}\d)/.test(latest)) {
    return turn("contact", language, { missing: ["payment"], confidence: 0.8 });
  }
  if (checkoutOnly && looksLikeRestaurantPaymentChoice(latest)) {
    return turn("payment", language, { confidence: 0.86 });
  }
  if (/^(?:في الفرع|at the branch|in der filiale)[!?.]*$/iu.test(latest.trim())) {
    return turn("payment", language, { confidence: 0.86 });
  }
  if (
    dishNamed &&
    !looksLikeNonRestaurantCustomerTurn(latest) &&
    (ORDER_START.test(latest) || /(?:عايز|عاوز|هات|ضيف|ممكن|want|möchte)/iu.test(latest) || Boolean(quantity) || addons.length > 0 || Boolean(size) || orderContentTokens(latest).length > 0)
  ) {
    return turn("dish", language, {
      dishQuery: latest,
      quantity: quantity ?? 1,
      size,
      addons,
      missing: size ? [] : ["size"],
      confidence: 0.88,
    });
  }
  return turn("other", language, { confidence: 0.4 });
}

export function validateRestaurantTurnUnderstanding(raw: unknown): RestaurantTurnUnderstanding | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const intent = RESTAURANT_TURN_INTENTS.includes(row.intent as RestaurantTurnIntent)
    ? (row.intent as RestaurantTurnIntent)
    : null;
  if (!intent) return null;
  const language = row.language === "en" || row.language === "de" || row.language === "ar" ? row.language : "ar";
  const confidence = typeof row.confidence === "number" ? Math.min(1, Math.max(0, row.confidence)) : 0;
  const quantity = typeof row.quantity === "number" && row.quantity >= 1 && row.quantity <= 99 ? Math.floor(row.quantity) : null;
  const addons = Array.isArray(row.addons) ? row.addons.map((value) => String(value ?? "").trim()).filter(Boolean) : [];
  const missing = Array.isArray(row.missing)
    ? row.missing.filter((value): value is RestaurantMissingField =>
        ["dish", "size", "fulfillment", "location", "address", "mobile", "payment"].includes(String(value)),
      )
    : [];
  const fulfillment = row.fulfillment === "pickup" || row.fulfillment === "delivery" ? row.fulfillment : null;
  return {
    language,
    intent,
    dishQuery: typeof row.dishQuery === "string" && row.dishQuery.trim() ? row.dishQuery.trim() : null,
    quantity,
    size: typeof row.size === "string" && row.size.trim() ? row.size.trim() : null,
    addons,
    fulfillment,
    missing,
    confidence,
    source: "model",
  };
}

export function mergeRestaurantTurnUnderstanding(
  rules: RestaurantTurnUnderstanding,
  model: RestaurantTurnUnderstanding | null,
  latest: string,
): RestaurantTurnUnderstanding {
  if (!model || model.confidence < MODEL_CONFIDENCE) return rules;
  if (rules.intent === "dish" && model.intent !== "dish" && model.intent !== "size") {
    return rules;
  }
  if (rules.intent === "order_start" && model.intent === "dish" && !dishGroundedInLatest(model.dishQuery, latest)) {
    return rules;
  }
  if (model.intent === "dish" && !dishGroundedInLatest(model.dishQuery ?? latest, latest) && rules.intent !== "dish") {
    return rules;
  }
  if (looksLikeNonRestaurantCustomerTurn(latest) && (model.intent === "dish" || model.intent === "order_start" || model.intent === "menu" || model.intent === "size")) {
    return rules;
  }
  if (
    (rules.intent === "fulfillment" || rules.intent === "location" || rules.intent === "contact" || rules.intent === "payment" || rules.intent === "confirm" || rules.intent === "cart_update" || rules.intent === "cart_inspect" || rules.intent === "order_start") &&
    (model.intent === "dish" || model.intent === "size" || model.intent === "menu" || model.intent === "order_start")
  ) {
    return rules;
  }
  return {
    ...rules,
    ...model,
    quantity: rules.quantity ?? model.quantity,
    size: rules.size ?? model.size,
    addons: rules.addons.length > 0 ? rules.addons : model.addons,
    dishQuery: rules.intent === "dish" ? rules.dishQuery : model.dishQuery,
    source: "model",
  };
}

export function formatRestaurantUnderstandingBriefing(understanding: RestaurantTurnUnderstanding): string {
  return [
    "RESTAURANT TURN UNDERSTANDING",
    `language=${understanding.language}`,
    `intent=${understanding.intent}`,
    `dish=${understanding.dishQuery ?? "none"}`,
    `quantity=${understanding.quantity ?? "none"}`,
    `size=${understanding.size ?? "none"}`,
    `addons=${understanding.addons.join(", ") || "none"}`,
    `fulfillment=${understanding.fulfillment ?? "none"}`,
    `missing=${understanding.missing.join(", ") || "none"}`,
    understanding.intent === "order_start" || understanding.intent === "menu"
      ? "Show the full published menu and ask what the customer wants. Do not reuse a dish from earlier in the conversation."
      : "Answer this turn only from restaurant tool results. Ask only for the missing field.",
  ].join("\n");
}

export async function planRestaurantTurn(input: {
  gateway: RuntimeGatewayPort;
  utterance: string;
  recentMessages: Array<{ role: string; content: string }>;
  providerKey?: string;
  model?: string;
  companyId: string;
  conversationId: string;
  userId?: string | null;
}): Promise<RestaurantTurnUnderstanding> {
  const rules = understandRestaurantTurn(input.utterance, input.recentMessages);
  const companyId = input.companyId.trim();
  if (!companyId || !input.utterance.trim()) return rules;
  try {
    const response = await withTimeout(
      input.gateway.chatCompletion({
        messages: [
          { role: "system", content: PLANNER_SYSTEM },
          {
            role: "user",
            content: [
              "recentTurns:",
              input.recentMessages
                .slice(-6)
                .map((message) => `${message.role}: ${String(message.content ?? "").slice(0, 300)}`)
                .join("\n") || "(none)",
              `latestCustomerMessage: ${input.utterance.trim()}`,
            ].join("\n"),
          },
        ],
        providerKey: input.providerKey,
        model: input.model,
        temperature: 0,
        maxTokens: 300,
        context: {
          companyId,
          conversationId: input.conversationId,
          userId: input.userId ?? undefined,
        },
        metadata: { restaurantTurnPlanner: true },
      }),
      PLANNER_TIMEOUT_MS,
    );
    return mergeRestaurantTurnUnderstanding(rules, validateRestaurantTurnUnderstanding(parseJsonObject(response.text ?? "")), input.utterance);
  } catch {
    return rules;
  }
}

function turn(
  intent: RestaurantTurnIntent,
  language: RestaurantTurnLanguage,
  extra: Partial<RestaurantTurnUnderstanding> & { confidence: number },
): RestaurantTurnUnderstanding {
  return {
    language,
    intent,
    dishQuery: extra.dishQuery ?? null,
    quantity: extra.quantity ?? null,
    size: extra.size ?? null,
    addons: extra.addons ?? [],
    fulfillment: extra.fulfillment ?? null,
    missing: extra.missing ?? [],
    confidence: extra.confidence,
    source: "rules",
  };
}

function orderContentTokens(text: string): string[] {
  return foldRestaurantSpeech(text)
    .split(" ")
    .map((token) => token.replace(/^و/, "").replace(/^ال/, ""))
    .filter((token) => token.length >= 3 && !FOLDED_ORDER_FILLER.has(token) && !isOrderWord(token) && !/^\d+$/.test(token));
}

function normalizeRestaurantUtterance(text: string): string {
  return text
    .trim()
    .replace(/(عايز|عاوز|ابي|أبي)\1+/gu, "$1")
    .replace(/\S+/gu, (word) => {
      const folded = foldRestaurantSpeech(word);
      if (!isOrderWord(folded)) return word;
      return /[a-z]/i.test(word) ? "order" : "اوردر";
    });
}

function isOrderWord(token: string): boolean {
  const folded = foldRestaurantSpeech(token);
  if (folded.length < 4) return false;
  if (folded === "اوردر" || folded === "order") return true;
  if (folded.startsWith("اورد") && editDistance(folded, "اوردر") <= 1) return true;
  return /^[a-z]+$/.test(folded) && folded.startsWith("ord") && editDistance(folded, "order") <= 1;
}

function editDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (!left) return right.length;
  if (!right) return left.length;
  const rows = Array.from({ length: left.length + 1 }, (_, index) => index);
  for (let i = 1; i <= right.length; i += 1) {
    let previous = i - 1;
    rows[0] = i;
    for (let j = 1; j <= left.length; j += 1) {
      const current = rows[j]!;
      const cost = left[j - 1] === right[i - 1] ? 0 : 1;
      rows[j] = Math.min(rows[j]! + 1, rows[j - 1]! + 1, previous + cost);
      previous = current;
    }
  }
  return rows[left.length]!;
}

function languageOf(text: string): RestaurantTurnLanguage {
  return detectCustomerLanguage(text) ?? (/[\u0600-\u06FF]/.test(text) ? "ar" : "en");
}

function dishGroundedInLatest(dishQuery: string | null, latest: string): boolean {
  const haystack = foldRestaurantSpeech(latest);
  const needle = foldRestaurantSpeech(dishQuery ?? "");
  if (!haystack) return false;
  if (orderContentTokens(normalizeRestaurantUtterance(latest)).length > 0 && !looksLikeGeneralRestaurantTurn(latest)) return true;
  if (!needle) return false;
  return needle.split(" ").some((token) => token.length >= 4 && haystack.includes(token));
}

function isSizeFollowUp(latest: string, recentMessages: Array<{ role: string; content: string }>): boolean {
  const folded = foldRestaurantSpeech(latest);
  if (!folded) return false;
  const spoken = parseRestaurantSpokenOrder(latest);
  if (!spoken.some((line) => line.variantName || line.modifierNames.length > 0)) return false;
  const previousAssistant = [...recentMessages].reverse().find((message) => message.role === "assistant")?.content ?? "";
  if (!/(?:الحجم|size|größe|اختار الحجم|choose the required size)/iu.test(previousAssistant)) return false;
  const sizeTokens = new Set(spoken.map((line) => foldRestaurantSpeech(line.variantName)).filter(Boolean));
  const addonTokens = new Set(spoken.flatMap((line) => line.modifierNames.map((name) => foldRestaurantSpeech(name))));
  const leftover = folded.split(" ").filter((token) =>
    token
    && !SIZE_ONLY_STOP.has(token)
    && !ORDER_FILLER.has(token)
    && !sizeTokens.has(token)
    && !addonTokens.has(token)
    && token !== "واحد" && token !== "واحدة" && token !== "واحده" && token !== "واخد" && token !== "واخده"
    && token !== "اتنين" && token !== "اثنين"
    && token !== "one" && token !== "two" && token !== "three"
    && !/^\d+$/.test(token)
  );
  return leftover.length === 0;
}

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("restaurant_turn_planner_timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
