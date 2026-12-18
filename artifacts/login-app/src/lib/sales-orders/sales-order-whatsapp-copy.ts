/**
 * Localized, line-oriented WhatsApp copy for sales orders (customer + delivery).
 * One fact per line. Languages: ar | en | de.
 */

export type SalesOrderMessageLang = "ar" | "en" | "de";

export function normalizeSalesOrderMessageLang(
  raw: string | null | undefined,
): SalesOrderMessageLang {
  const v = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace("_", "-");
  if (v.startsWith("ar")) return "ar";
  if (v.startsWith("de")) return "de";
  if (v.startsWith("en")) return "en";
  return "en";
}

const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const GERMAN_WORDS =
  /\b(?:welche|welcher|welches|bitte|nicht|ich|für|fuer|und|der|die|das|hallo|danke|bestellung|lieferung)\b/iu;
const ENGLISH_WORDS =
  /\b(?:what|which|when|where|please|hello|hi|the|is|are|order|delivery|thanks|thank)\b/i;

/** Language the customer actually wrote. Null when the thread has no clear signal. */
export function detectCustomerSpokenLanguage(
  texts: readonly string[] | null | undefined,
): SalesOrderMessageLang | null {
  const list = Array.isArray(texts) ? texts : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const trimmed = String(list[index] ?? "").trim();
    if (trimmed.length < 2) continue;
    const arabic = (trimmed.match(new RegExp(ARABIC_SCRIPT.source, "g")) ?? []).length;
    const latin = (trimmed.match(/[A-Za-zÄÖÜäöüß]/g) ?? []).length;
    if (arabic >= 2 && arabic >= latin) return "ar";
    if (arabic >= 1 && latin === 0) return "ar";
    if (GERMAN_WORDS.test(trimmed)) return "de";
    if (ENGLISH_WORDS.test(trimmed)) return "en";
  }
  return null;
}

/** Customer conversation language wins, then stored order language, then company default. */
export function resolveSalesOrderMessageLang(input: {
  preferredLanguage?: string | null;
  companyDefaultLanguage?: string | null;
  conversationLanguage?: string | null;
}): SalesOrderMessageLang {
  const conv = String(input.conversationLanguage ?? "").trim();
  if (conv) return normalizeSalesOrderMessageLang(conv);
  const preferred = String(input.preferredLanguage ?? "").trim();
  if (preferred) return normalizeSalesOrderMessageLang(preferred);
  const company = String(input.companyDefaultLanguage ?? "").trim();
  if (company) return normalizeSalesOrderMessageLang(company);
  return "en";
}

const STATUS_LABEL: Record<
  SalesOrderMessageLang,
  Record<string, string>
> = {
  en: {
    pending_approval: "Pending approval",
    confirmed: "Confirmed",
    processing: "Received — preparing",
    out_for_delivery: "Handed to delivery",
    delivered: "Delivered",
    cancelled: "Cancelled",
    draft: "Draft",
  },
  ar: {
    pending_approval: "في انتظار الموافقة",
    confirmed: "تم التأكيد",
    processing: "تم الاستلام وجاري التجهيز",
    out_for_delivery: "خرج للتوصيل",
    delivered: "تم التسليم",
    cancelled: "ملغي",
    draft: "مسودة",
  },
  de: {
    pending_approval: "Wartet auf Freigabe",
    confirmed: "Bestätigt",
    processing: "Eingegangen — wird vorbereitet",
    out_for_delivery: "An Lieferung übergeben",
    delivered: "Zugestellt",
    cancelled: "Storniert",
    draft: "Entwurf",
  },
};

function dash(v: string | null | undefined): string {
  const t = String(v ?? "").trim();
  return t || "—";
}

function joinLines(lines: Array<string | null | undefined | false>): string {
  return lines.filter((l): l is string => typeof l === "string" && l.length > 0).join("\n");
}

function statusLabel(lang: SalesOrderMessageLang, status: string): string {
  return STATUS_LABEL[lang][status] ?? status;
}

export function buildCustomerOrderStatusMessageLocalized(input: {
  orderNumber: string;
  status: string;
  customerName?: string | null;
  language?: string | null;
  etaText?: string | null;
}): string {
  const lang = normalizeSalesOrderMessageLang(input.language);
  const name = dash(input.customerName);
  const order = input.orderNumber.trim();
  const status = statusLabel(lang, input.status);
  const eta = input.etaText?.trim();

  if (lang === "ar") {
    return joinLines([
      `تحديث حالة الطلب`,
      `مرحباً ${name}`,
      `رقم الطلب: ${order}`,
      `الحالة الحالية: ${status}`,
      eta ? `موعد الوصول المتوقع: ${eta}` : null,
      input.status === "delivered"
        ? `تم التسليم. شكراً لتعاملك معنا.`
        : `سنرسل لك تحديثاً عند كل تغيير حتى يتم التسليم.`,
      input.status === "cancelled"
        ? `إذا كان لديك سؤال، يمكنك الرد على هذه الرسالة.`
        : null,
    ]);
  }
  if (lang === "de") {
    return joinLines([
      `Bestellstatus`,
      `Hallo ${name}`,
      `Bestellung: ${order}`,
      `Aktueller Status: ${status}`,
      eta ? `Voraussichtliche Ankunft: ${eta}` : null,
      input.status === "delivered"
        ? `Die Bestellung wurde zugestellt. Vielen Dank.`
        : `Wir senden Ihnen bei jeder Änderung ein Update bis zur Zustellung.`,
      input.status === "cancelled"
        ? `Bei Fragen antworten Sie einfach hier.`
        : null,
    ]);
  }
  return joinLines([
    `Order status update`,
    `Hello ${name}`,
    `Order: ${order}`,
    `Current status: ${status}`,
    eta ? `Estimated arrival: ${eta}` : null,
    input.status === "delivered"
      ? `Your order has been delivered. Thank you.`
      : `We will message you at each update until delivery.`,
    input.status === "cancelled"
      ? `If you have questions, reply to this message.`
      : null,
  ]);
}

export function buildDeliveryWorkerDispatchMessageLocalized(input: {
  orderNumber: string;
  workerName: string;
  customerName?: string | null;
  customerPhone?: string | null;
  customerSecondaryPhone?: string | null;
  addressLines?: string[];
  locationUrl?: string | null;
  coordinates?: string | null;
  itemsSummary?: string | null;
  totalAmount?: string | number | null;
  currency?: string | null;
  etaText?: string | null;
  deliveryNotes?: string | null;
  language?: string | null;
}): string {
  const lang = normalizeSalesOrderMessageLang(input.language);
  const total =
    input.totalAmount != null && String(input.totalAmount).trim()
      ? `${input.totalAmount} ${dash(input.currency)}`.trim()
      : "—";
  const address =
    (input.addressLines ?? []).map((l) => l.trim()).filter(Boolean).join("\n") || "—";

  if (lang === "ar") {
    return joinLines([
      `مهمة توصيل جديدة`,
      `مرحباً ${dash(input.workerName)}`,
      `تم إسناد طلب توصيل إليك.`,
      `رقم الطلب: ${input.orderNumber}`,
      `العميل: ${dash(input.customerName)}`,
      `هاتف العميل: ${dash(input.customerPhone)}`,
      input.customerSecondaryPhone?.trim()
        ? `رقم بديل: ${input.customerSecondaryPhone.trim()}`
        : null,
      `العنوان:`,
      address,
      input.locationUrl?.trim() ? `الموقع: ${input.locationUrl.trim()}` : null,
      input.coordinates?.trim() ? `إحداثيات: ${input.coordinates.trim()}` : null,
      input.itemsSummary?.trim() ? `المنتجات: ${input.itemsSummary.trim()}` : null,
      `الإجمالي COD: ${total}`,
      input.etaText?.trim() ? `ETA: ${input.etaText.trim()}` : null,
      input.deliveryNotes?.trim() ? `ملاحظات: ${input.deliveryNotes.trim()}` : null,
    ]);
  }
  if (lang === "de") {
    return joinLines([
      `Neue Lieferzuweisung`,
      `Hallo ${dash(input.workerName)}`,
      `Ihnen wurde eine Lieferung zugewiesen.`,
      `Bestellung: ${input.orderNumber}`,
      `Kunde: ${dash(input.customerName)}`,
      `Telefon: ${dash(input.customerPhone)}`,
      input.customerSecondaryPhone?.trim()
        ? `Zweittelefon: ${input.customerSecondaryPhone.trim()}`
        : null,
      `Adresse:`,
      address,
      input.locationUrl?.trim() ? `Standort: ${input.locationUrl.trim()}` : null,
      input.coordinates?.trim() ? `Koordinaten: ${input.coordinates.trim()}` : null,
      input.itemsSummary?.trim() ? `Artikel: ${input.itemsSummary.trim()}` : null,
      `COD-Gesamt: ${total}`,
      input.etaText?.trim() ? `ETA: ${input.etaText.trim()}` : null,
      input.deliveryNotes?.trim() ? `Notizen: ${input.deliveryNotes.trim()}` : null,
    ]);
  }
  return joinLines([
    `New delivery assignment`,
    `Hello ${dash(input.workerName)}`,
    `A delivery has been assigned to you.`,
    `Order: ${input.orderNumber}`,
    `Customer: ${dash(input.customerName)}`,
    `Phone: ${dash(input.customerPhone)}`,
    input.customerSecondaryPhone?.trim()
      ? `Alt phone: ${input.customerSecondaryPhone.trim()}`
      : null,
    `Address:`,
    address,
    input.locationUrl?.trim() ? `Location: ${input.locationUrl.trim()}` : null,
    input.coordinates?.trim() ? `Coordinates: ${input.coordinates.trim()}` : null,
    input.itemsSummary?.trim() ? `Items: ${input.itemsSummary.trim()}` : null,
    `COD total: ${total}`,
    input.etaText?.trim() ? `ETA: ${input.etaText.trim()}` : null,
    input.deliveryNotes?.trim() ? `Notes: ${input.deliveryNotes.trim()}` : null,
  ]);
}

export function buildCancellationWorkerMessageLocalized(input: {
  orderNumber: string;
  customerName?: string | null;
  cancellationReason?: string | null;
  language?: string | null;
}): string {
  const lang = normalizeSalesOrderMessageLang(input.language);
  if (lang === "ar") {
    return joinLines([
      `إشعار إلغاء طلب`,
      `رقم الطلب: ${input.orderNumber}`,
      `العميل: ${dash(input.customerName)}`,
      `الطلب اتلغى — متكملش التجهيز أو التوصيل.`,
      input.cancellationReason?.trim()
        ? `السبب: ${input.cancellationReason.trim()}`
        : null,
    ]);
  }
  if (lang === "de") {
    return joinLines([
      `Stornierungshinweis`,
      `Bestellung: ${input.orderNumber}`,
      `Kunde: ${dash(input.customerName)}`,
      `Diese Bestellung wurde storniert — bitte nicht vorbereiten oder liefern.`,
      input.cancellationReason?.trim()
        ? `Grund: ${input.cancellationReason.trim()}`
        : null,
    ]);
  }
  return joinLines([
    `Order cancellation notice`,
    `Order: ${input.orderNumber}`,
    `Customer: ${dash(input.customerName)}`,
    `This order was cancelled — do not prepare or deliver.`,
    input.cancellationReason?.trim()
      ? `Reason: ${input.cancellationReason.trim()}`
      : null,
  ]);
}

export function buildBookingCompleteCustomerMessageLocalized(input: {
  orderNumber: string;
  customerName?: string | null;
  itemsSummary?: string | null;
  totalAmount?: string | number | null;
  currency?: string | null;
  address?: string | null;
  etaText?: string | null;
  paymentMethod?: string | null;
  language?: string | null;
}): string {
  const lang = normalizeSalesOrderMessageLang(input.language);
  const total =
    input.totalAmount != null && String(input.totalAmount).trim()
      ? `${input.totalAmount} ${dash(input.currency)}`.trim()
      : "—";

  if (lang === "ar") {
    return joinLines([
      `تأكيد الحجز / الطلب`,
      `مرحباً ${dash(input.customerName)}`,
      `رقم الطلب: ${input.orderNumber}`,
      input.itemsSummary?.trim() ? `المنتجات: ${input.itemsSummary.trim()}` : null,
      `الإجمالي: ${total}`,
      input.paymentMethod?.trim() ? `طريقة الدفع: ${input.paymentMethod.trim()}` : null,
      input.address?.trim() ? `عنوان التوصيل: ${input.address.trim()}` : null,
      input.etaText?.trim()
        ? `هيوصل خلال: ${input.etaText.trim()} (من غير الإجازات الرسمية)`
        : null,
      `هنبعتلك تحديث مع كل تغيير في حالة الطلب.`,
    ]);
  }
  if (lang === "de") {
    return joinLines([
      `Bestellbestätigung`,
      `Hallo ${dash(input.customerName)}`,
      `Bestellung: ${input.orderNumber}`,
      input.itemsSummary?.trim() ? `Artikel: ${input.itemsSummary.trim()}` : null,
      `Gesamt: ${total}`,
      input.paymentMethod?.trim() ? `Zahlung: ${input.paymentMethod.trim()}` : null,
      input.address?.trim() ? `Lieferadresse: ${input.address.trim()}` : null,
      input.etaText?.trim()
        ? `Voraussichtliche Lieferung: ${input.etaText.trim()} (ohne gesetzliche Feiertage)`
        : null,
      `Wir senden bei jedem Statuswechsel eine Nachricht.`,
    ]);
  }
  return joinLines([
    `Order confirmation`,
    `Hi ${dash(input.customerName)}`,
    `Order: ${input.orderNumber}`,
    input.itemsSummary?.trim() ? `Items: ${input.itemsSummary.trim()}` : null,
    `Total: ${total}`,
    input.paymentMethod?.trim() ? `Payment: ${input.paymentMethod.trim()}` : null,
    input.address?.trim() ? `Delivery address: ${input.address.trim()}` : null,
    input.etaText?.trim()
      ? `Estimated delivery: ${input.etaText.trim()} (excluding official holidays)`
      : null,
    `We will message you with each status update.`,
  ]);
}

export function buildPartialCancelCustomerMessageLocalized(input: {
  orderNumber: string;
  customerName?: string | null;
  removedItemsSummary: string;
  newTotalAmount?: string | number | null;
  currency?: string | null;
  language?: string | null;
  fullyCancelled?: boolean;
}): string {
  const lang = normalizeSalesOrderMessageLang(input.language);
  const total =
    input.newTotalAmount != null && String(input.newTotalAmount).trim()
      ? `${input.newTotalAmount} ${dash(input.currency)}`.trim()
      : "—";

  if (lang === "ar") {
    if (input.fullyCancelled) {
      return joinLines([
        `تحديث الإلغاء`,
        `مرحباً ${dash(input.customerName)}`,
        `رقم الطلب: ${input.orderNumber}`,
        `اتلغى الطلب بالكامل بعد إلغاء كل المنتجات.`,
        `المنتجات الملغاة: ${input.removedItemsSummary}`,
      ]);
    }
    return joinLines([
      `تحديث الإلغاء الجزئي`,
      `مرحباً ${dash(input.customerName)}`,
      `رقم الطلب: ${input.orderNumber}`,
      `اتلغى / اتعدل: ${input.removedItemsSummary}`,
      `الإجمالي الجديد: ${total}`,
    ]);
  }
  if (lang === "de") {
    if (input.fullyCancelled) {
      return joinLines([
        `Stornierungsupdate`,
        `Hallo ${dash(input.customerName)}`,
        `Bestellung: ${input.orderNumber}`,
        `Die Bestellung wurde vollständig storniert.`,
        `Stornierte Artikel: ${input.removedItemsSummary}`,
      ]);
    }
    return joinLines([
      `Teilweise Stornierung`,
      `Hallo ${dash(input.customerName)}`,
      `Bestellung: ${input.orderNumber}`,
      `Geändert/entfernt: ${input.removedItemsSummary}`,
      `Neuer Gesamtbetrag: ${total}`,
    ]);
  }
  if (input.fullyCancelled) {
    return joinLines([
      `Cancellation update`,
      `Hi ${dash(input.customerName)}`,
      `Order: ${input.orderNumber}`,
      `The order was fully cancelled after all items were removed.`,
      `Cancelled items: ${input.removedItemsSummary}`,
    ]);
  }
  return joinLines([
    `Partial cancellation update`,
    `Hi ${dash(input.customerName)}`,
    `Order: ${input.orderNumber}`,
    `Removed/updated: ${input.removedItemsSummary}`,
    `New total: ${total}`,
  ]);
}

export function formatEtaRangeLocalized(input: {
  etaMin: number;
  etaMax: number;
  etaUnit: "hours" | "days";
  language?: string | null;
  /** Optional calendar window after holiday skip, e.g. "2026-12-05 – 2026-12-07" */
  calendarHint?: string | null;
}): string {
  const lang = normalizeSalesOrderMessageLang(input.language);
  const same = input.etaMin === input.etaMax;
  let range: string;
  if (lang === "ar") {
    const unit = input.etaUnit === "hours" ? "ساعة" : "يوم عمل";
    range = same
      ? `${input.etaMin} ${unit}`
      : `${input.etaMin}–${input.etaMax} ${unit}`;
  } else if (lang === "de") {
    const unit = input.etaUnit === "hours" ? "Stunde(n)" : "Werktag(e)";
    range = same
      ? `${input.etaMin} ${unit}`
      : `${input.etaMin}–${input.etaMax} ${unit}`;
  } else {
    const unit = input.etaUnit === "hours" ? "hour(s)" : "business day(s)";
    range = same
      ? `${input.etaMin} ${unit}`
      : `${input.etaMin}–${input.etaMax} ${unit}`;
  }
  if (input.calendarHint?.trim()) {
    return `${range} (${input.calendarHint.trim()})`;
  }
  return range;
}
