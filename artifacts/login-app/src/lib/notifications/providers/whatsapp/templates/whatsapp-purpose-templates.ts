/**
 * Sales / ops WhatsApp message purposes and the Meta templates they require.
 * Approval is never assumed — company bindings must mark status "approved"
 * after Meta verifies the template on the WABA.
 */

export const WHATSAPP_MESSAGE_PURPOSES = [
  "connection_test",
  "delivery_worker_dispatch",
  "delivery_worker_cancellation",
  "customer_order_status_pending_approval",
  "customer_order_status_confirmed",
  "customer_order_status_processing",
  "customer_order_status_out_for_delivery",
  "customer_order_status_delivered",
  "customer_order_status_cancelled",
  "restaurant_order_confirmation",
] as const;

export type WhatsAppMessagePurpose = (typeof WHATSAPP_MESSAGE_PURPOSES)[number];

/** Module-specific purposes. Companies without the module are still ready without them. */
export const WHATSAPP_MODULE_OPTIONAL_PURPOSES: readonly WhatsAppMessagePurpose[] = [
  "restaurant_order_confirmation",
];

export type WhatsAppTemplateApprovalStatus = "pending" | "approved" | "rejected";

export type CompanyWhatsAppTemplateBinding = {
  /** Exact Meta template name on the WABA. */
  metaName: string;
  /** Meta language code, e.g. en_US or ar. */
  language: string;
  /**
   * Only "approved" may be sent. Set after Meta shows APPROVED —
   * never claim approved from code defaults alone.
   */
  approvalStatus: WhatsAppTemplateApprovalStatus;
};

export type CompanyWhatsAppTemplateBindings = Partial<
  Record<WhatsAppMessagePurpose, CompanyWhatsAppTemplateBinding>
>;

export type WhatsAppPurposeTemplateSpec = {
  purpose: WhatsAppMessagePurpose;
  /** Recommended Meta template name to create in Business Manager. */
  recommendedMetaName: string;
  language: string;
  category: "UTILITY" | "MARKETING";
  header: string | null;
  body: string;
  variableKeys: string[];
  examples: Record<string, string>;
  recipient: "customer" | "worker";
  /** hello_world is allowed only for connection_test. */
  allowsHelloWorld: boolean;
  description: string;
};

/** Exact templates needed for the sales-order WhatsApp journey. */
export const WHATSAPP_PURPOSE_TEMPLATE_SPECS: Record<
  WhatsAppMessagePurpose,
  WhatsAppPurposeTemplateSpec
> = {
  connection_test: {
    purpose: "connection_test",
    recommendedMetaName: "hello_world",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hello World",
    variableKeys: [],
    examples: {},
    recipient: "customer",
    allowsHelloWorld: true,
    description: "Meta connection / sandbox test only. Never use for transactional sales messages.",
  },
  delivery_worker_dispatch: {
    purpose: "delivery_worker_dispatch",
    recommendedMetaName: "valueor_delivery_worker_dispatch",
    language: "en_US",
    category: "UTILITY",
    header: null,
    // Meta rejects bodies that end with a variable (even with trailing punctuation only).
    // Keep five positional vars; end with fixed instructional text like other approved templates.
    body: "New delivery assignment for order {{1}}. Customer {{2}}. Address {{3}}. Phone {{4}}. Total {{5}}. Please proceed with this delivery.",
    variableKeys: ["orderNumber", "customerName", "deliveryAddress", "customerPhone", "totalAmount"],
    examples: {
      orderNumber: "SO-20261128-001",
      customerName: "Omar",
      deliveryAddress: "Nasr City, Cairo",
      // Fictional E.164 sample only — never a real customer/employee number.
      customerPhone: "+201001234567",
      totalAmount: "125 EGP",
    },
    recipient: "worker",
    allowsHelloWorld: false,
    description: "Worker notification when an order is assigned for delivery (outside customer session).",
  },
  delivery_worker_cancellation: {
    purpose: "delivery_worker_cancellation",
    recommendedMetaName: "valueor_delivery_worker_cancellation",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Delivery cancelled for order {{1}}. Customer {{2}}. Do not deliver.",
    variableKeys: ["orderNumber", "customerName"],
    examples: {
      orderNumber: "SO-20261128-001",
      customerName: "Omar",
    },
    recipient: "worker",
    allowsHelloWorld: false,
    description: "Worker notification when an assigned order is cancelled.",
  },
  customer_order_status_pending_approval: {
    purpose: "customer_order_status_pending_approval",
    recommendedMetaName: "valueor_order_pending_approval",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hi {{1}}, we received order {{2}}. It is pending team approval. We will update you once it is confirmed.",
    variableKeys: ["customerName", "orderNumber"],
    examples: { customerName: "Omar", orderNumber: "SO-20261128-001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when order enters pending_approval (required outside 24h window).",
  },
  customer_order_status_confirmed: {
    purpose: "customer_order_status_confirmed",
    recommendedMetaName: "valueor_order_confirmed",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hi {{1}}, order {{2}} is confirmed. We are preparing it for delivery.",
    variableKeys: ["customerName", "orderNumber"],
    examples: { customerName: "Omar", orderNumber: "SO-20261128-001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when order is confirmed (outside 24h window).",
  },
  customer_order_status_processing: {
    purpose: "customer_order_status_processing",
    recommendedMetaName: "valueor_order_processing",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hi {{1}}, order {{2}} is now being processed.",
    variableKeys: ["customerName", "orderNumber"],
    examples: { customerName: "Omar", orderNumber: "SO-20261128-001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when order moves to processing (outside 24h window).",
  },
  customer_order_status_out_for_delivery: {
    purpose: "customer_order_status_out_for_delivery",
    recommendedMetaName: "valueor_order_out_for_delivery",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hi {{1}}, order {{2}} is out for delivery.",
    variableKeys: ["customerName", "orderNumber"],
    examples: { customerName: "Omar", orderNumber: "SO-20261128-001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when order is out for delivery (outside 24h window).",
  },
  customer_order_status_delivered: {
    purpose: "customer_order_status_delivered",
    recommendedMetaName: "valueor_order_delivered",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hi {{1}}, order {{2}} has been marked delivered. Thank you.",
    variableKeys: ["customerName", "orderNumber"],
    examples: { customerName: "Omar", orderNumber: "SO-20261128-001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when order is delivered (outside 24h window).",
  },
  customer_order_status_cancelled: {
    purpose: "customer_order_status_cancelled",
    recommendedMetaName: "valueor_order_cancelled",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hi {{1}}, order {{2}} has been cancelled. If you have questions, reply here.",
    variableKeys: ["customerName", "orderNumber"],
    examples: { customerName: "Omar", orderNumber: "SO-20261128-001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when order is cancelled (outside 24h window).",
  },
  restaurant_order_confirmation: {
    purpose: "restaurant_order_confirmation",
    recommendedMetaName: "valueor_restaurant_order_confirmation",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "We received your restaurant order {{1}}. Total {{2}}. Thank you for ordering with us.",
    variableKeys: ["orderNumber", "totalAmount"],
    examples: { orderNumber: "R-20261128-1A2B3C4D", totalAmount: "125.00 EGP" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Confirmation after a customer places a restaurant order in a WhatsApp conversation.",
  },
};

const LOCALIZED_PURPOSE_BODIES: Record<string, Partial<Record<"ar" | "de", string>>> = {
  delivery_worker_dispatch: {
    ar: "مهمة توصيل جديدة للطلب {{1}}. العميل {{2}}. العنوان {{3}}. هاتف العميل {{4}}. الإجمالي {{5}}. يرجى التواصل مع العميل قبل الوصول والتسليم.",
    de: "Neuer Lieferauftrag {{1}}. Kunde {{2}}. Adresse {{3}}. Telefon {{4}}. Gesamt {{5}}. Bitte den Kunden vor der Ankunft kontaktieren.",
  },
  delivery_worker_cancellation: {
    ar: "تم إلغاء توصيل الطلب {{1}}. العميل {{2}}. لا تقم بالتوصيل.",
    de: "Lieferung für Bestellung {{1}} storniert. Kunde {{2}}. Bitte nicht zustellen.",
  },
  customer_order_status_pending_approval: {
    ar: "مرحباً {{1}}، استلمنا طلبك رقم {{2}}. الطلب بانتظار الموافقة، وسنبلغك فور تأكيده.",
    de: "Hallo {{1}}, wir haben Bestellung {{2}} erhalten. Sie wartet auf Freigabe. Wir informieren Sie nach der Bestätigung.",
  },
  customer_order_status_confirmed: {
    ar: "مرحباً {{1}}، تم تأكيد طلبك رقم {{2}}. بدأنا تجهيزه للتوصيل وسنرسل لك التحديثات التالية.",
    de: "Hallo {{1}}, Bestellung {{2}} ist bestätigt. Wir bereiten die Lieferung vor und senden weitere Updates.",
  },
  customer_order_status_processing: {
    ar: "مرحباً {{1}}، طلبك رقم {{2}} تم استلامه وجاري تجهيزه الآن. سنبلغك عند خروجه للتوصيل.",
    de: "Hallo {{1}}, Bestellung {{2}} ist eingegangen und wird jetzt vorbereitet. Wir melden uns, sobald sie unterwegs ist.",
  },
  customer_order_status_out_for_delivery: {
    ar: "مرحباً {{1}}، طلبك رقم {{2}} خرج للتوصيل الآن. سيصلك مندوب التوصيل على العنوان المسجل.",
    de: "Hallo {{1}}, Bestellung {{2}} ist jetzt unterwegs. Der Fahrer kommt zur hinterlegten Adresse.",
  },
  customer_order_status_delivered: {
    ar: "مرحباً {{1}}، تم تسليم طلبك رقم {{2}}. شكراً لتعاملك معنا.",
    de: "Hallo {{1}}, Bestellung {{2}} wurde zugestellt. Vielen Dank für Ihre Bestellung.",
  },
  customer_order_status_cancelled: {
    ar: "مرحباً {{1}}، تم إلغاء طلبك رقم {{2}}. إذا كان لديك سؤال يمكنك الرد على هذه الرسالة.",
    de: "Hallo {{1}}, Bestellung {{2}} wurde storniert. Bei Fragen antworten Sie einfach hier.",
  },
  restaurant_order_confirmation: {
    ar: "استلمنا طلبك من المطعم رقم {{1}}. الإجمالي {{2}}. شكراً لطلبك منا.",
    de: "Wir haben Ihre Restaurantbestellung {{1}} erhalten. Gesamt {{2}}. Vielen Dank für Ihre Bestellung.",
  },
};

export function purposeTemplateBody(purpose: WhatsAppMessagePurpose, languageCode?: string | null): string {
  const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
  const lang = String(languageCode ?? spec.language).trim().toLowerCase();
  if (lang.startsWith("ar")) return LOCALIZED_PURPOSE_BODIES[purpose]?.ar ?? spec.body;
  if (lang.startsWith("de")) return LOCALIZED_PURPOSE_BODIES[purpose]?.de ?? spec.body;
  return spec.body;
}

export function customerStatusToWhatsAppPurpose(
  status: string,
): WhatsAppMessagePurpose | null {
  switch (status) {
    case "pending_approval":
      return "customer_order_status_pending_approval";
    case "confirmed":
      return "customer_order_status_confirmed";
    case "processing":
      return "customer_order_status_processing";
    case "out_for_delivery":
      return "customer_order_status_out_for_delivery";
    case "delivered":
      return "customer_order_status_delivered";
    case "cancelled":
      return "customer_order_status_cancelled";
    default:
      return null;
  }
}

export function isWhatsAppMessagePurpose(value: string): value is WhatsAppMessagePurpose {
  return (WHATSAPP_MESSAGE_PURPOSES as readonly string[]).includes(value);
}
