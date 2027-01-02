/**
 * Deterministic compound / multi-intent turn planning for sales chat.
 * Splits one customer bubble into clauses, classifies each, and (when mixed)
 * sequences replies so sticky catalog never eats identity/help/demo halves.
 */
import {
  looksLikeDemoRequest,
  looksLikeQuoteRequest,
  trySalesConversationTurn,
  type SalesFocusProduct,
  type SalesToolRoute,
} from "./sales-conversation-turn.js";

export type CompoundClauseIntent =
  | "help"
  | "identity"
  | "quote"
  | "demo"
  | "product"
  | "unknown";

export type CompoundClausePlan = {
  text: string;
  intent: CompoundClauseIntent;
};

export type CompoundSalesTurnPlan = {
  clauses: CompoundClausePlan[];
  /** True when ≥2 distinct actionable intents appear (needs sequenced reply). */
  isMixed: boolean;
};

/**
 * Split on question marks, spaced coordinators, and Arabic "و" glued to the next
 * clause ("وفيه", "وعاملين") which WhatsApp users rarely space.
 */
const CLAUSE_SPLIT =
  /(?:\s*[?؟]+\s*|\s+(?:و|او|أو|or)\s+|و(?=فيه|في\b|عندك|عندكم|فيكم|كام|بكام|بكم|عايز|عايزة|محتاج|عامل|ديمو|demo|عرض)|\s*[,،]\s*(?=(?:انت|أنت|مين|منو|كام|بكام|بكم|عايز|عايزة|ابي|أبي|محتاج|فيه|في|عندك|عندكم|ديمو|demo|عرض)))/iu;

/** Clause-level identity — no whole-message product-noun exclusion. */
export function looksLikeIdentityClause(text: string): boolean {
  const trimmed = text
    .trim()
    .replace(/[!.,،?؟…]+$/gu, "")
    .trim();
  if (!trimmed) return false;
  return (
    /^(?:(?:طب|طيب|قولي|قولّي|لو\s*سمحت)\s+)*(?:انت|أنت|انتي|أنتي)\s*(?:مين|منو|ايه|إيه|ايش|وش)(?:\s+يا\s+\S+)?$/iu.test(
      trimmed,
    ) ||
    /^(?:(?:طب|طيب)\s+)*(?:مين|منو|من)\s*(?:انت|أنت|انتي|أنتي)(?:\s+يا\s+\S+)?$/iu.test(trimmed) ||
    /^(?:ايه|إيه|ايش|وش)\s*(?:هو\s+)?اسمك$/iu.test(trimmed) ||
    /^(?:عرف(?:ني)?|عرّف(?:ني)?)\s*(?:بنفسك|على\s*نفسك|نفسك)$/iu.test(trimmed) ||
    /^(?:who\s+are\s+you|what(?:'s|\s+is)\s+your\s+name|introduce\s+yourself)$/iu.test(trimmed)
  );
}

export function looksLikeHelpClause(text: string): boolean {
  const normalized = text
    .replace(/[?؟!.,،…]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return false;
  if (
    /^(?:ازاي|إزاي|كيف|how)\s+(?:تقدر|بتقدر|ممكن)?\s*[تب]?ساعدني/iu.test(normalized) ||
    /^(?:ايه|إيه|ايش|وش)\s+(?:تقدر|بتقدر)\s+(?:تسوي|تعمل)/iu.test(normalized) ||
    /^(?:how can you help(?: me)?|what can you do)\b/iu.test(normalized) ||
    /(?:تقدر|بتقدر)\s+[تب]?ساعدني\s*(?:ازاي|إزاي|كيف)?$/iu.test(normalized) ||
    /^(?:ايه|إيه)\s+الخدمات(?:\s+اللي\s+عندكم)?$/iu.test(normalized)
  ) {
    return true;
  }
  return false;
}

export function looksLikeProductClause(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (looksLikeIdentityClause(trimmed) || looksLikeHelpClause(trimmed)) return false;
  if (looksLikeDemoRequest(trimmed) && !/(?:سعر|بكام|بكم|ثمن|price|منتج|كرسي|سيستم|جز)/iu.test(trimmed)) {
    return false;
  }
  if (looksLikeQuoteRequest(trimmed) && !/(?:سعر|بكام|بكم|كرسي|منتج|sku)/iu.test(trimmed)) {
    return false;
  }
  return (
    /(?:سعر|بكام|بكم|ثمن|\bprice\b|\bcost\b|how\s+much)/iu.test(trimmed) ||
    /(?:عندك|عندكم|فيه|فيكم|موجود|متاح|متوفر|وريني|فرجيني|ابحث|دور)/iu.test(trimmed) ||
    /(?:كرسي|سيستم|جزم|جزه|منتج|كتالوج|موبايل|ايفون|لبس|بيتزا|\bsku\b)/iu.test(trimmed) ||
    /\b[A-Z]{2,}[-_][A-Z0-9._-]{1,40}\b/.test(trimmed)
  );
}

export function classifyCompoundClause(text: string): CompoundClauseIntent {
  const trimmed = text.trim();
  if (!trimmed) return "unknown";
  if (looksLikeIdentityClause(trimmed)) return "identity";
  if (looksLikeHelpClause(trimmed)) return "help";
  if (looksLikeQuoteRequest(trimmed)) return "quote";
  if (looksLikeDemoRequest(trimmed)) return "demo";
  if (looksLikeProductClause(trimmed)) return "product";
  return "unknown";
}

/**
 * Split a customer bubble into clauses for multi-intent planning.
 * Prefers question marks and coordinating "و/او"; falls back to the whole string.
 */
export function splitCustomerClauses(text: string): string[] {
  const raw = text.trim();
  if (!raw) return [];
  const parts = raw
    .split(CLAUSE_SPLIT)
    .map((part) => part.trim().replace(/^[?؟.,،]+|[?؟.,،]+$/gu, "").trim())
    .filter((part) => part.length > 0);
  if (parts.length <= 1) return [raw];
  // Avoid over-splitting short fragments.
  return parts.filter((part) => part.length >= 2);
}

const ACTIONABLE: ReadonlySet<CompoundClauseIntent> = new Set([
  "help",
  "identity",
  "quote",
  "demo",
  "product",
]);

export function planCompoundSalesTurn(text: string): CompoundSalesTurnPlan {
  const clauses = splitCustomerClauses(text).map((clauseText) => ({
    text: clauseText,
    intent: classifyCompoundClause(clauseText),
  }));
  const actionable = new Set(
    clauses.map((clause) => clause.intent).filter((intent) => ACTIONABLE.has(intent)),
  );
  return {
    clauses,
    isMixed: actionable.size >= 2,
  };
}

/** True when whole-message early exits would drop a second intent. */
export function hasCompoundMixedSalesIntents(text: string): boolean {
  return planCompoundSalesTurn(text).isMixed;
}

export function clauseAllowsStickyProduct(intent: CompoundClauseIntent): boolean {
  return intent === "product" || intent === "quote";
}

const INTENT_ORDER: CompoundClauseIntent[] = [
  "identity",
  "help",
  "product",
  "quote",
  "demo",
];

function sortClausesForReply(clauses: CompoundClausePlan[]): CompoundClausePlan[] {
  return [...clauses].sort(
    (a, b) => INTENT_ORDER.indexOf(a.intent) - INTENT_ORDER.indexOf(b.intent),
  );
}

function mergeCompoundCustomerReply(parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
}

function formatSimpleProductReply(
  products: Array<Record<string, unknown>>,
  language: "ar" | "en" | "de",
): string {
  if (products.length === 0) {
    if (language === "en") return "I couldn't find that product. Send the name or SKU again.";
    if (language === "de") return "Produkt nicht gefunden. Bitte Name oder SKU erneut senden.";
    return "ملقتش المنتج ده. ابعت الاسم أو الرمز تاني.";
  }
  const lines = products.slice(0, 3).map((record) => {
    const name = String(record.name ?? "").trim();
    const sku = String(record.sku ?? "").trim();
    const title = name && sku ? `${name} (${sku})` : name || sku || "منتج";
    const price = record.price;
    let amount = "";
    if (price && typeof price === "object") {
      const blob = price as Record<string, unknown>;
      if (blob.status === "listed" && blob.amount != null) {
        amount = ` — ${blob.amount} ${String(blob.currency ?? "").trim()}`.trimEnd();
      }
    }
    return `- ${title}${amount}`;
  });
  if (language === "en") return ["Here's what I found:", ...lines].join("\n");
  if (language === "de") return ["Das habe ich gefunden:", ...lines].join("\n");
  return ["لقيت الآتي:", ...lines].join("\n");
}

function identityIntroReply(capabilityLines: readonly string[], welcome?: string | null): string {
  const intro = welcome?.trim() || "أنا المساعد الذكي للشركة على الشات.";
  if (capabilityLines.length === 0) return `${intro} قولّي محتاج مساعدة في إيه.`;
  return [intro, "أقدر أساعدك في:", ...capabilityLines.map((line) => `- ${line}`), "قولّي محتاج إيه؟"].join(
    "\n",
  );
}

function helpCapabilitiesReply(capabilityLines: readonly string[]): string | null {
  if (capabilityLines.length === 0) return null;
  return ["أقدر أساعدك في:", ...capabilityLines.map((line) => `- ${line}`), "قولّي محتاج إيه؟"].join("\n");
}

/**
 * When a bubble mixes sales intents, answer each clause in a fixed order and
 * never sticky-search the catalog for identity/help/demo halves.
 */
export async function tryCompoundSalesTurn(input: {
  text: string;
  allowedToolKeys: readonly string[];
  route: SalesToolRoute;
  focusProduct?: SalesFocusProduct | null;
  capabilityLines?: readonly string[];
}): Promise<string | null> {
  const plan = planCompoundSalesTurn(input.text);
  if (!plan.isMixed) return null;

  const ordered = sortClausesForReply(
    plan.clauses.filter((clause) => ACTIONABLE.has(clause.intent)),
  );
  const parts: string[] = [];
  const capabilities = input.capabilityLines ?? [];
  const language = /[a-z]/i.test(input.text) && !/[\u0600-\u06FF]/.test(input.text)
    ? (/[äöüß]/i.test(input.text) ? "de" : "en")
    : "ar";

  for (const clause of ordered) {
    if (clause.intent === "identity") {
      parts.push(identityIntroReply(capabilities));
      continue;
    }
    if (clause.intent === "help") {
      const help = helpCapabilitiesReply(capabilities);
      if (help) parts.push(help);
      continue;
    }
    if (clause.intent === "quote" || clause.intent === "demo") {
      const sales = await trySalesConversationTurn({
        text: clause.text,
        allowedToolKeys: input.allowedToolKeys,
        focusProduct: clause.intent === "quote" ? input.focusProduct : null,
        route: input.route,
      });
      if (sales) parts.push(sales);
      continue;
    }
    if (clause.intent === "product") {
      if (!input.allowedToolKeys.includes("search_products")) {
        parts.push(
          language === "en"
            ? "I can't look up products right now."
            : language === "de"
              ? "Produktkatalog ist gerade nicht verfügbar."
              : "البحث في المنتجات غير متاح دلوقتي.",
        );
        continue;
      }
      const routed = await input.route("search_products", {
        query: clause.text,
        limit: 3,
      });
      const products = Array.isArray(routed.output?.products)
        ? (routed.output!.products as Array<Record<string, unknown>>)
        : [];
      parts.push(formatSimpleProductReply(products, language));
    }
  }

  const merged = mergeCompoundCustomerReply(parts);
  return merged || null;
}
