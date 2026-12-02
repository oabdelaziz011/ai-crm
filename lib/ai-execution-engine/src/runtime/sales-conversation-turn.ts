/**
 * Deterministic demo and quote turns.
 * The model is not asked to decide whether these tools run.
 */
import { detectCustomerLanguage } from "./customer-language.js";

export type SalesToolRouteResult = {
  status: string;
  output: Record<string, unknown> | null;
  errorMessage?: string | null;
};

export type SalesToolRoute = (
  toolKey: string,
  toolInput: Record<string, unknown>,
) => Promise<SalesToolRouteResult>;

export type SalesFocusProduct = {
  productId?: string | null;
  name?: string | null;
  sku?: string | null;
};

type SalesLanguage = "ar" | "en" | "de";

export function salesCalendarYmd(offsetDays = 0, now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  if (offsetDays === 0) return today;
  const [year, month, day] = today.split("-").map((part) => Number(part));
  const utc = new Date(Date.UTC(year!, month! - 1, day! + offsetDays));
  return utc.toISOString().slice(0, 10);
}

function salesLanguage(text: string): SalesLanguage {
  return detectCustomerLanguage(text) ?? "ar";
}

/** Quote / commercial offer request across AR dialects + EN/DE. */
export function looksLikeQuoteRequest(text: string): boolean {
  return (
    /\b(?:quote|quotation|angebot|kostenvoranschlag)\b/iu.test(text) ||
    /عرض\s*(?:ال)?سعر|ابعت(?:ي|وا|لي)?\s*(?:لي\s*)?عرض|ا?بعت(?:لي|وا)?\s*عرض|عايز(?:ة|ين)?\s*(?:عرض\s*(?:ال)?سعر|اقتباس)|(?:ابي|أبي|ابغى|أبغى|بدي|ودي)\s*(?:عرض\s*(?:ال)?سعر|اقتباس)|send(?:\s+me)?\s+(?:a\s+)?quote|prepare(?:\s+me)?\s+(?:a\s+)?quote|request(?:\s+a)?\s+quote/iu.test(
      text,
    )
  );
}

const DEMO_WANT =
  "عايز|عايزة|عايزه|عايزين|عاوز|عاوزة|عاوزه|محتاج|محتاجة|ابي|أبي|ابغى|أبغى|بدي|ودي|اريد|أريد|بغيت|want|need";

const DEMO_MARKER = "(?:عرض\\s*(?:تجريبي|توضيحي)|ديمو|\\bdemo\\b|demonstration)";
const DEMO_SCHEDULE =
  "احجز|أحجز|حجز|book|امتى|متى|وقت|ميعاد|الساعة|الساعه|بكره|بكرة|غدًا|غدا|النهاردة|اليوم|tomorrow|today|heute|morgen|\\d{1,2}(?::\\d{2})?";

/** Product-demo booking (sales), not clinic appointment booking. */
export function looksLikeDemoRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (
    looksLikeQuoteRequest(trimmed) &&
    !/\bdemo\b|عرض\s*تجريبي|ديمو|demo\s+buchen|eine\s+demo|demonstration/iu.test(trimmed)
  ) {
    return false;
  }
  return new RegExp(
    [
      `book(?:\\s+a)?\\s+(?:product\\s+)?(?:demo|demonstration)`,
      `(?:احجز|أحجز|هحجز).{0,24}${DEMO_MARKER}`,
      `(?:${DEMO_WANT}).{0,24}${DEMO_MARKER}`,
      // Slot / day follow-ups that still mention demo ("الديمو بكره الساعة 11").
      `${DEMO_MARKER}.{0,32}(?:${DEMO_SCHEDULE})`,
      `(?:${DEMO_SCHEDULE}).{0,24}${DEMO_MARKER}`,
      `(?:عامل(?:ين|ة)?|بتعمل(?:وا|و)?|فيكم|عندكم|فيه).{0,12}${DEMO_MARKER}`,
      `\\bdemo\\s+booking\\b|demo\\s+buchen|eine\\s+demo|demo-termin`,
      `^(?:ال)?(?:ديمو|demo|عرض\\s*تجريبي)$`,
    ].join("|"),
    "iu",
  ).test(trimmed);
}

/**
 * True when the latest user turn is only a day/time reply continuing a demo ask
 * (assistant already asked for demo slot or said demo booking is unavailable).
 */
export function looksLikeDemoSlotFollowUp(
  text: string,
  previousAssistantText: string | null | undefined,
): boolean {
  const trimmed = text.trim();
  const prior = String(previousAssistantText ?? "").trim();
  if (!trimmed || !prior) return false;
  if (looksLikeDemoRequest(trimmed)) return true;
  const priorIsDemo =
    /حجز العرض|demo booking|demo\b|عرض تجريبي|عشان أحجز العرض|To book the demo|Für die Demo|قولي الساعة|قولي اليوم|Which day should I book|Welche Demo|تحب أحجز أنهي عرض/iu.test(
      prior,
    );
  if (!priorIsDemo) return false;
  if (looksLikeQuoteRequest(trimmed)) return false;
  // Day/time-only replies after a demo prompt must stay on the demo route.
  return (
    /(?:بكره|بكرة|غدًا|غدا|النهاردة|اليوم|tomorrow|today|heute|morgen|الساعة|الساعه|\b\d{1,2}:\d{2}\b)/iu.test(
      trimmed,
    ) && !/(?:اشتري|شراء|اوردر|order|طلب شراء|quote|عرض سعر)/iu.test(trimmed)
  );
}

const QUOTE_FILLER =
  /عرض|السعر|سعر|اقتباس|quote|quotation|angebot|ابعت|ابعتي|ابعتوا|ابعتلي|بعت|لي|من|فضلك|لو|سمحت|عايز|عايزة|عايزين|ابي|أبي|ابغى|أبغى|بدي|ودي|please|send|me|a|the|for|product|منتج/giu;

/**
 * Product labels for quote turns: Title-Case Latin, SKUs, focus product, and
 * residual Arabic/Latin tokens after quote fillers are stripped.
 */
export function productLabels(
  text: string,
  focus?: SalesFocusProduct | null,
): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  const push = (raw: string | null | undefined) => {
    const label = String(raw ?? "").trim();
    if (!label || label.length < 2) return;
    const key = label.toLocaleLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    labels.push(label);
  };

  const titleCase = text.match(/\b[A-Z][\p{L}\p{N}]*(?:\s+[A-Z][\p{L}\p{N}]*)+/gu) ?? [];
  for (const match of titleCase) push(match);

  const skus = text.match(/\b[A-Z]{2,}[-_][A-Z0-9._-]{1,40}\b/g) ?? [];
  for (const match of skus) push(match);

  if (focus?.sku) push(focus.sku);
  if (focus?.name) push(focus.name);

  if (labels.length === 0) {
    const weakResidual =
      /^(?:formal|one|unit|units|please|the|a|an|for|me|my|this|that|some|any|new|old|item|items|product|products|منتج|منتجات|حاجة|حاجه)$/iu;
    const residual = text
      .replace(QUOTE_FILLER, " ")
      .replace(/[?؟!.,،…]+/gu, " ")
      .split(/\s+/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 2 && !/^\d+$/.test(part) && !weakResidual.test(part));
    for (const part of residual.slice(0, 3)) push(part);
  }

  return labels;
}

function quoteQuantity(text: string): number {
  const digit = text.match(/\b(\d{1,4})\b/);
  if (digit) {
    const value = Number(digit[1]);
    if (value >= 1 && value <= 999) return value;
  }
  return 1;
}

function demoDate(text: string, today: string): string | null {
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso?.[1]) return iso[1];
  if (/(?:\btomorrow\b|بكره|بكرة|غدًا|غدا|\bmorgen\b)/iu.test(text)) return salesCalendarYmd(1);
  if (/(?:\btoday\b|\bheute\b|النهاردة|اليوم)/iu.test(text)) return salesCalendarYmd(0);
  return null;
}

function demoSlot(text: string): string | null {
  const normalized = text
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)));
  const clock = normalized.match(/\b(\d{1,2}):(\d{2})\b/);
  if (clock?.[1] && clock[2]) {
    let hour = Number(clock[1]);
    const minute = Number(clock[2]);
    if (/مساء|مساءً|pm\b/iu.test(normalized) && hour > 0 && hour < 12) hour += 12;
    if (/(?:صباح|صبح|الصبح|am\b)/iu.test(normalized) && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${String(hour).padStart(2, "0")}:${clock[2]}`;
    }
  }
  // Colloquial "الساعة 11 الصبح" / "11 مساء".
  const colloquial =
    /(?:الساعة|الساعه)\s*(\d{1,2})\s*(?:و\s*)?(?:نص|نصف)?\s*(صباح|صباحا|صباحًا|صبح|الصبح|مساء|مساءً|ظهر|ظهرا|ظهرًا|am|pm)?|(\d{1,2})\s*(?:و\s*)?(?:نص|نصف)?\s*(صباح|صباحا|صباحًا|صبح|الصبح|مساء|مساءً|ظهر|ظهرا|ظهرًا|am|pm)\b/iu.exec(
      normalized,
    );
  if (colloquial) {
    let hour = Number(colloquial[1] ?? colloquial[3]);
    let minute = /نص|نصف/iu.test(normalized) ? 30 : 0;
    const period = colloquial[2] ?? colloquial[4] ?? "";
    if (/مساء|ظهر|pm/iu.test(period) && hour > 0 && hour < 12) hour += 12;
    if (/(?:صباح|صبح|am)/iu.test(period) && hour === 12) hour = 0;
    if (!period && /مساء|مساءً|pm\b/iu.test(normalized) && hour > 0 && hour < 12) hour += 12;
    if (hour >= 0 && hour <= 23) {
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }
  return null;
}

function rows(output: Record<string, unknown> | null, key: string): Array<Record<string, unknown>> {
  const value = output?.[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

function ask(
  language: SalesLanguage,
  key:
    | "demoWhen"
    | "demoTime"
    | "demoDay"
    | "demoPast"
    | "demoUnavailable"
    | "demoContact"
    | "quoteProduct"
    | "quoteMissing"
    | "quoteFailed"
    | "quoteToolsMissing"
    | "actionFailed",
): string {
  const copy: Record<typeof key, Record<SalesLanguage, string>> = {
    demoWhen: {
      ar: "عشان أحجز العرض، محتاج اليوم والساعة.",
      en: "To book the demo, I need the day and the start time.",
      de: "Für die Demo brauche ich den Tag und die Uhrzeit.",
    },
    demoTime: {
      ar: "قولي الساعة اللي تحب نبدأ بيها.",
      en: "What start time should I use?",
      de: "Welche Uhrzeit soll ich nehmen?",
    },
    demoDay: {
      ar: "قولي اليوم، من النهاردة أو بعده.",
      en: "Which day should I book? Today or a later day.",
      de: "Welchen Tag soll ich buchen? Heute oder später.",
    },
    demoPast: {
      ar: "التاريخ ده فات. قولي يوم من النهاردة أو بعده.",
      en: "That date has already passed. Tell me today or a later day.",
      de: "Dieses Datum liegt in der Vergangenheit. Nennen Sie heute oder einen späteren Tag.",
    },
    demoUnavailable: {
      ar: "حجز العرض مش متاح دلوقتي.",
      en: "Demo booking is not available right now.",
      de: "Die Demo-Buchung ist derzeit nicht verfügbar.",
    },
    demoContact: {
      ar: "محتاج بيانات التواصل معاك (الاسم ورقم الموبايل) قبل ما أحجز العرض.",
      en: "I need your contact details (name and phone) before I can book the demo.",
      de: "Ich brauche Ihre Kontaktdaten (Name und Telefonnummer), bevor ich die Demo buchen kann.",
    },
    quoteProduct: {
      ar: "عرض السعر لأي منتج؟ ابعت الاسم أو الرمز.",
      en: "Which product is the quote for? Send the name or SKU.",
      de: "Für welches Produkt ist das Angebot? Senden Sie den Namen oder die SKU.",
    },
    quoteMissing: {
      ar: "مش لاقي المنتج ده، فمسودة عرض السعر ما اتعملتش.",
      en: "I could not find that product, so the quote draft was not created.",
      de: "Dieses Produkt habe ich nicht gefunden, daher wurde kein Angebotsentwurf erstellt.",
    },
    quoteFailed: {
      ar: "مسودة عرض السعر ما اتعملتش، وما اتبعتش.",
      en: "The quote draft was not created, and it was not sent.",
      de: "Der Angebotsentwurf wurde nicht erstellt und nicht gesendet.",
    },
    quoteToolsMissing: {
      ar: "طلب عرض السعر مش متاح على المساعد دلوقتي. زميل من الفريق يقدر يجهّزه بعد المراجعة.",
      en: "Quote requests are not enabled on this assistant right now. A teammate can prepare one after review.",
      de: "Angebotsanfragen sind für diesen Assistenten derzeit nicht aktiv. Ein Kollege kann eines nach Prüfung vorbereiten.",
    },
    actionFailed: {
      ar: "المعلومات تعذّر تحميلها، فمش هأكد إن الإجراء حصل.",
      en: "I could not load that information, so I can't confirm the action happened.",
      de: "Die Informationen konnten nicht geladen werden, daher bestätige ich die Aktion nicht.",
    },
  };
  return copy[key][language];
}

function bookingReply(language: SalesLanguage, confirmation: string, handedOff: boolean): string {
  if (language === "en") {
    return handedOff
      ? `The demo is booked. Confirmation ${confirmation}. A teammate will continue with you.`
      : `The demo is booked. Confirmation ${confirmation}. I could not confirm that a teammate has the conversation yet.`;
  }
  if (language === "de") {
    return handedOff
      ? `Die Demo ist gebucht. Bestätigung ${confirmation}. Ein Kollege übernimmt das Gespräch.`
      : `Die Demo ist gebucht. Bestätigung ${confirmation}. Ich konnte nicht bestätigen, dass ein Kollege das Gespräch übernommen hat.`;
  }
  return handedOff
    ? `تم حجز العرض. رقم الحجز: ${confirmation}. زميل من الفريق هيكمل معاك.`
    : `تم حجز العرض. رقم الحجز: ${confirmation}. لسه مش متأكد إن زميل استلم المحادثة.`;
}

function draftFailureReply(
  language: SalesLanguage,
  draft: SalesToolRouteResult,
): string {
  const askCustomer =
    typeof draft.output?.askCustomer === "string" ? draft.output.askCustomer.trim() : "";
  if (askCustomer) return askCustomer;
  const missing = Array.isArray(draft.output?.missing)
    ? draft.output.missing.map((item) => String(item))
    : [];
  if (missing.includes("lead") || missing.includes("lead_qualified")) {
    if (language === "en") {
      return "I need an active qualified sales lead on this chat before I can prepare a quote draft for approval.";
    }
    if (language === "de") {
      return "Ich brauche einen aktiven qualifizierten Lead in diesem Chat, bevor ich einen Angebotsentwurf zur Freigabe vorbereiten kann.";
    }
    return "محتاج ليد مؤهل مربوط بالمحادثة قبل ما أجهّز مسودة عرض السعر للموافقة.";
  }
  if (missing.includes("productInterest") || missing.includes("productId_match")) {
    return ask(language, "quoteProduct");
  }
  if (missing.includes("opportunity") || missing.includes("opportunity_currency")) {
    if (language === "en") {
      return "There is no open sales opportunity ready for a quote yet. A teammate needs to open one, then I can queue the draft for approval.";
    }
    if (language === "de") {
      return "Es gibt noch keine offene Opportunity für ein Angebot. Ein Kollege muss eine öffnen, danach kann ich den Entwurf zur Freigabe einreihen.";
    }
    return "لسه مفيش فرصة مبيعات مفتوحة جاهزة لعرض السعر. زميل يفتحها وبعدين أقدر أحط المسودة في انتظار الموافقة.";
  }
  return ask(language, "quoteFailed");
}

async function runDemoTurn(input: {
  text: string;
  language: SalesLanguage;
  allowedToolKeys: readonly string[];
  route: SalesToolRoute;
}): Promise<string> {
  // Never fall through to catalog sticky when the customer asked for a demo.
  if (!input.allowedToolKeys.includes("create_demo_booking")) {
    return ask(input.language, "demoUnavailable");
  }
  const today = salesCalendarYmd(0);
  const date = demoDate(input.text, today);
  const slot = demoSlot(input.text);
  if (date && date < today) return ask(input.language, "demoPast");
  if (!date && !slot) return ask(input.language, "demoWhen");
  if (!date) return ask(input.language, "demoDay");
  if (!slot) return ask(input.language, "demoTime");

  let serviceId = "";
  if (input.allowedToolKeys.includes("list_demo_types")) {
    const listed = await input.route("list_demo_types", {});
    if (listed.status === "failed") return ask(input.language, "actionFailed");
    const demos = rows(listed.output, "demos");
    const choices = demos
      .map((demo) => ({
        serviceId: String(demo.serviceId ?? demo.id ?? "").trim(),
        name: String(demo.name ?? demo.title ?? "").trim(),
      }))
      .filter((demo) => demo.serviceId);
    if (choices.length === 1) {
      serviceId = choices[0]!.serviceId;
    } else if (choices.length > 1) {
      const labels = productLabels(input.text).map((label) => label.toLowerCase());
      const matched = choices.filter((demo) =>
        labels.some((label) => demo.name.toLowerCase().includes(label)),
      );
      if (matched.length === 1) serviceId = matched[0]!.serviceId;
      else {
        const names = choices.map((demo) => `- ${demo.name || demo.serviceId}`).join("\n");
        return input.language === "en"
          ? `Which demo should I book?\n${names}`
          : input.language === "de"
            ? `Welche Demo soll ich buchen?\n${names}`
            : `تحب أحجز أنهي عرض؟\n${names}`;
      }
    }
  }
  if (!serviceId) return ask(input.language, "demoUnavailable");

  const booked = await input.route("create_demo_booking", {
    serviceId,
    date,
    slotStart: slot,
  });
  const output = booked.output;
  const persisted = output?.success === true && output.bookingPersisted !== false && booked.status !== "failed";
  const confirmation = typeof output?.confirmationNumber === "string" ? output.confirmationNumber.trim() : "";
  if (!persisted || !confirmation) {
    // No trusted Customer and no conversation Lead: ask for contact details; never invent either.
    const errors = Array.isArray(output?.errors) ? output.errors.map((code) => String(code)) : [];
    if (errors.includes("customer_or_lead_required")) {
      return ask(input.language, "demoContact");
    }
    return input.language === "en"
      ? "The demo was not booked."
      : input.language === "de"
        ? "Die Demo wurde nicht gebucht."
        : "العرض ما اتحجزش.";
  }
  let handedOff = output?.handoffSucceeded === true;
  if (!handedOff && input.allowedToolKeys.includes("escalate_to_human")) {
    const handed = await input.route("escalate_to_human", {
      reason: "Product demo booked. A human representative continues the demo.",
    });
    handedOff = handed.status !== "failed" && handed.output?.success !== false;
  }
  return bookingReply(input.language, confirmation, handedOff);
}

function matchProducts(
  products: Array<Record<string, unknown>>,
  wanted: string,
): Array<Record<string, unknown>> {
  const needle = wanted.toLowerCase();
  return products.filter((product) => {
    const name = String(product.name ?? "").toLowerCase();
    const sku = String(product.sku ?? "").toLowerCase();
    const id = String(product.productId ?? "").toLowerCase();
    return (
      name.includes(needle) ||
      needle.includes(name) ||
      sku === needle ||
      sku.includes(needle) ||
      id === needle
    );
  });
}

async function runQuoteTurn(input: {
  text: string;
  language: SalesLanguage;
  allowedToolKeys: readonly string[];
  route: SalesToolRoute;
  focusProduct?: SalesFocusProduct | null;
}): Promise<string> {
  const canDraft = input.allowedToolKeys.includes("create_draft_quote");
  const canRequest = input.allowedToolKeys.includes("request_send_quote");
  if (!canDraft || !canRequest) return ask(input.language, "quoteToolsMissing");

  const focusId = String(input.focusProduct?.productId ?? "").trim();
  const labels = productLabels(input.text, input.focusProduct);
  if (labels.length === 0 && !focusId) return ask(input.language, "quoteProduct");
  if (!input.allowedToolKeys.includes("search_products") && !focusId) {
    return ask(input.language, "actionFailed");
  }

  let productId = focusId;
  let productName = String(input.focusProduct?.name ?? "").trim();

  if (!productId) {
    const query = labels[0]!;
    const search = await input.route("search_products", { query, limit: 5 });
    if (search.status === "failed") return ask(input.language, "actionFailed");
    const products = rows(search.output, "products");
    let matches = matchProducts(products, query);
    if (matches.length === 0 && labels.length > 1) {
      for (const label of labels.slice(1)) {
        const again = await input.route("search_products", { query: label, limit: 5 });
        if (again.status === "failed") continue;
        matches = matchProducts(rows(again.output, "products"), label);
        if (matches.length === 1) break;
      }
    }
    if (matches.length !== 1) return ask(input.language, "quoteMissing");
    productId = String(matches[0]?.productId ?? "").trim();
    productName = String(matches[0]?.name ?? "").trim();
    if (!productId) return ask(input.language, "quoteMissing");
  } else if (labels.length === 1 && input.allowedToolKeys.includes("search_products")) {
    // Prefer verifying the spoken label when focus exists but customer named something else.
    const search = await input.route("search_products", { query: labels[0], limit: 5 });
    if (search.status !== "failed") {
      const matches = matchProducts(rows(search.output, "products"), labels[0]!);
      if (matches.length === 1) {
        productId = String(matches[0]?.productId ?? productId).trim();
        productName = String(matches[0]?.name ?? productName).trim();
      }
    }
  }

  const draft = await input.route("create_draft_quote", {
    productId,
    quantity: quoteQuantity(input.text),
    ...(productName ? { title: `Quote — ${productName}` } : {}),
  });
  const quoteId = typeof draft.output?.quoteId === "string" ? draft.output.quoteId.trim() : "";
  const drafted = draft.status !== "failed" && draft.output?.success === true && quoteId.length > 0;
  if (!drafted) return draftFailureReply(input.language, draft);

  const approval = await input.route("request_send_quote", { quoteId });
  const sent = approval.output?.sent === true;
  if (approval.status === "failed" || approval.output?.success === false) {
    return input.language === "en"
      ? "The quote draft was prepared, but approval was not requested, and it was not sent."
      : input.language === "de"
        ? "Der Angebotsentwurf wurde vorbereitet, aber die Freigabe wurde nicht angefordert und nichts wurde gesendet."
        : "مسودة عرض السعر اتجهزت، لكن طلب الموافقة ما حصلش، وما اتبعتش.";
  }
  if (sent) {
    return input.language === "en"
      ? "The quote was sent."
      : input.language === "de"
        ? "Das Angebot wurde gesendet."
        : "عرض السعر اتبعت.";
  }
  const number = typeof draft.output?.quoteNumber === "string" ? draft.output.quoteNumber.trim() : "";
  const label = number ? ` ${number}` : "";
  if (input.language === "en") {
    return `I prepared quote draft${label}. A teammate still has to approve it. It has not been sent.`;
  }
  if (input.language === "de") {
    return `Ich habe den Angebotsentwurf${label} vorbereitet. Ein Kollege muss ihn noch freigeben. Er wurde nicht gesendet.`;
  }
  return `جهّزت مسودة عرض السعر${label}. لسه محتاجة موافقة زميل، ولسه ما اتبعتش.`;
}

/**
 * Returns customer text when this turn is a demo or quote action.
 * An empty string means the turn is not one of those actions.
 */
export async function trySalesConversationTurn(input: {
  text: string;
  allowedToolKeys: readonly string[];
  route: SalesToolRoute;
  focusProduct?: SalesFocusProduct | null;
  previousAssistantText?: string | null;
}): Promise<string | null> {
  const text = input.text.trim();
  if (!text) return null;
  const language = salesLanguage(text);
  if (looksLikeQuoteRequest(text)) {
    const reply = await runQuoteTurn({ ...input, text, language });
    return reply || null;
  }
  if (
    looksLikeDemoRequest(text) ||
    looksLikeDemoSlotFollowUp(text, input.previousAssistantText)
  ) {
    const reply = await runDemoTurn({ ...input, text, language });
    return reply || null;
  }
  return null;
}
