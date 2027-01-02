import {
  buildRestaurantCustomerNotificationTemplateParams,
  type RestaurantCustomerNotificationOrderFacts,
} from "./restaurant-customer-notification-template-params.js";
import { RESTAURANT_CUSTOMER_EVENT_PURPOSES } from "../restaurant-notifications/restaurant-notification-template-plan.js";
import { renderPurposeTemplateText } from "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";

export type RestaurantNotificationLanguage = "ar" | "en" | "de";

export function normalizeRestaurantNotificationLanguage(value: unknown): RestaurantNotificationLanguage {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw.startsWith("ar")) return "ar";
  if (raw.startsWith("de")) return "de";
  return "en";
}

const PROFESSIONAL_PURPOSES = new Set([
  "restaurant_order_receipt",
  "restaurant_order_preparing",
  "restaurant_order_ready",
  "restaurant_order_driver_assigned",
  "restaurant_order_out_for_delivery",
  "restaurant_order_delivered",
  "restaurant_order_cancelled",
]);

export function restaurantOrderNotificationText(
  language: unknown,
  eventKey: string,
  orderNumber: string,
  facts?: RestaurantCustomerNotificationOrderFacts,
): string {
  const lang = normalizeRestaurantNotificationLanguage(language);
  const event = eventKey.split(":")[0] ?? eventKey;
  const purpose = RESTAURANT_CUSTOMER_EVENT_PURPOSES[event];
  if (facts && purpose && PROFESSIONAL_PURPOSES.has(purpose)) {
    const params = buildRestaurantCustomerNotificationTemplateParams({
      purpose,
      eventKey,
      language: lang,
      order: { ...facts, orderNumber: facts.orderNumber || orderNumber },
    });
    if (params) {
      const rendered = renderPurposeTemplateText(purpose as never, lang, params);
      if (lang === "ar" && event === "order_confirmed") return `${rendered} ❤️`;
      return rendered;
    }
  }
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

export function restaurantNotificationEventIsStale(input: {
  eventKey: string;
  orderStatus?: string | null;
  kitchenStatus?: string | null;
  deliveryStatus?: string | null;
}): boolean {
  const event = input.eventKey.split(":")[0] ?? input.eventKey;
  const status = String(input.orderStatus ?? "").toLowerCase();
  const kitchen = String(input.kitchenStatus ?? "").toLowerCase();
  const delivery = String(input.deliveryStatus ?? "").toLowerCase();
  if (status === "cancelled" && event !== "order_cancelled") return true;
  if (event === "order_confirmed") return false;
  if (event === "kitchen_preparing") {
    return ["ready", "completed", "served"].includes(kitchen) || ["delivered", "completed"].includes(status) || delivery === "delivered";
  }
  if (event === "order_ready") return delivery === "out_for_delivery" || delivery === "delivered" || status === "delivered";
  if (event === "driver_assigned") return delivery === "out_for_delivery" || delivery === "delivered";
  if (event === "delivery_started") return delivery === "delivered" || status === "delivered";
  return false;
}
