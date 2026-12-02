/**
 * Server-side sales order creation from an AI conversation.
 * Gates: ai_order_collection_enabled, explicit customerConfirmed, catalog prices, enabled zones.
 * Never invents fees/prices. Never sets salesperson = AI employee.
 */

import { createHash } from "node:crypto";
import type {
  CatalogPricedLine,
  CompanyOrderSettingsSnapshot,
  CreateSalesOrderWriteResult,
  DeliveryZoneSnapshot,
  SalesOrderToolPorts,
} from "./sales-order-ports.js";
import { SALES_ORDER_MAX_LINE_QUANTITY, SALES_ORDER_MAX_LINES } from "./sales-order-tool-definitions.js";

export type SalesOrderLineInput = {
  productId: string;
  quantity: number;
};

export type CreateSalesOrderFromConversationInput = {
  companyId: string;
  conversationId: string;
  userId: string | null;
  aiAssistantIdHint?: string | null;
  customerConfirmed: boolean;
  items: SalesOrderLineInput[];
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  preferredLanguage?: string;
  governorate: string;
  zoneName: string;
  deliveryAddress: string;
  deliveryNotes?: string;
  deliveryLocationUrl?: string;
  deliveryLat?: number | null;
  deliveryLng?: number | null;
  customerSecondaryPhone?: string;
};

export type PreviewSalesOrderInput = Omit<
  CreateSalesOrderFromConversationInput,
  "customerConfirmed" | "deliveryAddress" | "deliveryNotes" | "deliveryLocationUrl" | "deliveryLat" | "deliveryLng"
> & {
  deliveryAddress?: string;
};

export type SalesOrderToolResult =
  | {
      ok: true;
      orderId: string;
      orderNumber: string;
      status: string;
      requireHumanApproval: boolean;
      customerId: string | null;
      leadId?: string | null;
      alreadyExisted: boolean;
      paymentStatus: "unpaid";
      totalAmount: number;
      currency: string;
      etaMin: number;
      etaMax: number;
      etaUnit: "hours" | "days";
      /** Human-readable ETA copy for the customer reply (holidays excluded). */
      etaText?: string;
      itemsSummary?: string;
      customerFacingBookingMessageHint?: string;
      message: string;
    }
  | {
      ok: false;
      reason: string;
      code:
        | "ai_order_collection_disabled"
        | "confirmation_required"
        | "missing_required_field"
        | "zone_unsupported"
        | "zone_ambiguous"
        | "lead_link_failed"
        | "pricing_failed"
        | "invalid_items"
        | "payment_method_unavailable"
        | "write_failed";
      candidates?: Array<{ id: string; governorate: string; zoneName: string }>;
    };

export type PreviewSalesOrderResult =
  | {
      ok: true;
      supported: true;
      lines: CatalogPricedLine[];
      subtotal: number;
      deliveryFee: number;
      totalAmount: number;
      currency: string;
      zone: DeliveryZoneSnapshot;
      requireHumanApproval: boolean;
      message: string;
    }
  | {
      ok: false;
      reason: string;
      code:
        | "ai_order_collection_disabled"
        | "zone_unsupported"
        | "zone_ambiguous"
        | "pricing_failed"
        | "invalid_items"
        | "missing_required_field";
      candidates?: Array<{ id: string; governorate: string; zoneName: string }>;
    };

export type ValidateDeliveryZoneResult =
  | {
      ok: true;
      supported: true;
      zone: DeliveryZoneSnapshot;
      message: string;
    }
  | {
      ok: false;
      supported: false;
      reason: string;
      code:
        | "ai_order_collection_disabled"
        | "zone_unsupported"
        | "zone_ambiguous"
        | "missing_required_field";
      candidates?: Array<{ id: string; governorate: string; zoneName: string }>;
    };

function trim(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

function clampQuantity(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const q = Math.trunc(value);
  if (q < 1 || q > SALES_ORDER_MAX_LINE_QUANTITY) return null;
  return q;
}

export function normalizeSalesOrderItems(raw: unknown): SalesOrderLineInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SALES_ORDER_MAX_LINES) return null;
  const out: SalesOrderLineInput[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const productId = trim((entry as Record<string, unknown>).productId);
    const quantity = clampQuantity((entry as Record<string, unknown>).quantity);
    if (!productId || quantity == null) return null;
    out.push({ productId, quantity });
  }
  return out;
}

function defaultRequiredFields(): CompanyOrderSettingsSnapshot["requiredFields"] {
  return {
    customerName: true,
    mobileNumber: true,
    governorate: true,
    cityArea: true,
    detailedAddress: true,
    deliveryNotes: false,
    deliveryLocation: false,
    secondaryPhone: true,
  };
}

function hasDeliveryLocation(fields: {
  deliveryLocationUrl: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
}): boolean {
  if (fields.deliveryLocationUrl) return true;
  return (
    typeof fields.deliveryLat === "number" &&
    Number.isFinite(fields.deliveryLat) &&
    typeof fields.deliveryLng === "number" &&
    Number.isFinite(fields.deliveryLng)
  );
}

function missingRequired(
  settings: CompanyOrderSettingsSnapshot,
  fields: {
    customerName: string;
    customerPhone: string;
    governorate: string;
    zoneName: string;
    deliveryAddress: string;
    deliveryNotes: string;
    deliveryLocationUrl: string;
    deliveryLat: number | null;
    deliveryLng: number | null;
    requireAddress: boolean;
    requireLocation: boolean;
  },
): string | null {
  const req = { ...defaultRequiredFields(), ...settings.requiredFields };
  if (req.customerName && !fields.customerName) return "customerName";
  if (req.mobileNumber && !fields.customerPhone) return "customerPhone";
  if (req.governorate && !fields.governorate) return "governorate";
  if (req.cityArea && !fields.zoneName) return "zoneName";
  if (fields.requireAddress && req.detailedAddress && !fields.deliveryAddress) return "deliveryAddress";
  if (req.deliveryNotes && !fields.deliveryNotes) return "deliveryNotes";
  if (
    fields.requireLocation &&
    req.deliveryLocation &&
    !hasDeliveryLocation(fields)
  ) {
    return "deliveryLocation";
  }
  return null;
}

function formatEtaMessage(zone: { etaMin: number; etaMax: number; etaUnit: "hours" | "days" }): string {
  const unit = zone.etaUnit === "hours" ? "business hour(s)" : "business day(s)";
  if (zone.etaMin === zone.etaMax) return `${zone.etaMin} ${unit}`;
  return `${zone.etaMin}–${zone.etaMax} ${unit}`;
}

function toUtcYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addBusinessDaysExcludingHolidays(
  startYmd: string,
  businessDays: number,
  holidayYmds: Iterable<string>,
): string {
  const holidays = new Set([...holidayYmds].map((h) => String(h).trim()).filter(Boolean));
  const [y, m, day] = startYmd.split("-").map(Number);
  const cursor = new Date(Date.UTC(y!, m! - 1, day!));
  let remaining = Math.max(0, Math.floor(businessDays));
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const ymd = toUtcYmd(cursor);
    const dow = cursor.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    if (holidays.has(ymd)) continue;
    remaining -= 1;
  }
  return toUtcYmd(cursor);
}

function formatEtaWithHolidays(input: {
  zone: { etaMin: number; etaMax: number; etaUnit: "hours" | "days" };
  holidayYmds?: string[];
  language?: string | null;
}): string {
  const base = formatEtaMessage(input.zone);
  if (input.zone.etaUnit !== "days") return base;
  const start = toUtcYmd(new Date());
  const holidays = input.holidayYmds ?? [];
  const minYmd = addBusinessDaysExcludingHolidays(start, input.zone.etaMin, holidays);
  const maxYmd = addBusinessDaysExcludingHolidays(start, input.zone.etaMax, holidays);
  const window = minYmd === maxYmd ? minYmd : `${minYmd} – ${maxYmd}`;
  return `${base} (${window}, excluding official holidays)`;
}

/** Production fingerprint: conversation + phone + zone + address + items (not company/customer alone). */
export function buildSalesOrderConfirmationFingerprint(input: {
  conversationId: string;
  customerPhone: string;
  governorate: string;
  zoneName: string;
  deliveryAddress: string;
  items: SalesOrderLineInput[];
}): string {
  const payload = JSON.stringify({
    conversationId: input.conversationId,
    phone: input.customerPhone.toLowerCase(),
    governorate: input.governorate.toLowerCase(),
    zone: input.zoneName.toLowerCase(),
    address: input.deliveryAddress.toLowerCase(),
    items: input.items
      .map((i) => `${i.productId}:${i.quantity}`)
      .sort(),
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 48);
}

function buildFingerprint(input: {
  conversationId: string;
  customerPhone: string;
  governorate: string;
  zoneName: string;
  deliveryAddress: string;
  items: SalesOrderLineInput[];
}): string {
  return buildSalesOrderConfirmationFingerprint(input);
}

export async function validateDeliveryZoneForOrder(
  ports: SalesOrderToolPorts,
  input: { companyId: string; governorate: string; zoneName: string },
): Promise<ValidateDeliveryZoneResult> {
  const settings = await ports.loadOrderSettings(input.companyId);
  if (!settings.aiOrderCollectionEnabled) {
    return {
      ok: false,
      supported: false,
      reason: "AI order collection is disabled for this company.",
      code: "ai_order_collection_disabled",
    };
  }
  const governorate = trim(input.governorate);
  const zoneName = trim(input.zoneName);
  if (!governorate || !zoneName) {
    return {
      ok: false,
      supported: false,
      reason: "governorate and zoneName are required.",
      code: "missing_required_field",
    };
  }
  const lookup = await ports.findEnabledDeliveryZone({
    companyId: input.companyId,
    governorate,
    zoneName,
  });
  if (lookup.status === "ambiguous") {
    return {
      ok: false,
      supported: false,
      reason:
        "Multiple delivery zones match this location. Ask the customer to clarify the exact area.",
      code: "zone_ambiguous",
      candidates: lookup.candidates,
    };
  }
  if (lookup.status !== "ok") {
    return {
      ok: false,
      supported: false,
      reason: "Delivery is not available for this governorate/area. Do not invent a fee or ETA.",
      code: "zone_unsupported",
    };
  }
  return {
    ok: true,
    supported: true,
    zone: lookup.zone,
    message: "Zone is supported. Use only the returned fee and ETA.",
  };
}

export async function previewSalesOrderFromConversation(
  ports: SalesOrderToolPorts,
  input: PreviewSalesOrderInput,
): Promise<PreviewSalesOrderResult> {
  const settings = await ports.loadOrderSettings(input.companyId);
  if (!settings.aiOrderCollectionEnabled) {
    return {
      ok: false,
      reason: "AI order collection is disabled for this company.",
      code: "ai_order_collection_disabled",
    };
  }

  const items = input.items;
  if (!items.length) {
    return { ok: false, reason: "At least one catalog item is required.", code: "invalid_items" };
  }

  const customerName = trim(input.customerName);
  const customerPhone = trim(input.customerPhone);
  const governorate = trim(input.governorate);
  const zoneName = trim(input.zoneName);
  // Preview totals before notes are collected; create_sales_order still enforces deliveryNotes.
  const missing = missingRequired(
    {
      ...settings,
      requiredFields: {
        ...settings.requiredFields,
        deliveryNotes: false,
        deliveryLocation: false,
      },
    },
    {
      customerName,
      customerPhone,
      governorate,
      zoneName,
      deliveryAddress: trim(input.deliveryAddress),
      deliveryNotes: "",
      deliveryLocationUrl: "",
      deliveryLat: null,
      deliveryLng: null,
      requireAddress: false,
      requireLocation: false,
    },
  );
  if (missing) {
    return {
      ok: false,
      reason: `Missing required field: ${missing}`,
      code: "missing_required_field",
    };
  }

  const lookup = await ports.findEnabledDeliveryZone({
    companyId: input.companyId,
    governorate,
    zoneName,
  });
  if (lookup.status === "ambiguous") {
    return {
      ok: false,
      reason:
        "Multiple delivery zones match this location. Ask the customer to clarify the exact area.",
      code: "zone_ambiguous",
      candidates: lookup.candidates,
    };
  }
  if (lookup.status !== "ok") {
    return {
      ok: false,
      reason: "Delivery is not available for this governorate/area.",
      code: "zone_unsupported",
    };
  }
  const zone = lookup.zone;

  const priced = await ports.priceCatalogLines({ companyId: input.companyId, items });
  if (!priced.ok) {
    return { ok: false, reason: priced.reason, code: "pricing_failed" };
  }

  const totalAmount = Number((priced.subtotal + zone.deliveryFee).toFixed(2));
  return {
    ok: true,
    supported: true,
    lines: priced.lines,
    subtotal: priced.subtotal,
    deliveryFee: zone.deliveryFee,
    totalAmount,
    currency: priced.currency,
    zone,
    requireHumanApproval: settings.requireHumanApproval !== false,
    message:
      "Preview only — no order was created. Ask the customer to explicitly confirm before create_sales_order with customerConfirmed=true.",
  };
}

export async function createSalesOrderFromConfirmedConversation(
  ports: SalesOrderToolPorts,
  input: CreateSalesOrderFromConversationInput,
): Promise<SalesOrderToolResult> {
  const settings = await ports.loadOrderSettings(input.companyId);
  if (!settings.aiOrderCollectionEnabled) {
    return {
      ok: false,
      reason: "AI order collection is disabled for this company. Do not collect or create orders.",
      code: "ai_order_collection_disabled",
    };
  }

  if (input.customerConfirmed !== true) {
    return {
      ok: false,
      reason: "Explicit customer confirmation is required (customerConfirmed=true).",
      code: "confirmation_required",
    };
  }

  // Schema + AI create path support COD unpaid only. Refuse if company disabled COD.
  const enabledPaymentMethods = (settings.paymentMethods ?? [])
    .map((m) => String(m || "").trim().toLowerCase())
    .filter(Boolean);
  if (
    enabledPaymentMethods.length > 0 &&
    !enabledPaymentMethods.includes("cash_on_delivery")
  ) {
    return {
      ok: false,
      reason:
        "Cash on delivery is not enabled for this company. Do not offer other payment methods or claim payment succeeded.",
      code: "payment_method_unavailable",
    };
  }

  const items = input.items;
  if (!items.length) {
    return { ok: false, reason: "At least one catalog item is required.", code: "invalid_items" };
  }

  const customerName = trim(input.customerName);
  const customerPhone = trim(input.customerPhone);
  const customerEmail = trim(input.customerEmail);
  const preferredLanguage = trim(input.preferredLanguage);
  const governorate = trim(input.governorate);
  const zoneName = trim(input.zoneName);
  const deliveryAddress = trim(input.deliveryAddress);
  const deliveryNotes = trim(input.deliveryNotes);
  const deliveryLocationUrl = trim(input.deliveryLocationUrl);
  const customerSecondaryPhone = trim(input.customerSecondaryPhone);
  const deliveryLat =
    typeof input.deliveryLat === "number" && Number.isFinite(input.deliveryLat)
      ? input.deliveryLat
      : null;
  const deliveryLng =
    typeof input.deliveryLng === "number" && Number.isFinite(input.deliveryLng)
      ? input.deliveryLng
      : null;

  const missing = missingRequired(settings, {
    customerName,
    customerPhone,
    governorate,
    zoneName,
    deliveryAddress,
    deliveryNotes,
    deliveryLocationUrl,
    deliveryLat,
    deliveryLng,
    requireAddress: true,
    requireLocation: true,
  });
  if (missing) {
    return {
      ok: false,
      reason: `Missing required field: ${missing}`,
      code: "missing_required_field",
    };
  }

  const lookup = await ports.findEnabledDeliveryZone({
    companyId: input.companyId,
    governorate,
    zoneName,
  });
  if (lookup.status === "ambiguous") {
    return {
      ok: false,
      reason:
        "Multiple delivery zones match this location. Ask the customer to clarify the exact area.",
      code: "zone_ambiguous",
      candidates: lookup.candidates,
    };
  }
  if (lookup.status !== "ok") {
    return {
      ok: false,
      reason: "Delivery is not available for this governorate/area.",
      code: "zone_unsupported",
    };
  }
  const zone = lookup.zone;

  const priced = await ports.priceCatalogLines({ companyId: input.companyId, items });
  if (!priced.ok) {
    return { ok: false, reason: priced.reason, code: "pricing_failed" };
  }

  const attribution = await ports.loadConversationAttribution({
    companyId: input.companyId,
    conversationId: input.conversationId,
    aiAssistantIdHint: input.aiAssistantIdHint,
  });

  // Originating Lead: only trusted conversations.lead_id for this conversation/tenant.
  // Never derive from the customer's other leads.
  const originatingLeadId = attribution.leadId?.trim() || null;

  const requireHumanApproval = settings.requireHumanApproval !== false;
  const status = requireHumanApproval ? "pending_approval" : "confirmed";

  // pending_approval must NOT create/convert a CRM Customer (purchase boundary = human approval).
  // Auto-confirmed (requireHumanApproval=false) is the purchase boundary at create time.
  let customerId: string | null = null;
  if (status === "confirmed") {
    const customer = await ports.upsertCustomerByPhone({
      companyId: input.companyId,
      userId: input.userId ?? attribution.assignedSalespersonId,
      conversationId: input.conversationId,
      name: customerName,
      phone: customerPhone,
      email: customerEmail || null,
      preferredLanguage: preferredLanguage || null,
      secondaryPhone: customerSecondaryPhone || null,
      deliveryAddress,
      deliveryGovernorate: governorate,
      deliveryCityArea: zoneName,
      deliveryLat,
      deliveryLng,
      deliveryLocationUrl: deliveryLocationUrl || null,
    });
    customerId = customer.customerId;

    if (originatingLeadId && ports.linkOriginatingLeadToCustomer) {
      try {
        await ports.linkOriginatingLeadToCustomer({
          companyId: input.companyId,
          leadId: originatingLeadId,
          customerId,
          userId: input.userId ?? attribution.assignedSalespersonId,
        });
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error
              ? error.message
              : "Failed to link originating Lead to Customer at purchase confirmation.",
          code: "lead_link_failed",
        };
      }
    }
  }

  const confirmationFingerprint = buildFingerprint({
    conversationId: input.conversationId,
    customerPhone,
    governorate,
    zoneName,
    deliveryAddress,
    items,
  });
  const orderNumber = await ports.nextOrderNumber(input.companyId);
  const totalAmount = Number((priced.subtotal + zone.deliveryFee).toFixed(2));

  let written: CreateSalesOrderWriteResult;
  try {
    written = await ports.createSalesOrder({
      companyId: input.companyId,
      actorUserId: input.userId,
      conversationId: input.conversationId,
      orderNumber,
      status,
      requireHumanApproval,
      customerId,
      leadId: originatingLeadId,
      customerName,
      customerPhone,
      customerEmail,
      preferredLanguage,
      deliveryZoneId: zone.id,
      deliveryGovernorate: zone.governorate,
      deliveryCityArea: zone.zoneName,
      deliveryAddress,
      deliveryNotes,
      deliveryLat,
      deliveryLng,
      deliveryLocationUrl,
      customerSecondaryPhone,
      etaMinSnapshot: zone.etaMin,
      etaMaxSnapshot: zone.etaMax,
      etaUnitSnapshot: zone.etaUnit,
      deliveryFee: zone.deliveryFee,
      subtotal: priced.subtotal,
      totalAmount,
      currency: priced.currency,
      sourceChannel: attribution.sourceChannel,
      paymentStatus: "unpaid",
      // AI and human remain separate — never assign salesperson = AI.
      aiEmployeeId: attribution.aiEmployeeId,
      assignedSalespersonId: attribution.assignedSalespersonId,
      createdByAi: true,
      confirmationFingerprint,
      items: priced.lines,
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Failed to create sales order.",
      code: "write_failed",
    };
  }

  // Follow-up stop only after purchase confirmation (confirmed create or later human approval).
  if (
    written.status === "confirmed" &&
    (written.leadId || originatingLeadId) &&
    ports.cancelFollowUpAfterPurchase
  ) {
    try {
      await ports.cancelFollowUpAfterPurchase({
        companyId: input.companyId,
        leadId: written.leadId || originatingLeadId!,
      });
    } catch {
      // Follow-up cancel is best-effort; order already exists.
    }
  }

  let holidayYmds: string[] = [];
  if (ports.listCompanyHolidayDates) {
    try {
      holidayYmds = await ports.listCompanyHolidayDates({
        companyId: input.companyId,
        fromYmd: toUtcYmd(new Date()),
      });
    } catch {
      holidayYmds = [];
    }
  }
  const etaText = formatEtaWithHolidays({
    zone,
    holidayYmds,
    language: preferredLanguage,
  });
  const itemsSummary = priced.lines
    .map((l) => `${l.productName || l.productId} ×${l.quantity}`)
    .join(", ");
  const addressLine = [zone.governorate, zone.zoneName, deliveryAddress].filter(Boolean).join(" · ");

  if (
    !written.alreadyExisted &&
    (written.status === "pending_approval" || written.status === "confirmed") &&
    (written.status !== "pending_approval" || settings.notifyOnPendingApproval !== false) &&
    ports.notifyCustomerOrderStatusWhatsApp
  ) {
    try {
      await ports.notifyCustomerOrderStatusWhatsApp({
        companyId: input.companyId,
        orderId: written.orderId,
        orderNumber: written.orderNumber,
        status: written.status,
        customerPhone,
        customerName,
        conversationId: input.conversationId,
        idempotencyKey: `customer-status:${written.orderId}:${written.status}`,
        preferredLanguage,
        etaText,
      });
    } catch {
      // Customer notify is best-effort; order already exists.
    }
  }

  return {
    ok: true,
    orderId: written.orderId,
    orderNumber: written.orderNumber,
    status: written.status,
    requireHumanApproval,
    customerId: written.customerId,
    leadId: written.leadId,
    alreadyExisted: written.alreadyExisted,
    paymentStatus: "unpaid",
    totalAmount,
    currency: priced.currency,
    etaMin: zone.etaMin,
    etaMax: zone.etaMax,
    etaUnit: zone.etaUnit,
    etaText,
    itemsSummary,
    customerFacingBookingMessageHint: [
      `Order ${written.orderNumber}`,
      `Items: ${itemsSummary}`,
      `Total: ${totalAmount} ${priced.currency}`,
      `Address: ${addressLine}`,
      `ETA: ${etaText}`,
    ].join("\n"),
    message: written.alreadyExisted
      ? "An identical confirmed order already exists for this conversation fingerprint. Do not claim paid or delivered."
      : requireHumanApproval
        ? `Order created as pending_approval. Relay these facts to the customer (one per line): order ${written.orderNumber}; items ${itemsSummary}; total ${totalAmount} ${priced.currency}; address ${addressLine}; ETA ${etaText} (excludes official holidays). A teammate must approve. Payment is unpaid COD. Never claim paid or delivered.`
        : `Order created as confirmed. Relay these facts to the customer (one per line): order ${written.orderNumber}; items ${itemsSummary}; total ${totalAmount} ${priced.currency}; address ${addressLine}; ETA ${etaText} (excludes official holidays). Payment is unpaid COD. Never claim paid or delivered.`,
  };
}
