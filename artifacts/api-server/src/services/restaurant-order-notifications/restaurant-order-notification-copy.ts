export type RestaurantNotificationLanguage = "ar" | "en" | "de";

export function normalizeRestaurantNotificationLanguage(value: unknown): RestaurantNotificationLanguage {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw.startsWith("ar")) return "ar";
  if (raw.startsWith("de")) return "de";
  return "en";
}

export function restaurantOrderNotificationText(
  language: unknown,
  eventKey: string,
  orderNumber: string,
): string {
  const lang = normalizeRestaurantNotificationLanguage(language);
  const event = eventKey.split(":")[0] ?? eventKey;
  const copy = COPY[lang][event] ?? COPY[lang].order_confirmed;
  return copy.replaceAll("{{order}}", orderNumber);
}

const COPY: Record<RestaurantNotificationLanguage, Record<string, string>> = {
  en: {
    order_confirmed: "We received your restaurant order {{order}}.",
    payment_confirmed: "Payment received for order {{order}}.",
    payment_failed: "Payment for order {{order}} was not completed.",
    payment_partially_refunded: "A partial refund was recorded for order {{order}}.",
    payment_refunded: "A refund was recorded for order {{order}}.",
    kitchen_preparing: "The kitchen started preparing order {{order}}.",
    order_cancelled: "Order {{order}} was cancelled.",
    order_ready: "Order {{order}} is ready.",
    driver_assigned: "A driver was assigned to order {{order}}.",
    delivery_started: "Order {{order}} is out for delivery.",
    delivery_failed: "Delivery of order {{order}} was not completed.",
    delivery_returned: "Order {{order}} was returned.",
    delivery_delivered: "Order {{order}} was delivered.",
  },
  ar: {
    order_confirmed: "استلمنا طلبك رقم {{order}}.",
    payment_confirmed: "تم استلام الدفع للطلب {{order}}.",
    payment_failed: "لم يكتمل دفع الطلب {{order}}.",
    payment_partially_refunded: "تم تسجيل استرداد جزئي للطلب {{order}}.",
    payment_refunded: "تم تسجيل استرداد للطلب {{order}}.",
    kitchen_preparing: "بدأ المطبخ تجهيز الطلب {{order}}.",
    order_cancelled: "تم إلغاء الطلب {{order}}.",
    order_ready: "الطلب {{order}} جاهز.",
    driver_assigned: "تم تعيين مندوب للطلب {{order}}.",
    delivery_started: "الطلب {{order}} خرج للتوصيل.",
    delivery_failed: "لم يكتمل توصيل الطلب {{order}}.",
    delivery_returned: "تم إرجاع الطلب {{order}}.",
    delivery_delivered: "تم تسليم الطلب {{order}}.",
  },
  de: {
    order_confirmed: "Wir haben Ihre Restaurantbestellung {{order}} erhalten.",
    payment_confirmed: "Zahlung für Bestellung {{order}} eingegangen.",
    payment_failed: "Die Zahlung für Bestellung {{order}} wurde nicht abgeschlossen.",
    payment_partially_refunded: "Für Bestellung {{order}} wurde eine Teilerstattung erfasst.",
    payment_refunded: "Für Bestellung {{order}} wurde eine Erstattung erfasst.",
    kitchen_preparing: "Die Küche bereitet Bestellung {{order}} zu.",
    order_cancelled: "Bestellung {{order}} wurde storniert.",
    order_ready: "Bestellung {{order}} ist bereit.",
    driver_assigned: "Für Bestellung {{order}} wurde ein Fahrer zugewiesen.",
    delivery_started: "Bestellung {{order}} ist unterwegs.",
    delivery_failed: "Die Zustellung von Bestellung {{order}} wurde nicht abgeschlossen.",
    delivery_returned: "Bestellung {{order}} wurde zurückgebracht.",
    delivery_delivered: "Bestellung {{order}} wurde zugestellt.",
  },
};

export function isInsideCustomerCareWindow(lastInboundAt: unknown, nowMs = Date.now()): boolean {
  if (typeof lastInboundAt !== "string" || !lastInboundAt.trim()) return false;
  const at = Date.parse(lastInboundAt);
  if (!Number.isFinite(at)) return false;
  return nowMs - at <= 24 * 60 * 60 * 1000;
}
