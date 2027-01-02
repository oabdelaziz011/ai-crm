/**
 * Builds Meta/Evolution template parameters from the originating restaurant order.
 * Missing required values must block the send instead of substituting placeholders.
 */

export type RestaurantCustomerNotificationOrderFacts = {
  orderNumber: string;
  total: number | null;
  currency: string | null;
  branchName: string | null;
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

export function restaurantCustomerNotificationEventKey(eventKey: string): string {
  return String(eventKey ?? "").split(":")[0] ?? "";
}

export function restaurantCustomerNotificationStatusLabel(eventKey: string, language: string): string {
  const event = restaurantCustomerNotificationEventKey(eventKey);
  const lang = language === "ar" || language === "de" ? language : "en";
  return STATUS_COPY[lang][event] ?? STATUS_COPY.en[event] ?? "";
}

export function buildRestaurantCustomerNotificationTemplateParams(input: {
  purpose: string;
  eventKey: string;
  language: string;
  order: RestaurantCustomerNotificationOrderFacts;
}): Record<string, string> | null {
  const orderNumber = String(input.order.orderNumber ?? "").trim();
  if (!orderNumber) return null;

  if (input.purpose === "restaurant_order_confirmation") {
    const currency = String(input.order.currency ?? "").trim();
    if (input.order.total == null || !Number.isFinite(input.order.total) || !currency) return null;
    return {
      orderNumber,
      totalAmount: `${input.order.total.toFixed(2)} ${currency}`,
    };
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
  const values = {
    orderNumber: String(input.orderNumber ?? "").trim(),
    branchName: String(input.branchName ?? "").trim(),
    pickupAddress: String(input.pickupAddress ?? "").trim(),
    deliveryAddress: String(input.deliveryAddress ?? "").trim(),
    customerContact: String(input.customerContact ?? "").trim(),
    orderSummary: String(input.orderSummary ?? "").trim(),
    deliveryInstructions: String(input.deliveryInstructions ?? "").trim() || none,
  };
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
