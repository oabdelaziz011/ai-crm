import {
  WHATSAPP_PURPOSE_TEMPLATE_SPECS,
  purposeTemplateBody,
  type WhatsAppMessagePurpose,
} from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";

export function whatsappTemplateLibrarySampleValues(
  purpose: WhatsAppMessagePurpose,
): Record<string, string> {
  return { ...(WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose]?.examples ?? {}) };
}
import {
  NOTIFICATION_LANGUAGES,
  metaLanguageCodeForNotificationLanguage,
  type NotificationLanguage,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-notification-language";

export const WHATSAPP_TEMPLATE_LIBRARY_CATEGORIES = [
  "restaurant_customer",
  "restaurant_driver",
  "sales_journey",
  "payment",
  "general_system",
] as const;

export type WhatsAppTemplateLibraryCategory = (typeof WHATSAPP_TEMPLATE_LIBRARY_CATEGORIES)[number];

export type WhatsAppTemplateLibraryEntry = {
  internalName: string;
  displayName: string;
  category: WhatsAppTemplateLibraryCategory;
  purpose: WhatsAppMessagePurpose;
  language: NotificationLanguage;
  metaLanguageCode: string;
  metaTemplateName: string;
  body: string;
  variableKeys: readonly string[];
  ownership: "platform";
};

const PURPOSE_CATEGORY: Partial<Record<WhatsAppMessagePurpose, WhatsAppTemplateLibraryCategory>> = {
  restaurant_order_confirmation: "restaurant_customer",
  restaurant_customer_order_status: "restaurant_customer",
  restaurant_customer_pickup_ready: "restaurant_customer",
  restaurant_customer_delivery_update: "restaurant_customer",
  restaurant_customer_payment_confirmed: "payment",
  restaurant_customer_payment_link: "payment",
  restaurant_customer_payment_failed: "payment",
  restaurant_customer_payment_refunded: "payment",
  restaurant_customer_payment_partially_refunded: "payment",
  restaurant_customer_delivery_returned: "restaurant_customer",
  restaurant_driver_assigned: "restaurant_driver",
  restaurant_driver_ready_for_pickup: "restaurant_driver",
  restaurant_driver_trip_started: "restaurant_driver",
  restaurant_driver_delivery_completed: "restaurant_driver",
  restaurant_order_receipt: "restaurant_customer",
  restaurant_order_preparing: "restaurant_customer",
  restaurant_order_ready: "restaurant_customer",
  restaurant_order_driver_assigned: "restaurant_customer",
  restaurant_order_out_for_delivery: "restaurant_customer",
  restaurant_order_delivered: "restaurant_customer",
  restaurant_order_cancelled: "restaurant_customer",
  restaurant_driver_assignment_cancelled: "restaurant_driver",
  customer_order_status_pending_approval: "sales_journey",
  customer_order_status_confirmed: "sales_journey",
  customer_order_status_processing: "sales_journey",
  customer_order_status_out_for_delivery: "sales_journey",
  customer_order_status_delivered: "sales_journey",
  customer_order_status_cancelled: "sales_journey",
  delivery_worker_dispatch: "sales_journey",
  delivery_worker_cancellation: "sales_journey",
  connection_test: "general_system",
};

const PURPOSE_DISPLAY_NAME: Partial<Record<WhatsAppMessagePurpose, string>> = {
  restaurant_order_confirmation: "Restaurant order confirmation",
  restaurant_customer_payment_confirmed: "Restaurant payment confirmation",
  restaurant_customer_payment_link: "Restaurant payment link",
  restaurant_customer_payment_failed: "Restaurant payment failed",
  restaurant_customer_payment_refunded: "Restaurant payment refund",
  restaurant_customer_payment_partially_refunded: "Restaurant partial payment refund",
  restaurant_customer_delivery_returned: "Restaurant delivery returned",
  restaurant_customer_order_status: "Restaurant order status",
  restaurant_customer_pickup_ready: "Restaurant pickup ready",
  restaurant_customer_delivery_update: "Restaurant delivery update",
  restaurant_driver_assigned: "Driver assigned",
  restaurant_driver_ready_for_pickup: "Order ready for pickup",
  restaurant_driver_trip_started: "Delivery trip started",
  restaurant_driver_delivery_completed: "Delivery completed",
  restaurant_order_receipt: "Restaurant order receipt",
  restaurant_order_preparing: "Restaurant order preparing",
  restaurant_order_ready: "Restaurant order ready",
  restaurant_order_driver_assigned: "Restaurant driver assigned",
  restaurant_order_out_for_delivery: "Restaurant order out for delivery",
  restaurant_order_delivered: "Restaurant order delivered",
  restaurant_order_cancelled: "Restaurant order cancelled",
  restaurant_driver_assignment_cancelled: "Driver assignment cancelled",
  customer_order_status_pending_approval: "Sales order pending approval",
  customer_order_status_confirmed: "Sales order confirmed",
  customer_order_status_processing: "Sales order processing",
  customer_order_status_out_for_delivery: "Sales order out for delivery",
  customer_order_status_delivered: "Sales order delivered",
  customer_order_status_cancelled: "Sales order cancelled",
  delivery_worker_dispatch: "Sales delivery assignment",
  delivery_worker_cancellation: "Sales delivery cancellation",
  connection_test: "WhatsApp connection test",
};

export function whatsappTemplateLibraryInternalName(
  purpose: WhatsAppMessagePurpose,
  language: NotificationLanguage,
): string {
  return `${purpose}_${language}`;
}

export function listWhatsAppTemplateLibrary(
  purposes: readonly WhatsAppMessagePurpose[] = Object.keys(PURPOSE_CATEGORY) as WhatsAppMessagePurpose[],
): WhatsAppTemplateLibraryEntry[] {
  const entries: WhatsAppTemplateLibraryEntry[] = [];
  for (const purpose of purposes) {
    const category = PURPOSE_CATEGORY[purpose];
    const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
    if (!category || !spec) continue;
    for (const language of NOTIFICATION_LANGUAGES) {
      entries.push({
        internalName: whatsappTemplateLibraryInternalName(purpose, language),
        displayName: PURPOSE_DISPLAY_NAME[purpose] ?? purpose,
        category,
        purpose,
        language,
        metaLanguageCode: metaLanguageCodeForNotificationLanguage(language),
        metaTemplateName: spec.recommendedMetaName,
        body: purposeTemplateBody(purpose, language),
        variableKeys: spec.variableKeys,
        ownership: "platform",
      });
    }
  }
  return entries;
}

export function restaurantNotificationLibraryPurposes(): WhatsAppMessagePurpose[] {
  return (Object.keys(PURPOSE_CATEGORY) as WhatsAppMessagePurpose[]).filter((purpose) => {
    const category = PURPOSE_CATEGORY[purpose];
    return category === "restaurant_customer" || category === "restaurant_driver" || category === "payment";
  });
}

export function filterWhatsAppTemplateLibrary(
  entries: readonly WhatsAppTemplateLibraryEntry[],
  filters: {
    query?: string;
    category?: WhatsAppTemplateLibraryCategory | "all";
    language?: NotificationLanguage | "all";
    status?: string | "all";
    statusFor?: (entry: WhatsAppTemplateLibraryEntry) => string;
  },
): WhatsAppTemplateLibraryEntry[] {
  const query = String(filters.query ?? "").trim().toLowerCase();
  return entries.filter((entry) => {
    if (filters.category && filters.category !== "all" && entry.category !== filters.category) return false;
    if (filters.language && filters.language !== "all" && entry.language !== filters.language) return false;
    if (filters.status && filters.status !== "all") {
      const status = String(filters.statusFor?.(entry) ?? "NOT_CREATED").toUpperCase();
      if (status !== String(filters.status).toUpperCase()) return false;
    }
    if (!query) return true;
    return [
      entry.displayName,
      entry.internalName,
      entry.metaTemplateName,
      entry.purpose,
      entry.category,
      entry.language,
      entry.body,
    ].some((value) => value.toLowerCase().includes(query));
  });
}

export function previewWhatsAppTemplateLibraryEntry(
  entry: WhatsAppTemplateLibraryEntry,
  sampleValues: Record<string, string>,
): string {
  let body = entry.body;
  entry.variableKeys.forEach((key, index) => {
    body = body.replaceAll(`{{${index + 1}}}`, String(sampleValues[key] ?? `{{${index + 1}}}`));
  });
  return body;
}
