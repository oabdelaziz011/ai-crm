import { classifyRestaurantCustomerIntent } from "@workspace/ai-tool-router";
import type { RuntimeGatewayChatRequest } from "../ports/runtime-ports.js";

const RESTAURANT_BRIEFING_MARKER = "RESTAURANT BRIEFING";
const RESTAURANT_CONTEXT_UNAVAILABLE =
  "Restaurant configuration could not be loaded";

export type RestaurantServiceFlags = {
  pickup: boolean;
  delivery: boolean;
  dineIn: boolean;
  cash: boolean;
  onlinePayment: boolean;
};

export function restaurantToolsOffered(
  allowedToolKeys: readonly string[] | null | undefined,
  tools: readonly unknown[] | null | undefined,
): boolean {
  if ((allowedToolKeys ?? []).some((key) => key.startsWith("restaurant_"))) return true;
  return (tools ?? []).some((tool) => {
    if (!tool || typeof tool !== "object") return false;
    const record = tool as { name?: unknown; function?: { name?: unknown } };
    const name =
      typeof record.function?.name === "string"
        ? record.function.name
        : typeof record.name === "string"
          ? record.name
          : "";
    return name.startsWith("restaurant_");
  });
}

export function restaurantBriefingFromMessages(
  messages: RuntimeGatewayChatRequest["messages"],
): string | null {
  for (const message of messages) {
    const content = String(message.content ?? "");
    if (content.includes(RESTAURANT_BRIEFING_MARKER)) return content;
  }
  return null;
}

export function restaurantRuntimeContextAvailable(input: {
  allowedToolKeys?: readonly string[] | null;
  tools?: readonly unknown[] | null;
  messages: RuntimeGatewayChatRequest["messages"];
}): boolean {
  return (
    restaurantToolsOffered(input.allowedToolKeys, input.tools) ||
    restaurantBriefingFromMessages(input.messages) != null
  );
}

function looksLikeDeliveryCoverageQuestion(text: string): boolean {
  const trimmed = text.trim().replace(/[!.,،?؟…]+$/gu, "").trim();
  if (!trimmed) return false;
  return /(?:بتوصل|بتوصلو|بتوصلوا|توصلو|توصلون|توصّل|توصيل|التوصيل|delivery|shipping|liefern).{0,48}(?:ل|في|فى|الى|إلى|لـ)|(?:هل|فيه|فى|في)\s*(?:عندكم\s*)?(?:توصيل|delivery)|(?:توصيل|delivery).{0,24}(?:متاح|لـ|ل|في|فى)/iu.test(
    trimmed,
  );
}

export function looksLikeRestaurantServiceDiscoveryQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (looksLikeDeliveryCoverageQuestion(trimmed)) return false;
  if (classifyRestaurantCustomerIntent(trimmed) === "hours") return false;
  if (classifyRestaurantCustomerIntent(trimmed) === "menu_browse") return false;
  if (classifyRestaurantCustomerIntent(trimmed) === "menu_image") return false;
  if (/(?:كتالوج|catalog|منتج|منتجات|products?\b)/iu.test(trimmed)) return false;
  if (classifyRestaurantCustomerIntent(trimmed) === "service_discovery") return true;
  return /(?:what services|which services|services do you|what do you offer|الخدمات|خدماتكم|بتقدموا)/iu.test(
    trimmed,
  );
}

export function parseRestaurantServiceFlags(briefing: string): RestaurantServiceFlags | null {
  const match = briefing.match(
    /Services enabled:\s*pickup=(true|false);\s*delivery=(true|false);\s*dineIn=(true|false);\s*cash=(true|false);\s*onlinePayment=(true|false)\./i,
  );
  if (!match) return null;
  return {
    pickup: match[1] === "true",
    delivery: match[2] === "true",
    dineIn: match[3] === "true",
    cash: match[4] === "true",
    onlinePayment: match[5] === "true",
  };
}

function replyLanguage(text: string): "ar" | "en" {
  return /[\u0600-\u06FF]/.test(text) ? "ar" : "en";
}

function unavailableReply(language: "ar" | "en"): string {
  return language === "ar"
    ? "معلومات المطعم غير متاحة مؤقتًا. مش هقدر أأكد الخدمات أو طرق الدفع دلوقتي."
    : "Restaurant information is temporarily unavailable. I cannot confirm services or payment methods right now.";
}

function serviceDiscoveryReply(flags: RestaurantServiceFlags, language: "ar" | "en"): string {
  const fulfillment =
    language === "ar"
      ? [
          flags.pickup ? "الاستلام من الفرع" : null,
          flags.delivery ? "التوصيل" : null,
          flags.dineIn ? "التناول في المطعم" : null,
        ]
      : [flags.pickup ? "pickup" : null, flags.delivery ? "delivery" : null, flags.dineIn ? "dine-in" : null];
  const payments =
    language === "ar"
      ? [flags.cash ? "كاش" : null, flags.onlinePayment ? "أونلاين" : null]
      : [flags.cash ? "cash" : null, flags.onlinePayment ? "online" : null];
  const disabled =
    language === "ar"
      ? [
          flags.pickup ? null : "الاستلام من الفرع",
          flags.delivery ? null : "التوصيل",
          flags.dineIn ? null : "التناول في المطعم",
          flags.cash ? null : "الدفع كاش",
          flags.onlinePayment ? null : "الدفع أونلاين",
        ]
      : [
          flags.pickup ? null : "pickup",
          flags.delivery ? null : "delivery",
          flags.dineIn ? null : "dine-in",
          flags.cash ? null : "cash payment",
          flags.onlinePayment ? null : "online payment",
        ];
  const enabledFulfillment = fulfillment.filter((label): label is string => Boolean(label));
  const enabledPayments = payments.filter((label): label is string => Boolean(label));
  const unavailable = disabled.filter((label): label is string => Boolean(label));

  if (language === "ar") {
    const lines = ["طلبات المطعم:", "- المنيو المنشور"];
    for (const label of enabledFulfillment) lines.push(`- ${label}`);
    if (enabledPayments.length > 0) lines.push(`طرق الدفع: ${enabledPayments.join("، ")}.`);
    if (unavailable.length > 0) lines.push(`غير متاح حاليًا: ${unavailable.join("، ")}.`);
    return lines.join("\n");
  }

  const lines = ["Restaurant orders:", "- Published menu"];
  for (const label of enabledFulfillment) lines.push(`- ${label}`);
  if (enabledPayments.length > 0) lines.push(`Payment: ${enabledPayments.join(", ")}.`);
  if (unavailable.length > 0) lines.push(`Not available right now: ${unavailable.join(", ")}.`);
  return lines.join("\n");
}

/**
 * Restaurant service questions must use the injected briefing.
 * Returns null when the turn should continue to the model and restaurant tools.
 */
function customerSuppliedCoverageCoordinates(text: string): boolean {
  return /(?:https?:\/\/|maps\.app|goo\.gl\/maps|-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+)/iu.test(text);
}

function extractRestaurantCoveragePlace(text: string): string | null {
  const trimmed = text.trim().replace(/[!.,،?؟…]+$/gu, "").trim();
  const match =
    /(?:بتوصل(?:وا|ون|و)?|توصل(?:وا|ون|و)?|توصّل(?:وا|ون|و)?|توصيل|التوصيل|delivery|shipping)\s*(?:لـ|إلى|الى|في|فى)?\s*(.+)$/iu.exec(
      trimmed,
    );
  const rawPlace = match?.[1]?.replace(/^(?:محافظة|المحافظة|منطقة|المنطقة)\s+/iu, "").trim() ?? "";
  const place = normalizeRestaurantCoveragePlace(rawPlace);
  return place.length >= 2 ? place : null;
}

/** "للقاهرة" is ل + القاهرة with the alef often dropped; "للندن" is ل + لندن. */
function normalizeRestaurantCoveragePlace(place: string): string {
  if (/^لل(?!ل)/u.test(place)) return `ال${place.slice(2)}`;
  if (/^لل/u.test(place)) return place.slice(1);
  if (/^ل(?:ال|محافظة|منطقة)/u.test(place)) return place.slice(1);
  return place;
}

/**
 * Restaurant coverage checks need a map pin. A city or area name alone is not
 * reliable coverage data, so the assistant must ask for confirmation instead of
 * claiming that a place is covered or uncovered.
 */
export function restaurantDeliveryCoverageConfirmationReply(latestCustomerText: string): string | null {
  const trimmed = latestCustomerText.trim();
  if (!trimmed || !looksLikeDeliveryCoverageQuestion(trimmed)) return null;
  if (customerSuppliedCoverageCoordinates(trimmed)) return null;
  if (/(?:ملخص|تأكيد|الطلب|الضريبة|الإجمالي|السلة|summary|confirm)/iu.test(trimmed)) return null;
  const place = extractRestaurantCoveragePlace(trimmed);
  if (!place || place.length > 40) return null;
  if (replyLanguage(trimmed) === "en") {
    return `I cannot confirm delivery coverage for ${place} from the place name alone. Coverage needs confirmation with a map pin or exact location.`;
  }
  return `مش هقدر أأكد تغطية التوصيل لـ ${place} من اسم المكان بس. التغطية محتاجة تأكيد، ابعت لوكيشن أو دبوس خريطة.`;
}

export function restaurantServiceDiscoveryReply(
  messages: RuntimeGatewayChatRequest["messages"],
  latestCustomerText: string,
): string | null {
  if (!looksLikeRestaurantServiceDiscoveryQuestion(latestCustomerText)) return null;
  const briefing = restaurantBriefingFromMessages(messages);
  if (!briefing) return null;
  const language = replyLanguage(latestCustomerText);
  if (briefing.includes(RESTAURANT_CONTEXT_UNAVAILABLE)) return unavailableReply(language);
  const flags = parseRestaurantServiceFlags(briefing);
  if (!flags) return null;
  return serviceDiscoveryReply(flags, language);
}
