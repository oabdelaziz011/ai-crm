import type { SupabaseClient } from "@supabase/supabase-js";
import { EmployeeIdentityService } from "@/lib/employee-identity/employee-identity-service";
import {
  isSalesOrderPaymentMethod,
  isSalesOrderStatus,
  normalizeSalesOrdersPageSize,
  type CustomerSalesOrderHistory,
  type SalesOrderDeliveryAssignment,
  type SalesOrderDetail,
  type SalesOrderItem,
  type SalesOrderLineListRow,
  type SalesOrderListRow,
  type SalesOrderPaymentMethod,
  type SalesOrderPaymentStatus,
  type SalesOrderStatus,
  type SalesOrderStatusEvent,
  type SalesOrdersListFilters,
  type SalesOrdersListPage,
} from "./sales-order-types";
import { pickLeastLoadedDeliveryWorker } from "./delivery-assignment-picker";
import { buildCancellationWorkerMessage as buildCancelWorkerMsg } from "./sales-order-cancellation-message";
import {
  buildDeliveryWorkerDispatchMessageLocalized,
  formatEtaRangeLocalized,
} from "./sales-order-whatsapp-copy";
import {
  buildCancellationNotificationRow,
  insertIdempotentCancellationNotification,
} from "@workspace/ai-tool-router";

type OrderRow = {
  id: string;
  order_number: string;
  status: string;
  payment_method: string;
  customer_id: string | null;
  lead_id?: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email?: string | null;
  preferred_language?: string | null;
  conversation_id: string | null;
  delivery_zone_id: string | null;
  delivery_governorate: string | null;
  delivery_city_area: string | null;
  delivery_address: string | null;
  delivery_notes: string | null;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  delivery_location_url?: string | null;
  customer_secondary_phone?: string | null;
  eta_min_snapshot?: number | null;
  eta_max_snapshot?: number | null;
  eta_unit_snapshot?: string | null;
  assigned_delivery_worker_id?: string | null;
  assigned_at?: string | null;
  assigned_by?: string | null;
  assignment_pending_reason?: string | null;
  delivery_assignment_mode_applied?: string | null;
  delivery_notify_status?: string | null;
  delivery_notify_message_id?: string | null;
  delivery_notify_error?: string | null;
  delivery_notify_idempotency_key?: string | null;
  delivery_fee: number | string | null;
  subtotal: number | string | null;
  total_amount: number | string | null;
  currency: string | null;
  source_channel?: string | null;
  payment_status?: string | null;
  ai_employee_id?: string | null;
  assigned_salesperson_id?: string | null;
  created_by_ai?: boolean | null;
  require_human_approval: boolean | null;
  approved_at: string | null;
  approved_by: string | null;
  rejected_at?: string | null;
  rejected_by?: string | null;
  cancelled_at: string | null;
  cancellation_source?: string | null;
  cancellation_reason?: string | null;
  cancelled_from_status?: string | null;
  cancellation_notify_status?: string | null;
  cancellation_notify_message_id?: string | null;
  cancellation_notify_error?: string | null;
  cancellation_notify_idempotency_key?: string | null;
  created_at: string;
  updated_at: string;
};

type ItemRow = {
  id: string;
  order_id: string;
  product_id: string | null;
  product_name: string;
  product_sku: string | null;
  quantity: number | string;
  unit_price: number | string;
  line_total: number | string;
  sort_order: number | null;
};

type EventRow = {
  id: string;
  from_status: string | null;
  to_status: string;
  note: string | null;
  changed_by: string | null;
  created_at: string;
};

function toNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asStatus(value: string | null | undefined): SalesOrderStatus {
  return value && isSalesOrderStatus(value) ? value : "draft";
}

function asPayment(value: string | null | undefined): SalesOrderPaymentMethod {
  return value && isSalesOrderPaymentMethod(value) ? value : "cash_on_delivery";
}

function mapItem(row: ItemRow): SalesOrderItem {
  return {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    productSku: row.product_sku ?? "",
    quantity: toNumber(row.quantity, 1),
    unitPrice: toNumber(row.unit_price),
    lineTotal: toNumber(row.line_total),
    sortOrder: row.sort_order ?? 0,
  };
}

function mapEvent(row: EventRow, changedByName: string | null = null): SalesOrderStatusEvent {
  return {
    id: row.id,
    fromStatus: row.from_status && isSalesOrderStatus(row.from_status) ? row.from_status : null,
    toStatus: asStatus(row.to_status),
    note: row.note ?? "",
    changedBy: row.changed_by,
    changedByName,
    createdAt: row.created_at,
  };
}

function summarizeItems(items: SalesOrderItem[]): { summary: string; count: number } {
  if (items.length === 0) return { summary: "", count: 0 };
  const names = items.map((item) => item.productName).filter(Boolean);
  if (names.length <= 2) return { summary: names.join(", "), count: items.length };
  return {
    summary: `${names.slice(0, 2).join(", ")} +${names.length - 2}`,
    count: items.length,
  };
}

function mapListRow(row: OrderRow, items: SalesOrderItem[]): SalesOrderListRow {
  const summary = summarizeItems(items);
  return {
    id: row.id,
    orderNumber: row.order_number,
    status: asStatus(row.status),
    paymentMethod: asPayment(row.payment_method),
    customerName: row.customer_name?.trim() || "",
    customerPhone: row.customer_phone?.trim() || "",
    leadId: row.lead_id ? String(row.lead_id) : null,
    customerId: row.customer_id ? String(row.customer_id) : null,
    itemsSummary: summary.summary,
    itemCount: summary.count,
    deliveryFee: toNumber(row.delivery_fee),
    totalAmount: toNumber(row.total_amount),
    currency: row.currency?.trim() || "EGP",
    createdAt: row.created_at,
  };
}

function flattenOrderToLineRows(row: OrderRow, items: SalesOrderItem[]): SalesOrderLineListRow[] {
  const base = mapListRow(row, items);
  if (items.length === 0) {
    return [
      {
        rowKey: `${base.id}:empty`,
        orderId: base.id,
        itemId: null,
        orderNumber: base.orderNumber,
        status: base.status,
        paymentMethod: base.paymentMethod,
        customerName: base.customerName,
        customerPhone: base.customerPhone,
        productName: "",
        quantity: 0,
        lineTotal: 0,
        deliveryFee: base.deliveryFee,
        orderTotalAmount: base.totalAmount,
        currency: base.currency,
        createdAt: base.createdAt,
      },
    ];
  }
  return items.map((item) => ({
    rowKey: item.id,
    orderId: base.id,
    itemId: item.id,
    orderNumber: base.orderNumber,
    status: base.status,
    paymentMethod: base.paymentMethod,
    customerName: base.customerName,
    customerPhone: base.customerPhone,
    productName: item.productName,
    quantity: item.quantity,
    lineTotal: item.lineTotal,
    deliveryFee: base.deliveryFee,
    orderTotalAmount: base.totalAmount,
    currency: base.currency,
    createdAt: base.createdAt,
  }));
}

export function normalizeSalesOrdersFilters(
  input: Partial<SalesOrdersListFilters> | null | undefined,
): SalesOrdersListFilters {
  const status = input?.status;
  const paymentMethod = input?.paymentMethod;
  return {
    search: String(input?.search ?? "").trim(),
    status: status && status !== "all" && isSalesOrderStatus(status) ? status : "all",
    paymentMethod:
      paymentMethod && paymentMethod !== "all" && isSalesOrderPaymentMethod(paymentMethod)
        ? paymentMethod
        : "all",
    dateFrom: String(input?.dateFrom ?? "").trim(),
    dateTo: String(input?.dateTo ?? "").trim(),
    page: Math.max(1, Math.floor(Number(input?.page) || 1)),
    pageSize: normalizeSalesOrdersPageSize(input?.pageSize),
  };
}

export async function listSalesOrdersPage(
  client: SupabaseClient,
  companyId: string,
  filtersInput: Partial<SalesOrdersListFilters>,
): Promise<SalesOrdersListPage> {
  const filters = normalizeSalesOrdersFilters(filtersInput);
  const from = (filters.page - 1) * filters.pageSize;
  const to = from + filters.pageSize - 1;

  let query = client
    .from("sales_orders")
    .select(
      "id, order_number, status, payment_method, customer_id, lead_id, customer_name, customer_phone, conversation_id, delivery_zone_id, delivery_governorate, delivery_city_area, delivery_address, delivery_notes, delivery_fee, subtotal, total_amount, currency, require_human_approval, approved_at, approved_by, cancelled_at, created_at, updated_at",
      { count: "exact" },
    )
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .range(from, to);

  if (filters.status !== "all") query = query.eq("status", filters.status);
  if (filters.paymentMethod !== "all") query = query.eq("payment_method", filters.paymentMethod);
  if (filters.dateFrom) query = query.gte("created_at", `${filters.dateFrom}T00:00:00.000Z`);
  if (filters.dateTo) query = query.lte("created_at", `${filters.dateTo}T23:59:59.999Z`);
  if (filters.search) {
    const term = filters.search.replace(/[%_]/g, "");
    query = query.or(
      `order_number.ilike.%${term}%,customer_name.ilike.%${term}%,customer_phone.ilike.%${term}%`,
    );
  }

  const { data, error, count } = await query;
  if (error) {
    if (/relation .* does not exist|Could not find the table/i.test(error.message)) {
      throw new Error(
        "Sales orders table is missing. Apply migration 471 on the local database before using this page.",
      );
    }
    throw new Error(error.message);
  }

  const rows = (data ?? []) as OrderRow[];
  const orderIds = rows.map((row) => row.id);
  const itemsByOrder = new Map<string, SalesOrderItem[]>();

  if (orderIds.length > 0) {
    const { data: itemRows, error: itemsError } = await client
      .from("sales_order_items")
      .select("id, order_id, product_id, product_name, product_sku, quantity, unit_price, line_total, sort_order")
      .eq("company_id", companyId)
      .in("order_id", orderIds)
      .order("sort_order", { ascending: true });
    if (itemsError) throw new Error(itemsError.message);
    for (const item of (itemRows ?? []) as ItemRow[]) {
      const list = itemsByOrder.get(item.order_id) ?? [];
      list.push(mapItem(item));
      itemsByOrder.set(item.order_id, list);
    }
  }

  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / filters.pageSize) || 1);
  const page = Math.min(filters.page, totalPages);

  return {
    items: rows.flatMap((row) => flattenOrderToLineRows(row, itemsByOrder.get(row.id) ?? [])),
    total,
    page,
    pageSize: filters.pageSize,
    totalPages,
  };
}

export async function getSalesOrderDetail(
  client: SupabaseClient,
  companyId: string,
  orderId: string,
): Promise<SalesOrderDetail | null> {
  const { data, error } = await client
    .from("sales_orders")
    .select("*")
    .eq("company_id", companyId)
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;

  const row = data as OrderRow;
  const [{ data: itemRows, error: itemsError }, { data: eventRows, error: eventsError }] =
    await Promise.all([
      client
        .from("sales_order_items")
        .select("id, order_id, product_id, product_name, product_sku, quantity, unit_price, line_total, sort_order")
        .eq("company_id", companyId)
        .eq("order_id", orderId)
        .order("sort_order", { ascending: true }),
      client
        .from("sales_order_status_events")
        .select("id, from_status, to_status, note, changed_by, created_at")
        .eq("company_id", companyId)
        .eq("order_id", orderId)
        .order("created_at", { ascending: false }),
    ]);
  if (itemsError) throw new Error(itemsError.message);
  if (eventsError) throw new Error(eventsError.message);

  const items = ((itemRows ?? []) as ItemRow[]).map(mapItem);
  const list = mapListRow(row, items);

  const paymentStatusRaw = row.payment_status ?? "unpaid";
  const paymentStatus = (
    ["unpaid", "pending", "paid", "refunded", "failed"] as const
  ).includes(paymentStatusRaw as SalesOrderPaymentStatus)
    ? (paymentStatusRaw as SalesOrderPaymentStatus)
    : "unpaid";

  const rawEvents = (eventRows ?? []) as EventRow[];
  const actorIds = rawEvents
    .map((event) => event.changed_by)
    .filter((id): id is string => typeof id === "string" && id.trim().length > 0);
  const identities = await EmployeeIdentityService.getManyByIds(actorIds);

  let assignedDeliveryWorkerName: string | null = null;
  let assignedDeliveryWorkerPhone: string | null = null;
  if (row.assigned_delivery_worker_id) {
    const { data: worker } = await client
      .from("company_delivery_workers")
      .select("full_name, phone_e164")
      .eq("id", row.assigned_delivery_worker_id)
      .eq("company_id", companyId)
      .maybeSingle();
    assignedDeliveryWorkerName = worker?.full_name ? String(worker.full_name) : null;
    assignedDeliveryWorkerPhone = worker?.phone_e164 ? String(worker.phone_e164) : null;
  }

  const { data: assignmentRows } = await client
    .from("sales_order_delivery_assignments")
    .select(
      "id, previous_worker_id, new_worker_id, assignment_mode, assigned_by, reassignment_reason, outcome, created_at",
    )
    .eq("company_id", companyId)
    .eq("order_id", orderId)
    .order("created_at", { ascending: false })
    .limit(20);

  const assignmentActorIds = [
    ...((assignmentRows ?? []).map((a) => a.assigned_by).filter(Boolean) as string[]),
  ];
  const workerIdsForNames = [
    ...new Set(
      (assignmentRows ?? []).flatMap((a) =>
        [a.previous_worker_id, a.new_worker_id].filter(Boolean).map(String),
      ),
    ),
  ];
  const assignmentIdentities = await EmployeeIdentityService.getManyByIds(assignmentActorIds);
  const workerNameById = new Map<string, string>();
  if (workerIdsForNames.length > 0) {
    const { data: workers } = await client
      .from("company_delivery_workers")
      .select("id, full_name")
      .eq("company_id", companyId)
      .in("id", workerIdsForNames);
    for (const w of workers ?? []) {
      workerNameById.set(String(w.id), String(w.full_name ?? ""));
    }
  }

  const deliveryAssignments: SalesOrderDeliveryAssignment[] = (assignmentRows ?? []).map((a) => ({
    id: String(a.id),
    previousWorkerId: a.previous_worker_id ? String(a.previous_worker_id) : null,
    previousWorkerName: a.previous_worker_id
      ? workerNameById.get(String(a.previous_worker_id)) ?? null
      : null,
    newWorkerId: a.new_worker_id ? String(a.new_worker_id) : null,
    newWorkerName: a.new_worker_id ? workerNameById.get(String(a.new_worker_id)) ?? null : null,
    assignmentMode: a.assignment_mode === "ai" ? "ai" : "manual",
    assignedBy: a.assigned_by ? String(a.assigned_by) : null,
    assignedByName: a.assigned_by
      ? assignmentIdentities.get(String(a.assigned_by))?.fullName ?? null
      : null,
    reassignmentReason: a.reassignment_reason ? String(a.reassignment_reason) : null,
    outcome:
      a.outcome === "reassigned" || a.outcome === "failed"
        ? a.outcome
        : "assigned",
    createdAt: String(a.created_at),
  }));

  const etaUnitRaw = row.eta_unit_snapshot;
  const etaUnitSnapshot =
    etaUnitRaw === "hours" || etaUnitRaw === "days" ? etaUnitRaw : null;

  const notifyStatusRaw = row.delivery_notify_status ?? "none";
  const deliveryNotifyStatus =
    notifyStatusRaw === "pending" ||
    notifyStatusRaw === "sent" ||
    notifyStatusRaw === "failed"
      ? notifyStatusRaw
      : "none";

  const modeApplied = row.delivery_assignment_mode_applied;
  const deliveryAssignmentModeApplied =
    modeApplied === "manual" || modeApplied === "ai" ? modeApplied : null;

  const pendingCancellationRequest = await loadPendingCancellationRequest(
    client,
    companyId,
    orderId,
  );

  let aiEmployeeName: string | null = null;
  let sourceChannel = row.source_channel ? String(row.source_channel) : "";
  let conversationId = row.conversation_id ? String(row.conversation_id) : null;

  // Backfill empty attribution from linked conversation (or latest customer conversation).
  if (!sourceChannel || !row.ai_employee_id || !row.assigned_salesperson_id || !conversationId) {
    let conv: {
      id?: string;
      channel_type?: string | null;
      assigned_user_id?: string | null;
      ai_assistant_id?: string | null;
      company_channel_id?: string | null;
    } | null = null;

    if (conversationId) {
      const { data } = await client
        .from("conversations")
        .select("id, channel_type, assigned_user_id, ai_assistant_id, company_channel_id")
        .eq("id", conversationId)
        .eq("company_id", companyId)
        .maybeSingle();
      conv = data;
    } else if (row.customer_id) {
      const { data } = await client
        .from("conversations")
        .select("id, channel_type, assigned_user_id, ai_assistant_id, company_channel_id")
        .eq("company_id", companyId)
        .eq("customer_id", row.customer_id)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      conv = data;
      if (conv?.id) conversationId = String(conv.id);
    }

    if (!sourceChannel && typeof conv?.channel_type === "string" && conv.channel_type.trim()) {
      sourceChannel = conv.channel_type.trim();
    }
    if (!row.assigned_salesperson_id && conv?.assigned_user_id) {
      row.assigned_salesperson_id = String(conv.assigned_user_id);
    }
    if (!row.ai_employee_id && conv?.ai_assistant_id) {
      // Only accept IDs that still exist in ai_employees (stale conversation refs happen locally).
      const { data: aiEmpCheck } = await client
        .from("ai_employees")
        .select("id, display_name, name")
        .eq("id", String(conv.ai_assistant_id))
        .eq("company_id", companyId)
        .maybeSingle();
      if (aiEmpCheck?.id) {
        row.ai_employee_id = String(aiEmpCheck.id);
        aiEmployeeName =
          (typeof aiEmpCheck.display_name === "string" && aiEmpCheck.display_name.trim()) ||
          (typeof aiEmpCheck.name === "string" && aiEmpCheck.name.trim()) ||
          null;
      }
    }

    // Soft-heal durable attribution fields when we resolved them from conversation.
    if (conversationId || sourceChannel) {
      const heal: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (conversationId && !row.conversation_id) heal.conversation_id = conversationId;
      if (sourceChannel && !row.source_channel) heal.source_channel = sourceChannel;
      if (row.ai_employee_id && !(data as OrderRow).ai_employee_id) {
        heal.ai_employee_id = row.ai_employee_id;
      }
      if (row.assigned_salesperson_id && !(data as OrderRow).assigned_salesperson_id) {
        heal.assigned_salesperson_id = row.assigned_salesperson_id;
      }
      if (Object.keys(heal).length > 1) {
        void client.from("sales_orders").update(heal).eq("id", orderId).eq("company_id", companyId);
      }
    }
  }

  if (!aiEmployeeName && row.ai_employee_id) {
    const { data: aiEmp } = await client
      .from("ai_employees")
      .select("display_name, name")
      .eq("id", row.ai_employee_id)
      .eq("company_id", companyId)
      .maybeSingle();
    aiEmployeeName =
      (typeof aiEmp?.display_name === "string" && aiEmp.display_name.trim()) ||
      (typeof aiEmp?.name === "string" && aiEmp.name.trim()) ||
      null;
  }

  let assignedSalespersonName: string | null = null;
  if (row.assigned_salesperson_id) {
    const salespersonIdentities = await EmployeeIdentityService.getManyByIds([
      row.assigned_salesperson_id,
    ]);
    assignedSalespersonName =
      salespersonIdentities.get(row.assigned_salesperson_id)?.fullName ?? null;
  }

  return {
    ...list,
    customerId: row.customer_id,
    leadId: row.lead_id ? String(row.lead_id) : null,
    conversationId,
    deliveryZoneId: row.delivery_zone_id,
    deliveryGovernorate: row.delivery_governorate ?? "",
    deliveryCityArea: row.delivery_city_area ?? "",
    deliveryAddress: row.delivery_address ?? "",
    deliveryNotes: row.delivery_notes ?? "",
    deliveryLat: row.delivery_lat ?? null,
    deliveryLng: row.delivery_lng ?? null,
    deliveryLocationUrl: row.delivery_location_url ?? "",
    customerSecondaryPhone: row.customer_secondary_phone ?? "",
    etaMinSnapshot: row.eta_min_snapshot ?? null,
    etaMaxSnapshot: row.eta_max_snapshot ?? null,
    etaUnitSnapshot,
    assignedDeliveryWorkerId: row.assigned_delivery_worker_id ?? null,
    assignedAt: row.assigned_at ?? null,
    assignedBy: row.assigned_by ?? null,
    assignedDeliveryWorkerName,
    assignedDeliveryWorkerPhone,
    assignmentPendingReason: row.assignment_pending_reason
      ? String(row.assignment_pending_reason)
      : null,
    deliveryAssignmentModeApplied,
    deliveryNotifyStatus,
    deliveryNotifyMessageId: row.delivery_notify_message_id
      ? String(row.delivery_notify_message_id)
      : null,
    deliveryNotifyError: row.delivery_notify_error ? String(row.delivery_notify_error) : null,
    deliveryNotifyIdempotencyKey: row.delivery_notify_idempotency_key
      ? String(row.delivery_notify_idempotency_key)
      : null,
    deliveryAssignments,
    customerEmail: row.customer_email ?? "",
    preferredLanguage: row.preferred_language ?? "",
    sourceChannel,
    paymentStatus,
    aiEmployeeId: row.ai_employee_id ?? null,
    aiEmployeeName,
    assignedSalespersonId: row.assigned_salesperson_id ?? null,
    assignedSalespersonName,
    createdByAi: row.created_by_ai === true,
    subtotal: toNumber(row.subtotal),
    requireHumanApproval: row.require_human_approval !== false,
    approvedAt: row.approved_at,
    approvedBy: row.approved_by,
    rejectedAt: row.rejected_at ?? null,
    rejectedBy: row.rejected_by ?? null,
    cancelledAt: row.cancelled_at,
    cancellationSource:
      row.cancellation_source === "customer" ||
      row.cancellation_source === "employee" ||
      row.cancellation_source === "system"
        ? row.cancellation_source
        : null,
    cancellationReason: row.cancellation_reason ? String(row.cancellation_reason) : null,
    cancelledFromStatus: isSalesOrderStatus(String(row.cancelled_from_status ?? ""))
      ? (row.cancelled_from_status as SalesOrderDetail["cancelledFromStatus"])
      : null,
    cancellationNotifyStatus:
      row.cancellation_notify_status === "pending" ||
      row.cancellation_notify_status === "sent" ||
      row.cancellation_notify_status === "failed" ||
      row.cancellation_notify_status === "skipped"
        ? row.cancellation_notify_status
        : "none",
    cancellationNotifyMessageId: row.cancellation_notify_message_id
      ? String(row.cancellation_notify_message_id)
      : null,
    cancellationNotifyError: row.cancellation_notify_error
      ? String(row.cancellation_notify_error)
      : null,
    pendingCancellationRequest,
    updatedAt: row.updated_at,
    items,
    statusHistory: rawEvents.map((event) =>
      mapEvent(
        event,
        event.changed_by ? identities.get(event.changed_by)?.fullName ?? null : null,
      ),
    ),
  };
}

async function loadPendingCancellationRequest(
  client: SupabaseClient,
  companyId: string,
  orderId: string,
): Promise<SalesOrderDetail["pendingCancellationRequest"]> {
  const { data } = await client
    .from("sales_order_cancellation_requests")
    .select(
      "id, status, reason, order_status_at_request, requested_at, decided_at, decided_by, decision_reason, customer_notify_status, customer_notify_error",
    )
    .eq("company_id", companyId)
    .eq("order_id", orderId)
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return null;
  const status =
    data.status === "approved" || data.status === "rejected" || data.status === "pending"
      ? data.status
      : "pending";
  let decidedByName: string | null = null;
  if (data.decided_by) {
    const identities = await EmployeeIdentityService.getManyByIds([String(data.decided_by)]);
    decidedByName = identities.get(String(data.decided_by))?.fullName ?? null;
  }
  const customerNotifyStatusRaw = String(data.customer_notify_status ?? "none");
  const customerNotifyStatuses = [
    "none",
    "pending",
    "sent",
    "failed",
    "skipped",
    "dry_run",
  ] as const;
  const customerNotifyStatus = customerNotifyStatuses.includes(
    customerNotifyStatusRaw as (typeof customerNotifyStatuses)[number],
  )
    ? (customerNotifyStatusRaw as (typeof customerNotifyStatuses)[number])
    : "none";
  return {
    id: String(data.id),
    status,
    reason: data.reason ? String(data.reason) : null,
    orderStatusAtRequest: String(data.order_status_at_request ?? ""),
    requestedAt: String(data.requested_at),
    decidedAt: data.decided_at ? String(data.decided_at) : null,
    decidedBy: data.decided_by ? String(data.decided_by) : null,
    decidedByName,
    decisionReason: data.decision_reason ? String(data.decision_reason) : null,
    customerNotifyStatus,
    customerNotifyError: data.customer_notify_error ? String(data.customer_notify_error) : null,
  };
}

export async function listCustomerSalesOrderHistory(
  client: SupabaseClient,
  companyId: string,
  customerId: string,
): Promise<CustomerSalesOrderHistory> {
  const { data, error } = await client
    .from("sales_orders")
    .select(
      "id, order_number, status, payment_method, customer_id, customer_name, customer_phone, conversation_id, delivery_fee, subtotal, total_amount, currency, created_at, updated_at",
    )
    .eq("company_id", companyId)
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as OrderRow[];
  const orderIds = rows.map((row) => row.id);
  const itemsByOrder = new Map<string, SalesOrderItem[]>();
  if (orderIds.length > 0) {
    const { data: itemRows, error: itemsError } = await client
      .from("sales_order_items")
      .select("id, order_id, product_id, product_name, product_sku, quantity, unit_price, line_total, sort_order")
      .eq("company_id", companyId)
      .in("order_id", orderIds)
      .order("sort_order", { ascending: true });
    if (itemsError) throw new Error(itemsError.message);
    for (const item of (itemRows ?? []) as ItemRow[]) {
      const list = itemsByOrder.get(item.order_id) ?? [];
      list.push(mapItem(item));
      itemsByOrder.set(item.order_id, list);
    }
  }

  const orders = rows.map((row) => mapListRow(row, itemsByOrder.get(row.id) ?? []));
  const totalValue = Number(
    orders.reduce((sum, order) => sum + order.totalAmount, 0).toFixed(2),
  );
  const dates = orders.map((order) => order.createdAt).filter(Boolean);
  return {
    totalOrders: orders.length,
    totalValue,
    currency: orders[0]?.currency ?? "EGP",
    firstOrderAt: dates.length ? dates[dates.length - 1]! : null,
    lastOrderAt: dates[0] ?? null,
    orders,
  };
}

export type AutoAssignDeliveryResult = {
  autoAssigned: boolean;
  assignResult?: {
    notifyMessage: string;
    workerPhone: string;
    workerName: string;
    idempotencyKey: string;
  };
  pendingReason?: string;
  error?: string;
};

export type AssignDeliveryResult = {
  notifyMessage: string;
  workerPhone: string;
  workerName: string;
  idempotencyKey: string;
  outcome: "assigned" | "reassigned";
};

async function assertCanAssignDelivery(client: SupabaseClient): Promise<void> {
  const { data: isSuper, error: superError } = await client.rpc("is_super_admin");
  if (superError) throw new Error(superError.message);
  if (isSuper === true) return;
  const { data: allowed, error } = await client.rpc("user_has_permission", {
    p_code: "orders.assign_delivery",
  });
  if (error) throw new Error(error.message);
  if (allowed !== true) {
    throw new Error("Missing permission: orders.assign_delivery");
  }
}

export async function approveSalesOrder(
  client: SupabaseClient,
  input: { companyId: string; orderId: string; userId: string; note?: string; language?: string | null },
): Promise<AutoAssignDeliveryResult> {
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail) throw new Error("Order not found.");

  const {
    confirmSalesOrderPurchaseCore,
    assertCanApprovePurchase,
  } = await import("./sales-order-purchase-approval.js");
  await assertCanApprovePurchase(client, input.companyId);
  await confirmSalesOrderPurchaseCore(client, {
    companyId: input.companyId,
    orderId: input.orderId,
    userId: input.userId,
    note: input.note,
    detail,
  });

  // Best-effort follow-up stop after purchase confirmation (does not send customer messages).
  if (detail.leadId) {
    try {
      const { cancelSalesFollowUpAfterLeadStop } = await import(
        "@workspace/automation-platform"
      );
      await cancelSalesFollowUpAfterLeadStop(client, {
        companyId: input.companyId,
        leadId: detail.leadId,
        reason: "converted",
      });
    } catch {
      // Follow-up cancel is best-effort.
    }
  }

  return tryAutoAssignDeliveryAfterConfirm(client, {
    companyId: input.companyId,
    orderId: input.orderId,
    userId: input.userId,
    deliveryZoneId: detail.deliveryZoneId,
    language: input.language,
  });
}

export async function rejectSalesOrder(
  client: SupabaseClient,
  input: { companyId: string; orderId: string; userId: string; note?: string },
): Promise<void> {
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail) throw new Error("Order not found.");
  if (detail.status !== "pending_approval") {
    throw new Error("Only pending_approval orders can be rejected.");
  }
  const now = new Date().toISOString();
  const { error } = await client
    .from("sales_orders")
    .update({
      status: "cancelled",
      cancelled_at: now,
      rejected_at: now,
      rejected_by: input.userId,
      updated_by: input.userId,
      updated_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .eq("status", "pending_approval");
  if (error) throw new Error(error.message);

  const { error: eventError } = await client.from("sales_order_status_events").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    from_status: "pending_approval",
    to_status: "cancelled",
    note: input.note?.trim() || "Rejected by human reviewer",
    changed_by: input.userId,
  });
  if (eventError) throw new Error(eventError.message);
}

const LIFECYCLE_TRANSITIONS: Record<string, SalesOrderStatus[]> = {
  confirmed: ["processing"],
  // Employees may advance to out_for_delivery via 3-dot; assignSalesOrderDelivery still preferred when a worker is chosen.
  processing: ["out_for_delivery", "delivered"],
  out_for_delivery: ["delivered"],
};

export function allowedLifecycleTransitionsFrom(
  status: SalesOrderStatus | string,
): SalesOrderStatus[] {
  return [...(LIFECYCLE_TRANSITIONS[status] ?? [])];
}

/**
 * Advance order through processing / out_for_delivery / delivered (employee-driven lifecycle).
 * Assignment remains available to set out_for_delivery with a worker + WhatsApp dispatch.
 */
export async function updateSalesOrderLifecycleStatus(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    userId: string;
    toStatus: "processing" | "out_for_delivery" | "delivered";
    note?: string;
  },
): Promise<SalesOrderDetail> {
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail) throw new Error("Order not found.");
  if (detail.status === "cancelled") {
    throw new Error("Cancelled orders cannot change lifecycle status.");
  }
  const allowed = LIFECYCLE_TRANSITIONS[detail.status] ?? [];
  if (!allowed.includes(input.toStatus)) {
    throw new Error(`Cannot move order from ${detail.status} to ${input.toStatus}.`);
  }
  const now = new Date().toISOString();
  const { data: updated, error } = await client
    .from("sales_orders")
    .update({
      status: input.toStatus,
      updated_by: input.userId,
      updated_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .eq("status", detail.status)
    .select("id");
  if (error) throw new Error(error.message);
  if (!updated?.length) throw new Error("Order status changed; refresh and try again.");

  const { error: eventError } = await client.from("sales_order_status_events").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    from_status: detail.status,
    to_status: input.toStatus,
    note: input.note?.trim() || `Status set to ${input.toStatus}`,
    changed_by: input.userId,
  });
  if (eventError) throw new Error(eventError.message);

  const next = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!next) throw new Error("Order not found after status update.");
  return next;
}

/**
 * Stable delivery-notify idempotency key (no wall-clock timestamp).
 * Assign: one key per order+worker so retries cannot mint a second notify identity.
 * Reassign: includes previousWorkerId so a new worker gets a distinct key.
 */
export function buildDeliveryNotifyIdempotencyKey(input: {
  orderId: string;
  workerId: string;
  previousWorkerId?: string | null;
  reassign?: boolean;
}): string {
  if (input.reassign) {
    const prev = input.previousWorkerId?.trim() || "none";
    return `delivery-dispatch:${input.orderId}:${input.workerId}:reassign-from:${prev}`;
  }
  return `delivery-dispatch:${input.orderId}:${input.workerId}`;
}

export function buildDeliveryWorkerDispatchMessage(
  detail: SalesOrderDetail,
  workerName: string,
  language?: string | null,
): string {
  const lang = language ?? detail.preferredLanguage ?? "ar";
  let etaText: string | null = null;
  if (
    detail.etaMinSnapshot != null &&
    detail.etaMaxSnapshot != null &&
    detail.etaUnitSnapshot
  ) {
    etaText = formatEtaRangeLocalized({
      etaMin: detail.etaMinSnapshot,
      etaMax: detail.etaMaxSnapshot,
      etaUnit: detail.etaUnitSnapshot,
      language: lang,
    });
  }
  return buildDeliveryWorkerDispatchMessageLocalized({
    orderNumber: detail.orderNumber,
    workerName,
    customerName: detail.customerName,
    customerPhone: detail.customerPhone,
    customerSecondaryPhone: detail.customerSecondaryPhone,
    addressLines: [
      [detail.deliveryGovernorate, detail.deliveryCityArea].filter(Boolean).join(" · "),
      detail.deliveryAddress,
    ],
    locationUrl: detail.deliveryLocationUrl,
    coordinates:
      detail.deliveryLat != null && detail.deliveryLng != null
        ? `${detail.deliveryLat}, ${detail.deliveryLng}`
        : null,
    itemsSummary: detail.itemsSummary,
    totalAmount: detail.totalAmount,
    currency: detail.currency,
    etaText,
    deliveryNotes: detail.deliveryNotes,
    language: lang,
  });
}

async function markAssignmentPending(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    userId: string;
    reason: string;
    mode: "manual" | "ai";
  },
): Promise<void> {
  const now = new Date().toISOString();
  await client
    .from("sales_orders")
    .update({
      assignment_pending_reason: input.reason,
      updated_by: input.userId,
      updated_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .is("assigned_delivery_worker_id", null);

  await client.from("sales_order_delivery_assignments").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    previous_worker_id: null,
    new_worker_id: null,
    assignment_mode: input.mode,
    assigned_by: input.userId,
    reassignment_reason: null,
    outcome: "failed",
  });

  await client.from("sales_order_status_events").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    from_status: "confirmed",
    to_status: "confirmed",
    note: `Assignment pending: ${input.reason}`,
    changed_by: input.userId,
  });
}

export async function assignSalesOrderDelivery(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    userId: string;
    workerId: string;
    mode?: "manual" | "ai";
    reassign?: boolean;
    reassignmentReason?: string;
    skipPermissionCheck?: boolean;
    language?: string | null;
  },
): Promise<AssignDeliveryResult> {
  if (!input.skipPermissionCheck) {
    await assertCanAssignDelivery(client);
  }

  const mode = input.mode === "ai" ? "ai" : "manual";
  const reassign = input.reassign === true;
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail) throw new Error("Order not found.");
  if (detail.status === "cancelled") {
    throw new Error("Cancelled orders cannot be assigned or dispatched.");
  }

  if (reassign) {
    if (!detail.assignedDeliveryWorkerId) {
      throw new Error("Order is not assigned; use assign instead of reassign.");
    }
    if (!input.reassignmentReason?.trim()) {
      throw new Error("Reassignment reason is required.");
    }
    if (
      detail.status !== "out_for_delivery" &&
      detail.status !== "processing" &&
      detail.status !== "confirmed"
    ) {
      throw new Error("Order cannot be reassigned in its current status.");
    }
  } else {
    if (detail.assignedDeliveryWorkerId) {
      throw new Error("Order is already assigned. Use reassign to change the worker.");
    }
    if (detail.status !== "confirmed" && detail.status !== "processing") {
      throw new Error("Only confirmed orders can be assigned to a delivery worker.");
    }
  }

  if (!detail.deliveryZoneId) {
    throw new Error("Order has no delivery zone; cannot assign a worker.");
  }

  const { data: worker, error: workerError } = await client
    .from("company_delivery_workers")
    .select("id, full_name, phone_e164, is_active")
    .eq("id", input.workerId)
    .eq("company_id", input.companyId)
    .maybeSingle();
  if (workerError) throw new Error(workerError.message);
  if (!worker || worker.is_active === false) {
    throw new Error("Delivery worker not found or inactive.");
  }

  const { data: link } = await client
    .from("company_delivery_worker_zones")
    .select("worker_id")
    .eq("worker_id", input.workerId)
    .eq("delivery_zone_id", detail.deliveryZoneId)
    .maybeSingle();
  if (!link) {
    throw new Error("Worker is not mapped to this order delivery zone.");
  }

  const now = new Date().toISOString();
  const fromStatus = detail.status;
  const previousWorkerId = detail.assignedDeliveryWorkerId;
  const idempotencyKey = buildDeliveryNotifyIdempotencyKey({
    orderId: input.orderId,
    workerId: input.workerId,
    previousWorkerId,
    reassign,
  });

  let updateQuery = client
    .from("sales_orders")
    .update({
      status: "out_for_delivery",
      assigned_delivery_worker_id: input.workerId,
      assigned_at: now,
      assigned_by: input.userId,
      updated_by: input.userId,
      updated_at: now,
      assignment_pending_reason: null,
      delivery_assignment_mode_applied: mode,
      delivery_notify_status: "pending",
      delivery_notify_error: null,
      delivery_notify_message_id: null,
      delivery_notify_idempotency_key: idempotencyKey,
      delivery_notify_attempted_at: null,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId);

  if (reassign) {
    updateQuery = updateQuery.eq("assigned_delivery_worker_id", previousWorkerId!);
  } else {
    updateQuery = updateQuery
      .is("assigned_delivery_worker_id", null)
      .in("status", ["confirmed", "processing"]);
  }

  const { data: updatedRows, error } = await updateQuery.select("id");
  if (error) throw new Error(error.message);
  if (!updatedRows?.length) {
    throw new Error(
      reassign
        ? "Reassignment failed; order may have changed. Refresh and try again."
        : "Assignment failed; order may already be assigned. Refresh and try again.",
    );
  }

  const workerName = String(worker.full_name);
  const workerPhone = String(worker.phone_e164);
  const outcome = reassign ? ("reassigned" as const) : ("assigned" as const);
  const notifyMessage = buildDeliveryWorkerDispatchMessage(
    { ...detail, assignedDeliveryWorkerName: workerName, assignedDeliveryWorkerPhone: workerPhone },
    workerName,
    input.language || detail.preferredLanguage || "ar",
  );

  const { error: auditError } = await client.from("sales_order_delivery_assignments").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    previous_worker_id: previousWorkerId,
    new_worker_id: input.workerId,
    assignment_mode: mode,
    assigned_by: input.userId,
    reassignment_reason: reassign ? input.reassignmentReason!.trim() : null,
    outcome,
  });
  if (auditError) throw new Error(auditError.message);

  const note = reassign
    ? `Reassigned delivery worker to ${workerName} (mode=${mode}). Reason: ${input.reassignmentReason!.trim()}`
    : `Assigned to delivery worker ${workerName} (mode=${mode})`;

  const { error: eventError } = await client.from("sales_order_status_events").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    from_status: fromStatus,
    to_status: "out_for_delivery",
    note,
    changed_by: input.userId,
  });
  if (eventError) throw new Error(eventError.message);

  return { notifyMessage, workerPhone, workerName, idempotencyKey, outcome };
}

/**
 * Persist provider message id before flipping status to `sent`.
 * If the status write fails after Meta accepted the message, retries can
 * reconcile from this receipt instead of sending a duplicate.
 */
export async function recordDeliveryNotifyProviderReceipt(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    idempotencyKey: string;
    messageId: string;
  },
): Promise<void> {
  const messageId = input.messageId.trim();
  if (!messageId) {
    throw new Error("delivery_notify_provider_receipt_missing_message_id");
  }
  const now = new Date().toISOString();
  const { error } = await client
    .from("sales_orders")
    .update({
      delivery_notify_message_id: messageId,
      delivery_notify_attempted_at: now,
      delivery_notify_error: null,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .eq("delivery_notify_idempotency_key", input.idempotencyKey);
  if (error) throw new Error(error.message);
}

export async function reconcileDeliveryNotifyFromReceipt(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    idempotencyKey: string;
    messageId: string;
  },
): Promise<void> {
  await recordDeliveryNotifyResult(client, {
    companyId: input.companyId,
    orderId: input.orderId,
    idempotencyKey: input.idempotencyKey,
    ok: true,
    messageId: input.messageId,
  });
}

export async function recordDeliveryNotifyResult(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    idempotencyKey: string;
    ok: boolean;
    messageId?: string | null;
    error?: string | null;
  },
): Promise<void> {
  const now = new Date().toISOString();
  if (input.ok) {
    const messageId = input.messageId?.trim() || null;
    // Phase 1: durable provider receipt (status may still be pending/failed).
    if (messageId) {
      const { error: receiptError } = await client
        .from("sales_orders")
        .update({
          delivery_notify_message_id: messageId,
          delivery_notify_attempted_at: now,
          delivery_notify_error: null,
        })
        .eq("company_id", input.companyId)
        .eq("id", input.orderId)
        .eq("delivery_notify_idempotency_key", input.idempotencyKey);
      if (receiptError) throw new Error(receiptError.message);
    }
    // Phase 2: mark sent.
    const { error } = await client
      .from("sales_orders")
      .update({
        delivery_notify_status: "sent",
        delivery_notify_message_id: messageId,
        delivery_notify_error: null,
        delivery_notify_attempted_at: now,
      })
      .eq("company_id", input.companyId)
      .eq("id", input.orderId)
      .eq("delivery_notify_idempotency_key", input.idempotencyKey);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await client
    .from("sales_orders")
    .update({
      delivery_notify_status: "failed",
      delivery_notify_error: input.error?.trim() || "WhatsApp notify failed",
      delivery_notify_attempted_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .eq("delivery_notify_idempotency_key", input.idempotencyKey);
  if (error) throw new Error(error.message);
}

/**
 * Retry WhatsApp notify for an assigned order. Skips if the same idempotency key
 * already has status=sent (no duplicate messages).
 */
export async function prepareDeliveryNotifyRetry(
  client: SupabaseClient,
  input: { companyId: string; orderId: string; userId: string; language?: string | null },
): Promise<{
  skipped: boolean;
  reason?: string;
  notifyMessage?: string;
  workerPhone?: string;
  workerName?: string;
  idempotencyKey?: string;
}> {
  await assertCanAssignDelivery(client);
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail) throw new Error("Order not found.");
  if (!detail.assignedDeliveryWorkerId || !detail.assignedDeliveryWorkerPhone) {
    throw new Error("Order has no assigned delivery worker.");
  }
  const idempotencyKey =
    detail.deliveryNotifyIdempotencyKey ||
    buildDeliveryNotifyIdempotencyKey({
      orderId: input.orderId,
      workerId: detail.assignedDeliveryWorkerId,
    });

  // Already marked sent for this assignment key.
  if (
    detail.deliveryNotifyStatus === "sent" &&
    detail.deliveryNotifyIdempotencyKey === idempotencyKey &&
    detail.deliveryNotifyMessageId
  ) {
    return { skipped: true, reason: "Notification already sent for this assignment." };
  }

  // Provider accepted previously (receipt persisted) but status flip failed — reconcile, do not re-send.
  if (
    detail.deliveryNotifyMessageId &&
    detail.deliveryNotifyIdempotencyKey === idempotencyKey &&
    detail.deliveryNotifyStatus !== "sent"
  ) {
    await reconcileDeliveryNotifyFromReceipt(client, {
      companyId: input.companyId,
      orderId: input.orderId,
      idempotencyKey,
      messageId: detail.deliveryNotifyMessageId,
    });
    return {
      skipped: true,
      reason: "Reconciled provider receipt without re-sending WhatsApp.",
      idempotencyKey,
    };
  }

  const now = new Date().toISOString();
  const workerName = detail.assignedDeliveryWorkerName || "worker";
  const notifyMessage = buildDeliveryWorkerDispatchMessage(
    detail,
    workerName,
    input.language || detail.preferredLanguage || "ar",
  );

  const { error } = await client
    .from("sales_orders")
    .update({
      delivery_notify_status: "pending",
      delivery_notify_idempotency_key: idempotencyKey,
      delivery_notify_error: null,
      updated_by: input.userId,
      updated_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId);
  if (error) throw new Error(error.message);

  return {
    skipped: false,
    notifyMessage,
    workerPhone: detail.assignedDeliveryWorkerPhone,
    workerName,
    idempotencyKey,
  };
}

async function pickLoadBalancedWorkerForZone(
  client: SupabaseClient,
  input: { companyId: string; deliveryZoneId: string },
): Promise<string | null> {
  const { data: links, error: linkError } = await client
    .from("company_delivery_worker_zones")
    .select("worker_id, company_delivery_workers!inner(id, is_active)")
    .eq("delivery_zone_id", input.deliveryZoneId);
  if (linkError) throw new Error(linkError.message);

  const eligibleIds = [
    ...new Set(
      (links ?? [])
        .map((row) => {
          const worker = row.company_delivery_workers as
            | { id?: string; is_active?: boolean }
            | { id?: string; is_active?: boolean }[]
            | null;
          const normalized = Array.isArray(worker) ? worker[0] : worker;
          if (!normalized?.id || normalized.is_active === false) return null;
          return String(normalized.id);
        })
        .filter(Boolean) as string[],
    ),
  ];
  if (eligibleIds.length === 0) return null;

  const { data: openOrders, error: openError } = await client
    .from("sales_orders")
    .select("assigned_delivery_worker_id, assigned_at")
    .eq("company_id", input.companyId)
    .in("status", ["out_for_delivery", "processing"])
    .in("assigned_delivery_worker_id", eligibleIds);
  if (openError) throw new Error(openError.message);

  const countByWorker = new Map<string, number>();
  const lastAssignedByWorker = new Map<string, string | null>();
  for (const id of eligibleIds) {
    countByWorker.set(id, 0);
    lastAssignedByWorker.set(id, null);
  }
  for (const row of openOrders ?? []) {
    const wid = row.assigned_delivery_worker_id ? String(row.assigned_delivery_worker_id) : null;
    if (!wid || !countByWorker.has(wid)) continue;
    countByWorker.set(wid, (countByWorker.get(wid) ?? 0) + 1);
    const prev = lastAssignedByWorker.get(wid);
    const at = row.assigned_at ? String(row.assigned_at) : null;
    if (at && (!prev || Date.parse(at) > Date.parse(prev))) {
      lastAssignedByWorker.set(wid, at);
    }
  }

  return pickLeastLoadedDeliveryWorker(
    eligibleIds.map((workerId) => ({
      workerId,
      openAssignedCount: countByWorker.get(workerId) ?? 0,
      lastAssignedAt: lastAssignedByWorker.get(workerId) ?? null,
    })),
  );
}

/**
 * When company delivery_assignment_mode = ai, assign the least-loaded eligible worker.
 * Failures are returned (not thrown) so approval still succeeds; pending reason is stored.
 */
export async function tryAutoAssignDeliveryAfterConfirm(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    userId: string;
    deliveryZoneId: string | null;
    language?: string | null;
  },
): Promise<AutoAssignDeliveryResult> {
  const { data: settings } = await client
    .from("company_order_settings")
    .select("delivery_assignment_mode")
    .eq("company_id", input.companyId)
    .maybeSingle();
  if (settings?.delivery_assignment_mode !== "ai") {
    return { autoAssigned: false };
  }
  if (!input.deliveryZoneId) {
    const reason = "Order has no delivery zone for AI assignment.";
    await markAssignmentPending(client, {
      companyId: input.companyId,
      orderId: input.orderId,
      userId: input.userId,
      reason,
      mode: "ai",
    });
    return { autoAssigned: false, pendingReason: reason, error: reason };
  }

  try {
    const workerId = await pickLoadBalancedWorkerForZone(client, {
      companyId: input.companyId,
      deliveryZoneId: input.deliveryZoneId,
    });
    if (!workerId) {
      const reason = "No active delivery worker for this zone.";
      await markAssignmentPending(client, {
        companyId: input.companyId,
        orderId: input.orderId,
        userId: input.userId,
        reason,
        mode: "ai",
      });
      return { autoAssigned: false, pendingReason: reason, error: reason };
    }

    const assignResult = await assignSalesOrderDelivery(client, {
      companyId: input.companyId,
      orderId: input.orderId,
      userId: input.userId,
      workerId,
      mode: "ai",
      // Approver already authorized the confirmation path; avoid double-blocking auto path.
      skipPermissionCheck: true,
      language: input.language,
    });
    return { autoAssigned: true, assignResult };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await markAssignmentPending(client, {
      companyId: input.companyId,
      orderId: input.orderId,
      userId: input.userId,
      reason,
      mode: "ai",
    });
    return { autoAssigned: false, pendingReason: reason, error: reason };
  }
}

async function assertCanApproveCancellation(client: SupabaseClient): Promise<void> {
  const { data: isSuper, error: superError } = await client.rpc("is_super_admin");
  if (superError) throw new Error(superError.message);
  if (isSuper === true) return;
  const { data: allowed, error } = await client.rpc("user_has_permission", {
    p_code: "orders.approve_cancellation",
  });
  if (error) throw new Error(error.message);
  if (allowed !== true) {
    throw new Error("Missing permission: orders.approve_cancellation");
  }
}

export function buildCancellationWorkerMessage(detail: SalesOrderDetail): string {
  return buildCancelWorkerMsg({
    orderNumber: detail.orderNumber,
    customerName: detail.customerName,
    cancellationReason: detail.cancellationReason,
    language: detail.preferredLanguage || "en",
  });
}

export async function recordCancellationNotifyResult(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    idempotencyKey: string;
    ok: boolean;
    messageId?: string | null;
    error?: string | null;
  },
): Promise<void> {
  const now = new Date().toISOString();
  if (input.ok) {
    const { error } = await client
      .from("sales_orders")
      .update({
        cancellation_notify_status: "sent",
        cancellation_notify_message_id: input.messageId?.trim() || null,
        cancellation_notify_error: null,
        cancellation_notify_attempted_at: now,
      })
      .eq("company_id", input.companyId)
      .eq("id", input.orderId)
      .eq("cancellation_notify_idempotency_key", input.idempotencyKey);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await client
    .from("sales_orders")
    .update({
      cancellation_notify_status: "failed",
      cancellation_notify_error: input.error?.trim() || "WhatsApp notify failed",
      cancellation_notify_attempted_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .eq("cancellation_notify_idempotency_key", input.idempotencyKey);
  if (error) throw new Error(error.message);
}

export type DecideCancellationRequestResult = {
  cancelled: boolean;
  notifyMessage?: string;
  workerPhone?: string | null;
  idempotencyKey?: string | null;
  customerNotifyStatus?: string;
  customerMessage?: string | null;
};

async function notifyStaffCancellationDecision(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    orderNumber: string;
    userId: string;
    kind: "request_approved" | "request_rejected";
    detail: string;
  },
): Promise<void> {
  try {
    const recipients = new Set<string>([input.userId]);
    const { data: profiles } = await client
      .from("profiles")
      .select("id")
      .eq("company_id", input.companyId)
      .limit(5);
    for (const p of profiles ?? []) recipients.add(String(p.id));
    for (const userId of [...recipients].slice(0, 5)) {
      await insertIdempotentCancellationNotification(
        client,
        buildCancellationNotificationRow({
          companyId: input.companyId,
          userId,
          kind: input.kind,
          detail: input.detail,
          idempotencyKey: `order-cancel-${input.kind}:${input.orderId}:${userId}`,
          orderId: input.orderId,
          orderNumber: input.orderNumber,
        }),
      );
    }
  } catch {
    /* non-blocking */
  }
}

/**
 * Customer proactive notify: safe path is next AI turn (tool surfaces decision).
 * Records skipped/dry_run on the request; never rolls back the employee decision.
 * Does not send real WhatsApp without explicit outbound opt-in (handled by callers).
 */
async function recordCustomerDecisionNotifySkipped(
  client: SupabaseClient,
  input: {
    companyId: string;
    requestId: string;
    orderId: string;
    decision: "approved" | "rejected";
  },
): Promise<{ status: "skipped" | "dry_run"; message: string }> {
  const idem = `order-cancel-customer-${input.decision}:${input.requestId}`;
  const message =
    input.decision === "approved"
      ? `Your cancellation for order ${input.orderId} was approved. The order is now cancelled. This does not automatically process a refund.`
      : `Your cancellation request for order ${input.orderId} was not approved. The order remains active.`;
  const now = new Date().toISOString();
  await client
    .from("sales_order_cancellation_requests")
    .update({
      customer_notify_status: "skipped",
      customer_notify_idempotency_key: idem,
      customer_notify_error:
        "Proactive customer WhatsApp not sent: awaiting verified channel consent / next AI turn.",
      customer_notify_attempted_at: now,
      updated_at: now,
    })
    .eq("id", input.requestId)
    .eq("company_id", input.companyId);
  return { status: "skipped", message };
}

export async function approveCancellationRequest(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    requestId: string;
    userId: string;
    decisionReason?: string;
  },
): Promise<DecideCancellationRequestResult> {
  await assertCanApproveCancellation(client);
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail) throw new Error("Order not found.");
  const pending = detail.pendingCancellationRequest;
  if (!pending || pending.id !== input.requestId || pending.status !== "pending") {
    throw new Error("No pending cancellation request for this order.");
  }
  if (!["processing", "out_for_delivery", "confirmed", "pending_approval"].includes(detail.status)) {
    throw new Error(`Order status ${detail.status} cannot be cancelled from this request.`);
  }
  const fromStatus = detail.status;
  const now = new Date().toISOString();
  const notifyKey = detail.assignedDeliveryWorkerId
    ? `order-cancel:${input.orderId}:${detail.assignedDeliveryWorkerId}`
    : null;

  const { data: updated, error } = await client
    .from("sales_orders")
    .update({
      status: "cancelled",
      cancelled_at: now,
      cancellation_source: "customer",
      cancellation_reason: pending.reason,
      cancelled_from_status: fromStatus,
      updated_by: input.userId,
      updated_at: now,
      cancellation_notify_status: detail.assignedDeliveryWorkerId ? "pending" : "skipped",
      cancellation_notify_idempotency_key: notifyKey,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .eq("status", fromStatus)
    .select("id");
  if (error) throw new Error(error.message);
  if (!updated?.length) throw new Error("Order status changed; refresh and try again.");

  const { data: reqUpdated, error: reqError } = await client
    .from("sales_order_cancellation_requests")
    .update({
      status: "approved",
      decided_at: now,
      decided_by: input.userId,
      decision_reason: input.decisionReason?.trim() || null,
      updated_at: now,
    })
    .eq("id", input.requestId)
    .eq("company_id", input.companyId)
    .eq("status", "pending")
    .select("id");
  if (reqError) throw new Error(reqError.message);
  if (!reqUpdated?.length) {
    throw new Error("Cancellation request was already decided by another employee.");
  }

  await client.from("sales_order_status_events").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    from_status: fromStatus,
    to_status: "cancelled",
    note: input.decisionReason?.trim()
      ? `Customer cancellation approved. ${input.decisionReason.trim()}`
      : "Customer cancellation approved by employee",
    changed_by: input.userId,
  });

  await notifyStaffCancellationDecision(client, {
    companyId: input.companyId,
    orderId: input.orderId,
    orderNumber: detail.orderNumber,
    userId: input.userId,
    kind: "request_approved",
    detail: `Order ${detail.orderNumber} cancellation approved. Previous status: ${fromStatus}.`,
  });

  const customerNotify = await recordCustomerDecisionNotifySkipped(client, {
    companyId: input.companyId,
    requestId: input.requestId,
    orderId: detail.orderNumber,
    decision: "approved",
  });

  const refreshed = await getSalesOrderDetail(client, input.companyId, input.orderId);
  return {
    cancelled: true,
    notifyMessage: refreshed ? buildCancellationWorkerMessage(refreshed) : undefined,
    workerPhone: refreshed?.assignedDeliveryWorkerPhone ?? null,
    idempotencyKey: notifyKey,
    customerNotifyStatus: customerNotify.status,
    customerMessage: customerNotify.message,
  };
}

export async function rejectCancellationRequest(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    requestId: string;
    userId: string;
    decisionReason?: string;
  },
): Promise<{ customerNotifyStatus: string; customerMessage: string }> {
  await assertCanApproveCancellation(client);
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail?.pendingCancellationRequest) {
    throw new Error("No pending cancellation request for this order.");
  }
  if (detail.pendingCancellationRequest.id !== input.requestId) {
    throw new Error("Cancellation request mismatch.");
  }
  if (detail.pendingCancellationRequest.status !== "pending") {
    throw new Error("Cancellation request was already decided.");
  }
  const now = new Date().toISOString();
  const { data: reqUpdated, error } = await client
    .from("sales_order_cancellation_requests")
    .update({
      status: "rejected",
      decided_at: now,
      decided_by: input.userId,
      decision_reason: input.decisionReason?.trim() || null,
      updated_at: now,
    })
    .eq("id", input.requestId)
    .eq("company_id", input.companyId)
    .eq("status", "pending")
    .select("id");
  if (error) throw new Error(error.message);
  if (!reqUpdated?.length) {
    throw new Error("Cancellation request was already decided by another employee.");
  }

  await client.from("sales_order_status_events").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    from_status: detail.status,
    to_status: detail.status,
    note: input.decisionReason?.trim()
      ? `Customer cancellation rejected. ${input.decisionReason.trim()}`
      : "Customer cancellation request rejected by employee",
    changed_by: input.userId,
  });

  await notifyStaffCancellationDecision(client, {
    companyId: input.companyId,
    orderId: input.orderId,
    orderNumber: detail.orderNumber,
    userId: input.userId,
    kind: "request_rejected",
    detail: `Order ${detail.orderNumber} cancellation rejected. Order remains ${detail.status}.${
      input.decisionReason?.trim() ? ` Reason: ${input.decisionReason.trim()}` : ""
    }`,
  });

  const customerNotify = await recordCustomerDecisionNotifySkipped(client, {
    companyId: input.companyId,
    requestId: input.requestId,
    orderId: detail.orderNumber,
    decision: "rejected",
  });
  return {
    customerNotifyStatus: customerNotify.status,
    customerMessage: customerNotify.message,
  };
}

export type PartialCancelItemInput = {
  itemId: string;
  /** Absolute remaining quantity; 0 removes the line. */
  remainingQuantity: number;
};

export type PartialCancelSalesOrderResult = {
  detail: SalesOrderDetail;
  removedSummary: string;
  fullyCancelled: boolean;
  previousTotal: number;
  newTotal: number;
};

/**
 * Partial item cancel: reduce/remove lines, recalc totals.
 * Same status gates as full cancel (direct on pending_approval/confirmed).
 * If no items remain → full cancel.
 */
export async function partialCancelSalesOrderItems(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    userId: string;
    items: PartialCancelItemInput[];
    reason?: string;
  },
): Promise<PartialCancelSalesOrderResult> {
  const detail = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!detail) throw new Error("Order not found.");
  if (!["pending_approval", "confirmed"].includes(detail.status)) {
    throw new Error(
      `Partial item cancel is only allowed while pending_approval or confirmed (current: ${detail.status}). Use a cancellation request for later statuses.`,
    );
  }
  if (!input.items.length) throw new Error("No items specified for partial cancel.");

  const byId = new Map(detail.items.map((i) => [i.id, i]));
  const removedBits: string[] = [];
  let nextItems = detail.items.map((i) => ({ ...i }));

  for (const change of input.items) {
    const current = byId.get(change.itemId);
    if (!current) throw new Error(`Item ${change.itemId} not found on this order.`);
    const remaining = Math.max(0, Math.floor(Number(change.remainingQuantity)));
    if (remaining >= current.quantity) {
      throw new Error(
        `remainingQuantity must be less than current quantity for ${current.productName}.`,
      );
    }
    const removedQty = current.quantity - remaining;
    removedBits.push(`${current.productName} ×${removedQty}`);
    if (remaining === 0) {
      nextItems = nextItems.filter((i) => i.id !== change.itemId);
    } else {
      nextItems = nextItems.map((i) =>
        i.id === change.itemId
          ? {
              ...i,
              quantity: remaining,
              lineTotal: Number((remaining * i.unitPrice).toFixed(2)),
            }
          : i,
      );
    }
  }

  const previousTotal = detail.totalAmount;
  const now = new Date().toISOString();
  const removedSummary = removedBits.join(", ");

  if (nextItems.length === 0) {
    const { data: updated, error } = await client
      .from("sales_orders")
      .update({
        status: "cancelled",
        cancelled_at: now,
        cancellation_source: "employee",
        cancellation_reason: input.reason?.trim() || `Partial cancel removed all items: ${removedSummary}`,
        cancelled_from_status: detail.status,
        subtotal: 0,
        total_amount: 0,
        updated_by: input.userId,
        updated_at: now,
      })
      .eq("company_id", input.companyId)
      .eq("id", input.orderId)
      .eq("status", detail.status)
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated?.length) throw new Error("Order status changed; refresh and try again.");

    await client.from("sales_order_items").delete().eq("order_id", input.orderId);

    await client.from("sales_order_status_events").insert({
      company_id: input.companyId,
      order_id: input.orderId,
      from_status: detail.status,
      to_status: "cancelled",
      note: `All items cancelled (${removedSummary}).`,
      changed_by: input.userId,
    });

    const next = await getSalesOrderDetail(client, input.companyId, input.orderId);
    if (!next) throw new Error("Order not found after partial cancel.");
    return {
      detail: next,
      removedSummary,
      fullyCancelled: true,
      previousTotal,
      newTotal: 0,
    };
  }

  const subtotal = Number(
    nextItems.reduce((sum, i) => sum + i.lineTotal, 0).toFixed(2),
  );
  const totalAmount = Number((subtotal + detail.deliveryFee).toFixed(2));

  for (const change of input.items) {
    const remaining = Math.max(0, Math.floor(Number(change.remainingQuantity)));
    if (remaining === 0) {
      const { error } = await client
        .from("sales_order_items")
        .delete()
        .eq("id", change.itemId)
        .eq("order_id", input.orderId);
      if (error) throw new Error(error.message);
    } else {
      const item = nextItems.find((i) => i.id === change.itemId);
      if (!item) continue;
      const { error } = await client
        .from("sales_order_items")
        .update({
          quantity: item.quantity,
          line_total: item.lineTotal,
        })
        .eq("id", change.itemId)
        .eq("order_id", input.orderId);
      if (error) throw new Error(error.message);
    }
  }

  const { data: updated, error } = await client
    .from("sales_orders")
    .update({
      subtotal,
      total_amount: totalAmount,
      updated_by: input.userId,
      updated_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .eq("status", detail.status)
    .select("id");
  if (error) throw new Error(error.message);
  if (!updated?.length) throw new Error("Order changed; refresh and try again.");

  await client.from("sales_order_status_events").insert({
    company_id: input.companyId,
    order_id: input.orderId,
    from_status: detail.status,
    to_status: detail.status,
    note: `Partial cancel: ${removedSummary}. New total ${totalAmount} ${detail.currency}.${
      input.reason?.trim() ? ` Reason: ${input.reason.trim()}` : ""
    }`,
    changed_by: input.userId,
  });

  const next = await getSalesOrderDetail(client, input.companyId, input.orderId);
  if (!next) throw new Error("Order not found after partial cancel.");
  return {
    detail: next,
    removedSummary,
    fullyCancelled: false,
    previousTotal,
    newTotal: totalAmount,
  };
}
