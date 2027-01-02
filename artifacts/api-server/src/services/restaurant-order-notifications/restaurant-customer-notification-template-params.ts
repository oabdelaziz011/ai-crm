/**
 * Builds Meta/Evolution template parameters from the originating restaurant order.
 * Missing required values must block the send instead of substituting placeholders.
 */

export type RestaurantCustomerNotificationOrderFacts = {
  orderNumber: string;
  total: number | null;
  currency: string | null;
  branchName: string | null;
  customerName?: string | null;
  restaurantName?: string | null;
  branchAddress?: string | null;
  invoiceNumber?: string | null;
  orderedAt?: string | null;
  orderItems?: string | null;
  subtotal?: number | null;
  discount?: number | null;
  tax?: number | null;
  deliveryFee?: number | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  fulfillmentMethod?: string | null;
  driverName?: string | null;
  driverContact?: string | null;
  deliveryAddress?: string | null;
  eta?: string | null;
  collectedAmount?: number | null;
  cancelReason?: string | null;
  refundAmount?: number | null;
  refundStatus?: string | null;
};

const STATUS_COPY: Record<string, Record<string, string>> = {
  en: {
    payment_failed: "payment failed",
    kitchen_preparing: "being prepared",
    order_cancelled: "cancelled",
    order_ready: "ready for pickup",
    driver_assigned: "assigned to a driver",
    delivery_started: "out for delivery",
    delivery_delivered: "delivered",
    delivery_failed: "delivery failed",
    order_confirmed: "confirmed",
    payment_confirmed: "paid",
  },
  ar: {
    payment_failed: "فشل الدفع",
    kitchen_preparing: "قيد التجهيز",
    order_cancelled: "ملغى",
    order_ready: "جاهز للاستلام",
    driver_assigned: "تم تعيين مندوب",
    delivery_started: "خرج للتوصيل",
    delivery_delivered: "تم التسليم",
    delivery_failed: "فشل التوصيل",
    order_confirmed: "مؤكد",
    payment_confirmed: "مدفوع",
  },
  de: {
    payment_failed: "Zahlung fehlgeschlagen",
    kitchen_preparing: "in Zubereitung",
    order_cancelled: "storniert",
    order_ready: "abholbereit",
    driver_assigned: "einem Fahrer zugewiesen",
    delivery_started: "unterwegs",
    delivery_delivered: "zugestellt",
    delivery_failed: "Zustellung fehlgeschlagen",
    order_confirmed: "bestätigt",
    payment_confirmed: "bezahlt",
  },
};

const PAYMENT_METHOD: Record<string, Record<string, string>> = {
  en: { cash: "Cash", card: "Card", cod: "Cash on delivery", online: "Online", wallet: "Wallet" },
  ar: { cash: "نقداً", card: "بطاقة", cod: "الدفع عند الاستلام", online: "إلكتروني", wallet: "محفظة" },
  de: { cash: "Bar", card: "Karte", cod: "Nachnahme", online: "Online", wallet: "Wallet" },
};

const PAYMENT_STATUS: Record<string, Record<string, string>> = {
  en: {
    paid: "Paid",
    pending: "Pending",
    cod_pending: "Pending collection",
    unpaid: "Unpaid",
    failed: "Failed",
    refunded: "Refunded",
    partially_refunded: "Partially refunded",
  },
  ar: {
    paid: "مدفوع",
    pending: "قيد الانتظار",
    cod_pending: "بانتظار التحصيل",
    unpaid: "غير مدفوع",
    failed: "فشل الدفع",
    refunded: "مسترد",
    partially_refunded: "مسترد جزئياً",
  },
  de: {
    paid: "Bezahlt",
    pending: "Ausstehend",
    cod_pending: "Einzug ausstehend",
    unpaid: "Unbezahlt",
    failed: "Fehlgeschlagen",
    refunded: "Erstattet",
    partially_refunded: "Teilweise erstattet",
  },
};

const FULFILLMENT: Record<string, Record<string, string>> = {
  en: { pickup: "pickup", delivery: "delivery", dine_in: "dine in" },
  ar: { pickup: "استلام من الفرع", delivery: "توصيل", dine_in: "تناول في المطعم" },
  de: { pickup: "Abholung", delivery: "Lieferung", dine_in: "Verzehr vor Ort" },
};

function langOf(language: string): "ar" | "en" | "de" {
  return language === "ar" || language === "de" ? language : "en";
}

export function sanitizeWhatsAppTemplateParam(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
}

export function formatRestaurantMoney(amount: number, currency: string, language: string): string {
  const lang = langOf(language);
  const locale = lang === "ar" ? "ar-EG" : lang === "de" ? "de-DE" : "en-GB";
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    numberingSystem: "latn",
  }).format(amount);
  return `${formatted} ${currency}`;
}

function moneyOrNull(amount: number | null | undefined, currency: string, language: string): string | null {
  if (amount == null || !Number.isFinite(amount) || !currency) return null;
  return formatRestaurantMoney(amount, currency, language);
}

function labeled(map: Record<string, Record<string, string>>, language: string, raw: string | null | undefined, fallback: string): string {
  const key = String(raw ?? "").trim().toLowerCase();
  return map[langOf(language)][key] ?? (key ? sanitizeWhatsAppTemplateParam(key.replaceAll("_", " ")) : fallback);
}

export function restaurantCustomerNotificationEventKey(eventKey: string): string {
  return String(eventKey ?? "").split(":")[0] ?? "";
}

export function restaurantCustomerNotificationStatusLabel(eventKey: string, language: string): string {
  const event = restaurantCustomerNotificationEventKey(eventKey);
  const lang = langOf(language);
  return STATUS_COPY[lang][event] ?? STATUS_COPY.en[event] ?? "";
}

export function buildRestaurantCustomerNotificationTemplateParams(input: {
  purpose: string;
  eventKey: string;
  language: string;
  order: RestaurantCustomerNotificationOrderFacts;
}): Record<string, string> | null {
  const orderNumber = sanitizeWhatsAppTemplateParam(String(input.order.orderNumber ?? ""));
  if (!orderNumber) return null;
  const language = langOf(input.language);
  const currency = String(input.order.currency ?? "").trim();

  if (input.purpose === "restaurant_order_confirmation") {
    if (input.order.total == null || !Number.isFinite(input.order.total) || !currency) return null;
    return {
      orderNumber,
      totalAmount: `${input.order.total.toFixed(2)} ${currency}`,
    };
  }

  if (input.purpose === "restaurant_order_receipt") {
    const customerName = sanitizeWhatsAppTemplateParam(String(input.order.customerName ?? ""))
      || (language === "ar" ? "عميلنا" : language === "de" ? "Kunde" : "Customer");
    const restaurantName = sanitizeWhatsAppTemplateParam(String(input.order.restaurantName ?? ""));
    const branchName = sanitizeWhatsAppTemplateParam(String(input.order.branchName ?? ""));
    const invoiceNumber = sanitizeWhatsAppTemplateParam(String(input.order.invoiceNumber ?? ""))
      || (language === "ar" ? "قيد الإصدار" : language === "de" ? "wird ausgestellt" : "pending issue");
    const orderedAt = sanitizeWhatsAppTemplateParam(String(input.order.orderedAt ?? ""));
    const orderItems = sanitizeWhatsAppTemplateParam(String(input.order.orderItems ?? ""));
    const subtotal = moneyOrNull(input.order.subtotal, currency, language);
    const discount = moneyOrNull(input.order.discount ?? 0, currency, language);
    const tax = moneyOrNull(input.order.tax ?? 0, currency, language);
    const deliveryFee = moneyOrNull(input.order.deliveryFee ?? 0, currency, language);
    const total = moneyOrNull(input.order.total, currency, language);
    if (!restaurantName || !branchName || !orderedAt || !orderItems || !subtotal || !discount || !tax || !deliveryFee || !total) {
      return null;
    }
    return {
      customerName,
      restaurantName,
      branchName,
      orderNumber,
      invoiceNumber,
      orderedAt,
      orderItems,
      subtotal,
      discount,
      tax,
      deliveryFee,
      total,
      paymentMethod: labeled(PAYMENT_METHOD, language, input.order.paymentMethod, language === "ar" ? "غير محددة" : language === "de" ? "Nicht angegeben" : "Not specified"),
      paymentStatus: labeled(PAYMENT_STATUS, language, input.order.paymentStatus, language === "ar" ? "غير محددة" : language === "de" ? "Nicht angegeben" : "Not specified"),
      restaurantNameClose: restaurantName,
    };
  }

  if (input.purpose === "restaurant_order_preparing") {
    const restaurantName = sanitizeWhatsAppTemplateParam(String(input.order.restaurantName ?? ""));
    if (!restaurantName) return null;
    return { restaurantName, orderNumber };
  }

  if (input.purpose === "restaurant_order_ready") {
    const branchName = sanitizeWhatsAppTemplateParam(String(input.order.branchName ?? ""));
    const branchAddress = sanitizeWhatsAppTemplateParam(String(input.order.branchAddress ?? "")) || branchName;
    const fulfillment = labeled(FULFILLMENT, language, input.order.fulfillmentMethod, language === "ar" ? "استلام" : language === "de" ? "Abholung" : "pickup");
    if (!branchName || !branchAddress) return null;
    return { orderNumber, branchName, branchAddress, fulfillment };
  }

  if (input.purpose === "restaurant_order_driver_assigned") {
    const driverName = sanitizeWhatsAppTemplateParam(String(input.order.driverName ?? ""));
    if (!driverName) return null;
    const driverContact = sanitizeWhatsAppTemplateParam(String(input.order.driverContact ?? ""))
      || (language === "ar" ? "غير متاح" : language === "de" ? "Nicht verfügbar" : "Not available");
    return { orderNumber, driverName, driverContact };
  }

  if (input.purpose === "restaurant_order_out_for_delivery") {
    const driverName = sanitizeWhatsAppTemplateParam(String(input.order.driverName ?? ""));
    const deliveryAddress = sanitizeWhatsAppTemplateParam(String(input.order.deliveryAddress ?? ""));
    if (!driverName || !deliveryAddress) return null;
    const eta = sanitizeWhatsAppTemplateParam(String(input.order.eta ?? ""))
      || (language === "ar" ? "سيُحدَّث عند التوفر" : language === "de" ? "Wird aktualisiert, sobald verfügbar" : "Will be updated when available");
    return { orderNumber, driverName, deliveryAddress, eta };
  }

  if (input.purpose === "restaurant_order_delivered") {
    const restaurantName = sanitizeWhatsAppTemplateParam(String(input.order.restaurantName ?? ""));
    const invoiceNumber = sanitizeWhatsAppTemplateParam(String(input.order.invoiceNumber ?? ""))
      || (language === "ar" ? "قيد الإصدار" : language === "de" ? "wird ausgestellt" : "pending issue");
    const total = moneyOrNull(input.order.total, currency, language);
    const collected = moneyOrNull(input.order.collectedAmount ?? 0, currency, language);
    if (!restaurantName || !total || !collected) return null;
    return {
      orderNumber,
      invoiceNumber,
      total,
      collectedAmount: collected,
      paymentStatus: labeled(PAYMENT_STATUS, language, input.order.paymentStatus, language === "ar" ? "غير محددة" : language === "de" ? "Nicht angegeben" : "Not specified"),
      restaurantName,
    };
  }

  if (input.purpose === "restaurant_order_cancelled") {
    const cancelReason = sanitizeWhatsAppTemplateParam(String(input.order.cancelReason ?? ""))
      || (language === "ar" ? "لم يُذكر سبب" : language === "de" ? "Kein Grund angegeben" : "No reason recorded");
    const refundAmount = moneyOrNull(input.order.refundAmount ?? 0, currency || "EGP", language)
      ?? (language === "ar" ? "لا يوجد" : language === "de" ? "Keine" : "None");
    const refundStatus = sanitizeWhatsAppTemplateParam(String(input.order.refundStatus ?? ""))
      || (language === "ar" ? "لا يوجد استرداد مسجل" : language === "de" ? "Keine Erstattung erfasst" : "No refund recorded");
    return { orderNumber, cancelReason, refundAmount, refundStatus };
  }

  if (
    input.purpose === "restaurant_customer_payment_confirmed"
    || input.purpose === "restaurant_customer_payment_refunded"
    || input.purpose === "restaurant_customer_payment_partially_refunded"
    || input.purpose === "restaurant_customer_delivery_returned"
  ) {
    return { orderNumber };
  }

  if (input.purpose === "restaurant_customer_order_status") {
    const orderStatus = restaurantCustomerNotificationStatusLabel(input.eventKey, input.language);
    if (!orderStatus) return null;
    return { orderNumber, orderStatus };
  }

  if (input.purpose === "restaurant_customer_pickup_ready") {
    const branchName = String(input.order.branchName ?? "").trim();
    if (!branchName) return null;
    return { orderNumber, branchName };
  }

  if (input.purpose === "restaurant_customer_delivery_update") {
    const deliveryStatus = restaurantCustomerNotificationStatusLabel(input.eventKey, input.language);
    if (!deliveryStatus) return null;
    return { orderNumber, deliveryStatus };
  }

  return { orderNumber };
}

export function restaurantDriverNotificationTemplateParams(input: {
  purpose: string;
  language?: string;
  orderNumber: string;
  branchName: string;
  pickupAddress: string;
  deliveryAddress: string;
  customerContact: string;
  orderSummary: string;
  deliveryInstructions: string;
}): Record<string, string> | null {
  const none = input.language === "ar" ? "لا توجد" : input.language === "de" ? "Keine" : "None";
  const unavailable = input.language === "ar" ? "غير متاح" : input.language === "de" ? "Nicht verfügbar" : "Not available";
  const branchName = sanitizeWhatsAppTemplateParam(String(input.branchName ?? ""));
  const pickupAddress = sanitizeWhatsAppTemplateParam(String(input.pickupAddress ?? "")) || branchName;
  const values = {
    orderNumber: sanitizeWhatsAppTemplateParam(String(input.orderNumber ?? "")),
    branchName,
    pickupAddress,
    deliveryAddress: sanitizeWhatsAppTemplateParam(String(input.deliveryAddress ?? "")) || pickupAddress,
    customerContact: sanitizeWhatsAppTemplateParam(String(input.customerContact ?? "")) || unavailable,
    orderSummary: sanitizeWhatsAppTemplateParam(String(input.orderSummary ?? "")) || none,
    deliveryInstructions: sanitizeWhatsAppTemplateParam(String(input.deliveryInstructions ?? "")) || none,
  };
  if (input.purpose === "restaurant_driver_assignment_cancelled") {
    return values.orderNumber ? { orderNumber: values.orderNumber } : null;
  }
  const required =
    input.purpose === "restaurant_driver_ready_for_pickup"
      ? ["orderNumber", "branchName", "pickupAddress", "deliveryAddress", "customerContact", "orderSummary"]
      : input.purpose === "restaurant_driver_trip_started"
        ? ["orderNumber", "deliveryAddress", "customerContact"]
        : input.purpose === "restaurant_driver_delivery_completed"
          ? ["orderNumber"]
          : [
              "orderNumber",
              "branchName",
              "pickupAddress",
              "deliveryAddress",
              "customerContact",
              "orderSummary",
              "deliveryInstructions",
            ];
  if (required.some((key) => !values[key as keyof typeof values])) return null;
  return Object.fromEntries(required.map((key) => [key, values[key as keyof typeof values]]));
}
