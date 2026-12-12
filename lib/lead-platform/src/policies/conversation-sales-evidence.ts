/**
 * Deterministic sales evidence from stored conversation text.
 * Model-supplied booleans are not an input. Audit phrases are redacted customer matches.
 */
import type { SalesEvidence } from "./lead-qualification-policy.js";

const BUYING_INTENT =
  /\b(i want to buy|i'd like to buy|i would like to buy|ready to buy|want to purchase|want to order|interested in buying|interested in purchasing|send me a quote|request a quote|please send (?:me )?a quote|ich möchte kaufen|möchte kaufen|will kaufen|bitte ein angebot|angebot schicken)\b|(?<!nicht )(?<!nicht\s)\b(?:buy|buying|purchase|purchasing|order|ordering|kaufen)\b|(?:عايز(?:ة|ه|ين)?|عاوز(?:ة|ه|ين)?|ابي|أبي|ابغى|أبغى|بدي|ودي)\s*(?:أشتري|اشتري|هشتري)|هشتري|أشتري|اشتري|نشتري|عرض\s*(?:ال)?سعر|ا?بعت(?:لي|وا)?\s*عرض/iu;

const COMMERCIAL_INTENT =
  /\b(i am ready to purchase|ready to purchase|send me a quotation|i need a price proposal|price proposal|can i schedule a demo|schedule a demo|book a demo|i want to book|i want to order|what are the steps to start|how do we start|have your sales team contact me|sales team contact me|volume discount|payment terms|quote please|quotation please|can i get a quote|i need a quote|prepare a quote|draft a quote)\b|\b(angebot bitte|kostenvoranschlag|demo vereinbaren|termin für eine demo|ich möchte bestellen|wie starten wir)\b|(?:عايز|عاوز|ابي|أبي|بدي|ودي|أريد|أرغب)\s*(?:في\s*)?(?:شراء|أطلب|اطلب|أحجز|احجز|ديمو|عرض سعر|عرض تجريبي)|ابعت(?:لي|وا)?\s*(?:عرض|كوت)|احجز(?:لي)?|اطلب(?:ه|ها)?|خطوات\s*(?:البداية|البدء)|ازاي\s*نبدأ|إزاي\s*نبدأ|المبيعات\s*يكلم|كلم(?:ني|وني)|اتصل(?:وا)?\s*(?:عليا|بيا)|خصم\s*(?:كمية|للكمية)|شروط\s*الدفع/iu;

const INTENT_NEGATION =
  /\b(do not want to buy|don't want to buy|dont want to buy|not ready to buy|not ready to purchase|do not want a quote|don't want a quote)\b|\b(möchte noch nicht kaufen|möchte nicht kaufen|will nicht kaufen|nicht kaufen)\b|مش\s*(?:عايز|عاوز|هشتري|اشتري)|لا\s*أريد\s*(?:الشراء|شراء)|مش\s*هطلب/iu;

const AVAILABILITY = /\b(available|availability|in stock|verfügbar)\b|متاح|متوفر|موجود/iu;
const ORDER_INTENT = /\b(order|purchase|book)\b|اطلب|أطلب|احجز|أحجز|اشتري|أشتري/iu;

const STATED_NEED = /\b(i need|we need|looking for|ich brauche|wir brauchen)\b|محتاج|نحتاج|عايز(?:ين)?\s*(?:نظام|حل)/iu;

const PRODUCT_INTEREST = /\b(products?|produkt|produkte|service|services)\b|منتج|خدمة|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+/iu;

const BUDGET = /\b(budget|budgetrahmen)\b|ميزانية|\b\d[\d,]*\s*(?:egp|usd|eur|euro|جنيه)\b/iu;

const NOT_A_FIT = /\b(not interested|no thanks|kein interesse|nicht interessiert)\b|مش مهتم|لا أريد|مش عايز/iu;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

const PHONE = /(?:\+|00)?\d[\d\s\-()]{7,}\d/;

const AUDIT_BOOLEAN_KEYS = [
  "productInterest",
  "statedNeed",
  "explicitBuyingIntent",
  "contactAvailable",
  "companyIdentified",
  "businessUseCase",
  "purchaseTiming",
  "budgetKnown",
  "decisionAuthorityKnown",
  "notAFit",
  "conflictingSignals",
] as const;

export type CommercialIntentKind =
  | "purchase"
  | "quote"
  | "demo"
  | "booking"
  | "onboarding"
  | "sales_contact"
  | "negotiation"
  | "availability_order";

export type CommercialIntentEvidence = {
  kind: CommercialIntentKind;
  phrase: string;
};

function corpusOf(texts: readonly string[]): string {
  return texts
    .filter((text) => typeof text === "string")
    .map((text) => text.slice(0, 500))
    .join("\n");
}

function redactEvidencePhrase(value: string): string {
  return value
    .replace(EMAIL, "[contact]")
    .replace(PHONE, "[contact]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function classifyIntent(corpus: string): CommercialIntentEvidence | null {
  if (!corpus.trim() || INTENT_NEGATION.test(corpus)) return null;
  const checks: Array<[CommercialIntentKind, RegExp]> = [
    ["quote", /\b(quote|quotation|price proposal)\b|عرض\s*(?:ال)?سعر|angebot|kostenvoranschlag/iu],
    ["demo", /\b(demo|demonstration)\b|ديمو|عرض تجريبي/iu],
    ["booking", /\b(book|booking|order)\b|احجز|أحجز|اطلب|أطلب/iu],
    ["onboarding", /\b(steps to start|how do we start|onboard)\b|خطوات\s*(?:البداية|البدء)|ازاي\s*نبدأ|إزاي\s*نبدأ|wie starten/iu],
    ["sales_contact", /\b(sales team|contact me|call me)\b|المبيعات|كلمني|كلموني|اتصل/iu],
    ["negotiation", /\b(volume discount|payment terms)\b|خصم|شروط\s*الدفع|zahlungsbedingungen|mengenrabatt/iu],
    ["purchase", BUYING_INTENT],
  ];
  for (const [kind, pattern] of checks) {
    const match = corpus.match(pattern);
    if (match?.[0]) return { kind, phrase: redactEvidencePhrase(match[0]) };
  }
  if (AVAILABILITY.test(corpus) && ORDER_INTENT.test(corpus)) {
    const match = corpus.match(AVAILABILITY);
    return { kind: "availability_order", phrase: redactEvidencePhrase(match?.[0] ?? "available") };
  }
  if (COMMERCIAL_INTENT.test(corpus) || BUYING_INTENT.test(corpus)) {
    const match = corpus.match(COMMERCIAL_INTENT) ?? corpus.match(BUYING_INTENT);
    return { kind: "purchase", phrase: redactEvidencePhrase(match?.[0] ?? "purchase") };
  }
  return null;
}

export function extractCommercialIntentEvidence(texts: readonly string[]): CommercialIntentEvidence | null {
  return classifyIntent(corpusOf(texts));
}

export function extractSalesEvidenceFromConversation(texts: readonly string[]): SalesEvidence {
  const corpus = corpusOf(texts);
  if (!corpus.trim()) return {};

  const intent = classifyIntent(corpus);
  const explicitBuyingIntent = intent !== null;
  const notAFit = NOT_A_FIT.test(corpus);
  const evidence: SalesEvidence = {};
  if (PRODUCT_INTEREST.test(corpus)) evidence.productInterest = true;
  if (STATED_NEED.test(corpus)) evidence.statedNeed = true;
  if (explicitBuyingIntent) evidence.explicitBuyingIntent = true;
  if (EMAIL.test(corpus) || PHONE.test(corpus)) evidence.contactAvailable = true;
  if (BUDGET.test(corpus)) evidence.budgetKnown = true;
  if (notAFit) evidence.notAFit = true;
  if (explicitBuyingIntent && notAFit) evidence.conflictingSignals = true;
  if (intent?.kind === "sales_contact") evidence.intendedNextStep = "sales_contact";
  if (intent?.kind === "demo") evidence.intendedNextStep = "demo";
  if (intent?.kind === "quote") evidence.intendedNextStep = "quote";
  return evidence;
}

/** Booleans only. Never includes message text or free-form next steps. */
export function salesEvidenceAuditSnapshot(evidence: SalesEvidence): Record<string, boolean> {
  const snapshot: Record<string, boolean> = {};
  for (const key of AUDIT_BOOLEAN_KEYS) {
    const value = evidence[key];
    if (typeof value === "boolean") snapshot[key] = value;
  }
  return snapshot;
}
