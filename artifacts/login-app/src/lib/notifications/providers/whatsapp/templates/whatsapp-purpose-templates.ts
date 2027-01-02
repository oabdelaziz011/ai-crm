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
  "restaurant_customer_payment_confirmed",
  "restaurant_customer_payment_link",
  "restaurant_customer_payment_failed",
  "restaurant_customer_order_status",
  "restaurant_customer_pickup_ready",
  "restaurant_customer_delivery_update",
  "restaurant_customer_payment_refunded",
  "restaurant_customer_payment_partially_refunded",
  "restaurant_customer_delivery_returned",
  "restaurant_driver_assigned",
  "restaurant_driver_ready_for_pickup",
  "restaurant_driver_trip_started",
  "restaurant_driver_delivery_completed",
  "restaurant_order_receipt",
  "restaurant_order_preparing",
  "restaurant_order_ready",
  "restaurant_order_driver_assigned",
  "restaurant_order_out_for_delivery",
  "restaurant_order_delivered",
  "restaurant_order_cancelled",
  "restaurant_driver_assignment_cancelled",
] as const;

export type WhatsAppMessagePurpose = (typeof WHATSAPP_MESSAGE_PURPOSES)[number];

/** Module-specific purposes. Companies without the module are still ready without them. */
export const WHATSAPP_MODULE_OPTIONAL_PURPOSES: readonly WhatsAppMessagePurpose[] = [
  "restaurant_order_confirmation",
  "restaurant_customer_payment_confirmed",
  "restaurant_customer_payment_link",
  "restaurant_customer_payment_failed",
  "restaurant_customer_order_status",
  "restaurant_customer_pickup_ready",
  "restaurant_customer_delivery_update",
  "restaurant_customer_payment_refunded",
  "restaurant_customer_payment_partially_refunded",
  "restaurant_customer_delivery_returned",
  "restaurant_driver_assigned",
  "restaurant_driver_ready_for_pickup",
  "restaurant_driver_trip_started",
  "restaurant_driver_delivery_completed",
  "restaurant_order_receipt",
  "restaurant_order_preparing",
  "restaurant_order_ready",
  "restaurant_order_driver_assigned",
  "restaurant_order_out_for_delivery",
  "restaurant_order_delivered",
  "restaurant_order_cancelled",
  "restaurant_driver_assignment_cancelled",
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
  restaurant_customer_payment_confirmed: {
    purpose: "restaurant_customer_payment_confirmed",
    recommendedMetaName: "valueor_restaurant_customer_payment_confirmed",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Payment for restaurant order {{1}} is confirmed. Thank you.",
    variableKeys: ["orderNumber"],
    examples: { orderNumber: "R-1001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update after a restaurant payment is confirmed.",
  },
  restaurant_customer_payment_link: {
    purpose: "restaurant_customer_payment_link",
    recommendedMetaName: "valueor_restaurant_customer_payment_link",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Your restaurant order {{1}} is ready for payment. Amount {{2}}. Please complete payment using the secure link {{3}}. Your order will be confirmed once payment is successfully verified.",
    variableKeys: ["orderNumber", "totalAmount", "paymentUrl"],
    examples: {
      orderNumber: "R-1001",
      totalAmount: "125.00 SAR",
      paymentUrl: "https://pay.example/checkout/attempt",
    },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Hosted checkout link for an unpaid restaurant order outside the WhatsApp session window. Catalogued only until Meta approves it.",
  },
  restaurant_customer_payment_failed: {
    purpose: "restaurant_customer_payment_failed",
    recommendedMetaName: "valueor_restaurant_customer_payment_failed",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Payment for restaurant order {{1}} was not completed. The order is still unpaid. Reply here if you want a new payment link.",
    variableKeys: ["orderNumber"],
    examples: { orderNumber: "R-1001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update after a restaurant payment fails or expires. Catalogued only until Meta approves it.",
  },
  restaurant_customer_order_status: {
    purpose: "restaurant_customer_order_status",
    recommendedMetaName: "valueor_restaurant_customer_order_status",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Restaurant order {{1}} is now {{2}}. We will send another update if this status changes.",
    variableKeys: ["orderNumber", "orderStatus"],
    examples: { orderNumber: "R-1001", orderStatus: "being prepared" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when a restaurant order status changes.",
  },
  restaurant_customer_pickup_ready: {
    purpose: "restaurant_customer_pickup_ready",
    recommendedMetaName: "valueor_restaurant_customer_pickup_ready",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Restaurant order {{1}} is ready for pickup at {{2}}. Please collect it from the branch.",
    variableKeys: ["orderNumber", "branchName"],
    examples: { orderNumber: "R-1001", branchName: "Nasr City" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when a restaurant pickup order is ready.",
  },
  restaurant_customer_delivery_update: {
    purpose: "restaurant_customer_delivery_update",
    recommendedMetaName: "valueor_restaurant_customer_delivery_update",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Restaurant order {{1}} delivery update: {{2}}. We will notify you when the next delivery step happens.",
    variableKeys: ["orderNumber", "deliveryStatus"],
    examples: { orderNumber: "R-1001", deliveryStatus: "out for delivery" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update for restaurant delivery progress.",
  },
  restaurant_customer_payment_refunded: {
    purpose: "restaurant_customer_payment_refunded",
    recommendedMetaName: "valueor_restaurant_customer_payment_refunded",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "A refund was recorded for restaurant order {{1}}.",
    variableKeys: ["orderNumber"],
    examples: { orderNumber: "R-1001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update after a restaurant payment refund is recorded.",
  },
  restaurant_customer_payment_partially_refunded: {
    purpose: "restaurant_customer_payment_partially_refunded",
    recommendedMetaName: "valueor_restaurant_customer_payment_partially_refunded",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "A partial refund was recorded for restaurant order {{1}}.",
    variableKeys: ["orderNumber"],
    examples: { orderNumber: "R-1001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update after a partial restaurant payment refund is recorded.",
  },
  restaurant_customer_delivery_returned: {
    purpose: "restaurant_customer_delivery_returned",
    recommendedMetaName: "valueor_restaurant_customer_delivery_returned",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Restaurant order {{1}} was returned.",
    variableKeys: ["orderNumber"],
    examples: { orderNumber: "R-1001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when a restaurant delivery is returned.",
  },
  restaurant_driver_assigned: {
    purpose: "restaurant_driver_assigned",
    recommendedMetaName: "valueor_restaurant_driver_assigned",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Delivery assignment for restaurant order {{1}}. Pickup at branch {{2}} located at {{3}}. Deliver the order to {{4}}. Customer contact is {{5}}. Order items are {{6}}. Delivery notes are {{7}}. Please collect the order from the branch.",
    variableKeys: [
      "orderNumber",
      "branchName",
      "pickupAddress",
      "deliveryAddress",
      "customerContact",
      "orderSummary",
      "deliveryInstructions",
    ],
    examples: {
      orderNumber: "R-1001",
      branchName: "Nasr City",
      pickupAddress: "12 Abbas El Akkad",
      deliveryAddress: "8 Makram Ebeid",
      customerContact: "+201001234567",
      orderSummary: "2x Grill plate",
      deliveryInstructions: "Call on arrival",
    },
    recipient: "worker",
    allowsHelloWorld: false,
    description: "Restaurant driver notification after a delivery order is assigned.",
  },
  restaurant_driver_ready_for_pickup: {
    purpose: "restaurant_driver_ready_for_pickup",
    recommendedMetaName: "valueor_restaurant_driver_ready_for_pickup",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Order {{1}} is ready for pickup at {{2}}, {{3}}. Deliver to {{4}}. Customer contact {{5}}. Order items {{6}}.",
    variableKeys: ["orderNumber", "branchName", "pickupAddress", "deliveryAddress", "customerContact", "orderSummary"],
    examples: {
      orderNumber: "R-1001",
      branchName: "Nasr City",
      pickupAddress: "12 Abbas El Akkad",
      deliveryAddress: "8 Makram Ebeid",
      customerContact: "+201001234567",
      orderSummary: "1x Validation Burger",
    },
    recipient: "worker",
    allowsHelloWorld: false,
    description: "Restaurant driver notification when the assigned order is ready to collect.",
  },
  restaurant_driver_trip_started: {
    purpose: "restaurant_driver_trip_started",
    recommendedMetaName: "valueor_restaurant_driver_trip_started",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Delivery trip started for order {{1}}. Destination {{2}}. Contact {{3}}. Drive safely.",
    variableKeys: ["orderNumber", "deliveryAddress", "customerContact"],
    examples: {
      orderNumber: "R-1001",
      deliveryAddress: "8 Makram Ebeid",
      customerContact: "+201001234567",
    },
    recipient: "worker",
    allowsHelloWorld: false,
    description: "Restaurant driver notification when the delivery trip starts.",
  },
  restaurant_driver_delivery_completed: {
    purpose: "restaurant_driver_delivery_completed",
    recommendedMetaName: "valueor_restaurant_driver_delivery_completed",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Delivery for order {{1}} is complete. Thank you.",
    variableKeys: ["orderNumber"],
    examples: { orderNumber: "R-1001" },
    recipient: "worker",
    allowsHelloWorld: false,
    description: "Restaurant driver notification when the delivery is completed.",
  },
  restaurant_order_receipt: {
    purpose: "restaurant_order_receipt",
    recommendedMetaName: "valueor_restaurant_order_receipt",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Hello {{1}}, we received your order from {{2}}, branch {{3}}. Order number {{4}}. Invoice {{5}}. Placed at {{6}}. Items: {{7}}. Subtotal {{8}}. Discount {{9}}. Tax {{10}}. Delivery fee {{11}}. Total {{12}}. Payment method {{13}}. Payment status {{14}}. Thank you for choosing {{15}}.",
    variableKeys: [
      "customerName",
      "restaurantName",
      "branchName",
      "orderNumber",
      "invoiceNumber",
      "orderedAt",
      "orderItems",
      "subtotal",
      "discount",
      "tax",
      "deliveryFee",
      "total",
      "paymentMethod",
      "paymentStatus",
      "restaurantNameClose",
    ],
    examples: {
      customerName: "Omar",
      restaurantName: "ValueOR Kitchen",
      branchName: "Nasr City",
      orderNumber: "R-1001",
      invoiceNumber: "INV-000047",
      orderedAt: "28 Dec 2026 20:15",
      orderItems: "2x Grill plate 90.00 EGP, 1x Juice 15.00 EGP",
      subtotal: "105.00 EGP",
      discount: "0.00 EGP",
      tax: "14.70 EGP",
      deliveryFee: "20.00 EGP",
      total: "139.70 EGP",
      paymentMethod: "Cash",
      paymentStatus: "Pending collection",
      restaurantNameClose: "ValueOR Kitchen",
    },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Professional restaurant receipt after an order is received.",
  },
  restaurant_order_preparing: {
    purpose: "restaurant_order_preparing",
    recommendedMetaName: "valueor_restaurant_order_preparing",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "The kitchen at {{1}} started preparing order {{2}}. We will message you when it is ready.",
    variableKeys: ["restaurantName", "orderNumber"],
    examples: { restaurantName: "ValueOR Kitchen", orderNumber: "R-1001" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when restaurant preparation starts.",
  },
  restaurant_order_ready: {
    purpose: "restaurant_order_ready",
    recommendedMetaName: "valueor_restaurant_order_ready",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Order {{1}} is ready at {{2}}, {{3}}. This order is for {{4}}. Please follow the branch instructions.",
    variableKeys: ["orderNumber", "branchName", "branchAddress", "fulfillment"],
    examples: {
      orderNumber: "R-1001",
      branchName: "Nasr City",
      branchAddress: "12 Abbas El Akkad",
      fulfillment: "pickup",
    },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when a restaurant order is ready for pickup or delivery handoff.",
  },
  restaurant_order_driver_assigned: {
    purpose: "restaurant_order_driver_assigned",
    recommendedMetaName: "valueor_restaurant_order_driver_assigned",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Order {{1}} is assigned to driver {{2}}. Driver contact: {{3}}. We will notify you when delivery starts.",
    variableKeys: ["orderNumber", "driverName", "driverContact"],
    examples: { orderNumber: "R-1001", driverName: "Ahmed", driverContact: "+201001234567" },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when a delivery driver is assigned.",
  },
  restaurant_order_out_for_delivery: {
    purpose: "restaurant_order_out_for_delivery",
    recommendedMetaName: "valueor_restaurant_order_out_for_delivery",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Order {{1}} is out for delivery with {{2}} to {{3}}. Estimated arrival: {{4}}. We will confirm when it is delivered.",
    variableKeys: ["orderNumber", "driverName", "deliveryAddress", "eta"],
    examples: {
      orderNumber: "R-1001",
      driverName: "Ahmed",
      deliveryAddress: "8 Makram Ebeid",
      eta: "Will be updated when available",
    },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when a restaurant order leaves for delivery.",
  },
  restaurant_order_delivered: {
    purpose: "restaurant_order_delivered",
    recommendedMetaName: "valueor_restaurant_order_delivered",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Order {{1}}, invoice {{2}}, was delivered. Order total {{3}}. Amount collected {{4}}. Payment status {{5}}. Thank you for ordering from {{6}}.",
    variableKeys: ["orderNumber", "invoiceNumber", "total", "collectedAmount", "paymentStatus", "restaurantName"],
    examples: {
      orderNumber: "R-1001",
      invoiceNumber: "INV-000047",
      total: "139.70 EGP",
      collectedAmount: "139.70 EGP",
      paymentStatus: "Paid",
      restaurantName: "ValueOR Kitchen",
    },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer receipt after a restaurant order is delivered.",
  },
  restaurant_order_cancelled: {
    purpose: "restaurant_order_cancelled",
    recommendedMetaName: "valueor_restaurant_order_cancelled",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Order {{1}} was cancelled. Reason: {{2}}. Refund amount {{3}}. Refund status {{4}}. Contact the restaurant if you need help.",
    variableKeys: ["orderNumber", "cancelReason", "refundAmount", "refundStatus"],
    examples: {
      orderNumber: "R-1001",
      cancelReason: "Customer request",
      refundAmount: "0.00 EGP",
      refundStatus: "No refund recorded",
    },
    recipient: "customer",
    allowsHelloWorld: false,
    description: "Customer update when a restaurant order is cancelled.",
  },
  restaurant_driver_assignment_cancelled: {
    purpose: "restaurant_driver_assignment_cancelled",
    recommendedMetaName: "valueor_restaurant_driver_assignment_cancelled",
    language: "en_US",
    category: "UTILITY",
    header: null,
    body: "Delivery for order {{1}} was cancelled or reassigned. Do not collect or deliver this order.",
    variableKeys: ["orderNumber"],
    examples: { orderNumber: "R-1001" },
    recipient: "worker",
    allowsHelloWorld: false,
    description: "Driver notice when a restaurant delivery is cancelled or reassigned.",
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
  restaurant_customer_payment_confirmed: {
    ar: "تم تأكيد دفع طلب المطعم {{1}}. شكراً لك.",
    de: "Die Zahlung für Restaurantbestellung {{1}} ist bestätigt. Vielen Dank.",
  },
  restaurant_customer_payment_link: {
    ar: "طلب المطعم {{1}} جاهز للدفع. المبلغ {{2}}. يرجى إكمال الدفع عبر الرابط الآمن {{3}}. سيتم تأكيد الطلب بعد التحقق من الدفع.",
    de: "Ihre Restaurantbestellung {{1}} ist zur Zahlung bereit. Betrag {{2}}. Bitte zahlen Sie über den sicheren Link {{3}}. Die Bestellung wird erst nach erfolgreicher Zahlungsprüfung bestätigt.",
  },
  restaurant_customer_payment_failed: {
    ar: "لم يكتمل دفع طلب المطعم {{1}}. الطلب ما زال غير مدفوع. يمكنك الرد هنا إذا أردت رابط دفع جديد.",
    de: "Die Zahlung für Restaurantbestellung {{1}} wurde nicht abgeschlossen. Die Bestellung ist weiterhin unbezahlt. Antworten Sie hier, wenn Sie einen neuen Zahlungslink möchten.",
  },
  restaurant_customer_order_status: {
    ar: "طلب المطعم {{1}} أصبح الآن {{2}}. سنرسل تحديثاً آخر إذا تغيرت حالة الطلب.",
    de: "Restaurantbestellung {{1}} ist jetzt {{2}}. Wir senden ein weiteres Update, wenn sich der Status ändert.",
  },
  restaurant_customer_pickup_ready: {
    ar: "طلب المطعم {{1}} جاهز للاستلام من {{2}}. يرجى استلام الطلب من الفرع.",
    de: "Restaurantbestellung {{1}} ist abholbereit bei {{2}}. Bitte holen Sie die Bestellung in der Filiale ab.",
  },
  restaurant_customer_delivery_update: {
    ar: "تحديث توصيل طلب المطعم {{1}}: {{2}}. سنبلغك عند الخطوة التالية للتوصيل.",
    de: "Lieferupdate für Restaurantbestellung {{1}}: {{2}}. Wir benachrichtigen Sie beim nächsten Lieferschritt.",
  },
  restaurant_customer_payment_refunded: {
    ar: "تم تسجيل استرداد لطلب المطعم {{1}}.",
    de: "Für Restaurantbestellung {{1}} wurde eine Erstattung erfasst.",
  },
  restaurant_customer_payment_partially_refunded: {
    ar: "تم تسجيل استرداد جزئي لطلب المطعم {{1}}.",
    de: "Für Restaurantbestellung {{1}} wurde eine Teilerstattung erfasst.",
  },
  restaurant_customer_delivery_returned: {
    ar: "تم إرجاع طلب المطعم {{1}}.",
    de: "Restaurantbestellung {{1}} wurde zurückgebracht.",
  },
  restaurant_driver_assigned: {
    ar: "مهمة توصيل لطلب المطعم {{1}}. الاستلام من فرع {{2}} الموجود في {{3}}. التسليم إلى {{4}}. هاتف العميل {{5}}. أصناف الطلب {{6}}. ملاحظات التوصيل {{7}}. يرجى استلام الطلب من الفرع.",
    de: "Lieferauftrag für Restaurantbestellung {{1}}. Abholung in Filiale {{2}} unter der Adresse {{3}}. Zustellung an {{4}}. Kundenkontakt ist {{5}}. Bestellartikel sind {{6}}. Lieferhinweise sind {{7}}. Bitte die Bestellung in der Filiale abholen.",
  },
  restaurant_driver_ready_for_pickup: {
    ar: "الطلب {{1}} جاهز للاستلام من {{2}}، {{3}}. التسليم إلى {{4}}. هاتف العميل {{5}}. أصناف الطلب {{6}}.",
    de: "Bestellung {{1}} ist abholbereit bei {{2}}, {{3}}. Zustellung an {{4}}. Kundenkontakt {{5}}. Bestellartikel {{6}}.",
  },
  restaurant_driver_trip_started: {
    ar: "بدأت رحلة توصيل الطلب {{1}}. الوجهة {{2}}. التواصل {{3}}. قد بأمان.",
    de: "Liefertour für Bestellung {{1}} gestartet. Ziel {{2}}. Kontakt {{3}}. Gute Fahrt.",
  },
  restaurant_driver_delivery_completed: {
    ar: "اكتمل توصيل الطلب {{1}}. شكراً لك.",
    de: "Die Lieferung für Bestellung {{1}} ist abgeschlossen. Vielen Dank.",
  },
  restaurant_order_receipt: {
    ar: "أهلًا {{1}}، تم استلام طلبك بنجاح من {{2}}، فرع {{3}}. رقم الطلب {{4}}. رقم الفاتورة {{5}}. وقت الطلب {{6}}. تفاصيل طلبك: {{7}}. قيمة المنتجات {{8}}. الخصم {{9}}. الضريبة {{10}}. رسوم التوصيل {{11}}. الإجمالي النهائي {{12}}. طريقة الدفع {{13}}. حالة الدفع {{14}}. شكرًا لاختيارك {{15}}.",
    de: "Hallo {{1}}, wir haben Ihre Bestellung von {{2}}, Filiale {{3}}, erhalten. Bestellnummer {{4}}. Rechnung {{5}}. Bestellzeit {{6}}. Artikel: {{7}}. Zwischensumme {{8}}. Rabatt {{9}}. Steuer {{10}}. Liefergebühr {{11}}. Gesamt {{12}}. Zahlungsart {{13}}. Zahlungsstatus {{14}}. Vielen Dank, dass Sie {{15}} gewählt haben.",
  },
  restaurant_order_preparing: {
    ar: "بدأ مطبخ {{1}} تجهيز الطلب {{2}}. سنبلغك عندما يصبح الطلب جاهزًا.",
    de: "Die Küche von {{1}} bereitet Bestellung {{2}} jetzt zu. Wir melden uns, sobald sie bereit ist.",
  },
  restaurant_order_ready: {
    ar: "الطلب {{1}} جاهز في فرع {{2}}، {{3}}. نوع الطلب: {{4}}. يرجى اتباع تعليمات الفرع.",
    de: "Bestellung {{1}} ist bereit in Filiale {{2}}, {{3}}. Art der Bestellung: {{4}}. Bitte folgen Sie den Hinweisen der Filiale.",
  },
  restaurant_order_driver_assigned: {
    ar: "تم إسناد الطلب {{1}} إلى المندوب {{2}}. رقم التواصل: {{3}}. سنبلغك عند بدء التوصيل.",
    de: "Bestellung {{1}} wurde Fahrer {{2}} zugewiesen. Kontakt: {{3}}. Wir melden uns, wenn die Lieferung startet.",
  },
  restaurant_order_out_for_delivery: {
    ar: "الطلب {{1}} خرج للتوصيل مع المندوب {{2}} إلى {{3}}. وقت الوصول المتوقع: {{4}}. سنؤكد لك عند التسليم.",
    de: "Bestellung {{1}} ist mit {{2}} unterwegs nach {{3}}. Voraussichtliche Ankunft: {{4}}. Wir bestätigen die Zustellung.",
  },
  restaurant_order_delivered: {
    ar: "تم تسليم الطلب {{1}}، الفاتورة {{2}}. إجمالي الطلب {{3}}. المبلغ المحصل {{4}}. حالة الدفع {{5}}. شكرًا لطلبك من {{6}}.",
    de: "Bestellung {{1}}, Rechnung {{2}}, wurde zugestellt. Gesamt {{3}}. Eingezogener Betrag {{4}}. Zahlungsstatus {{5}}. Vielen Dank für Ihre Bestellung bei {{6}}.",
  },
  restaurant_order_cancelled: {
    ar: "تم إلغاء الطلب {{1}}. السبب: {{2}}. مبلغ الاسترداد {{3}}. حالة الاسترداد {{4}}. تواصل مع المطعم إذا احتجت مساعدة.",
    de: "Bestellung {{1}} wurde storniert. Grund: {{2}}. Erstattungsbetrag {{3}}. Erstattungsstatus {{4}}. Kontaktieren Sie das Restaurant, wenn Sie Hilfe brauchen.",
  },
  restaurant_driver_assignment_cancelled: {
    ar: "تم إلغاء توصيل الطلب {{1}} أو إعادة إسناده. لا تستلم هذا الطلب ولا تقم بتوصيله.",
    de: "Die Lieferung für Bestellung {{1}} wurde storniert oder neu zugewiesen. Bitte diese Bestellung nicht abholen oder zustellen.",
  },
};

export function purposeTemplateBody(purpose: WhatsAppMessagePurpose, languageCode?: string | null): string {
  const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
  const lang = String(languageCode ?? spec.language).trim().toLowerCase();
  if (lang.startsWith("ar")) return LOCALIZED_PURPOSE_BODIES[purpose]?.ar ?? spec.body;
  if (lang.startsWith("de")) return LOCALIZED_PURPOSE_BODIES[purpose]?.de ?? spec.body;
  return spec.body;
}

/** Renders a purpose body for Evolution freeform sends. Never marks the text as Meta-approved. */
export function renderPurposeTemplateText(
  purpose: WhatsAppMessagePurpose,
  languageCode: string | null | undefined,
  params: Record<string, string>,
): string {
  const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
  let body = purposeTemplateBody(purpose, languageCode);
  spec.variableKeys.forEach((key, index) => {
    body = body.replaceAll(`{{${index + 1}}}`, String(params[key] ?? "-"));
  });
  return body;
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
