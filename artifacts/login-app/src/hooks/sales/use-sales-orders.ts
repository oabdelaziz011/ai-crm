import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import {
  assignSalesOrderDelivery,
  approveSalesOrder,
  getSalesOrderDetail,
  listCustomerSalesOrderHistory,
  listSalesOrdersPage,
  normalizeSalesOrdersFilters,
  partialCancelSalesOrderItems,
  prepareDeliveryNotifyRetry,
  recordDeliveryNotifyProviderReceipt,
  recordDeliveryNotifyResult,
  reconcileDeliveryNotifyFromReceipt,
  rejectSalesOrder,
  updateSalesOrderLifecycleStatus,
  type PartialCancelItemInput,
} from "@/lib/sales-orders/sales-orders-query";
import { notifyCustomerOrderStatusOnWhatsApp } from "@/lib/sales-orders/sales-order-customer-status-notify";
import i18n from "@/i18n";
import { buildPartialCancelCustomerMessageLocalized } from "@/lib/sales-orders/sales-order-whatsapp-copy";
import { sendWhatsAppPurposeMessage, sendWhatsAppTextMessage } from "@/lib/notifications/providers/whatsapp/services/whatsapp-api-client";
import type { SalesOrdersListFilters } from "@/lib/sales-orders/sales-order-types";
import {
  allowCompanyOutboundPace,
  COMPANY_OUTBOUND_MIN_GAP_MS,
  type CompanyOutboundPaceState,
} from "@workspace/channel-platform";

const deliveryNotifyPaceByCompany = new Map<string, CompanyOutboundPaceState>();

async function waitForCompanyDeliveryPace(companyId: string): Promise<void> {
  let state = deliveryNotifyPaceByCompany.get(companyId) ?? { lastSentAtMs: 0 };
  let gate = allowCompanyOutboundPace({
    state,
    minGapMs: COMPANY_OUTBOUND_MIN_GAP_MS,
  });
  if (!gate.allowed && gate.waitMs > 0) {
    await new Promise((r) => setTimeout(r, Math.min(gate.waitMs, 120_000)));
    state = deliveryNotifyPaceByCompany.get(companyId) ?? state;
    gate = allowCompanyOutboundPace({
      state,
      minGapMs: COMPANY_OUTBOUND_MIN_GAP_MS,
    });
  }
  if (gate.allowed) {
    deliveryNotifyPaceByCompany.set(companyId, gate.nextState);
  }
}

async function dispatchCustomerStatusWhatsApp(input: {
  companyId: string;
  orderId: string;
  status: string;
  dryRun?: boolean;
}) {
  const detail = await getSalesOrderDetail(supabase, input.companyId, input.orderId);
  if (!detail) {
    return { customerNotifyOutcome: "skipped" as const, customerNotifyReason: "order_not_found" };
  }
  const idempotencyKey = `customer-status:${input.orderId}:${input.status}`;
  const result = await notifyCustomerOrderStatusOnWhatsApp({
    client: supabase,
    companyId: input.companyId,
    orderId: input.orderId,
    orderNumber: detail.orderNumber,
    status: input.status,
    conversationId: detail.conversationId,
    customerPhone: detail.customerPhone,
    customerName: detail.customerName,
    language: detail.preferredLanguage,
    idempotencyKey,
    dryRun: input.dryRun === true,
  });
  return {
    customerNotifyOutcome: result.outcome,
    customerNotifyReason: result.reason,
    customerNotifyMessageId: result.messageId,
  };
}

export const SALES_ORDERS_LIST_KEY = ["sales", "orders", "list"] as const;
export const SALES_ORDER_DETAIL_KEY = ["sales", "orders", "detail"] as const;
export const CUSTOMER_SALES_ORDERS_KEY = ["sales", "orders", "customer"] as const;

export function salesOrdersListKey(companyId: string | null, filters: SalesOrdersListFilters) {
  return [...SALES_ORDERS_LIST_KEY, companyId, filters] as const;
}

export function salesOrderDetailKey(companyId: string | null, orderId: string | null) {
  return [...SALES_ORDER_DETAIL_KEY, companyId, orderId] as const;
}

export function useSalesOrdersList(
  companyId: string | null,
  filtersInput: Partial<SalesOrdersListFilters>,
) {
  const filters = normalizeSalesOrdersFilters(filtersInput);
  return useQuery({
    queryKey: salesOrdersListKey(companyId, filters),
    enabled: Boolean(companyId),
    queryFn: async () => {
      if (!companyId) throw new Error("Company required");
      return listSalesOrdersPage(supabase, companyId, filters);
    },
  });
}

export function useSalesOrderDetail(companyId: string | null, orderId: string | null) {
  return useQuery({
    queryKey: salesOrderDetailKey(companyId, orderId),
    enabled: Boolean(companyId && orderId),
    queryFn: async () => {
      if (!companyId || !orderId) return null;
      return getSalesOrderDetail(supabase, companyId, orderId);
    },
  });
}

export function customerSalesOrdersKey(companyId: string | null, customerId: string | null) {
  return [...CUSTOMER_SALES_ORDERS_KEY, companyId, customerId] as const;
}

export function useCustomerSalesOrderHistory(
  companyId: string | null,
  customerId: string | null,
) {
  return useQuery({
    queryKey: customerSalesOrdersKey(companyId, customerId),
    enabled: Boolean(companyId && customerId),
    queryFn: async () => {
      if (!companyId || !customerId) {
        return {
          totalOrders: 0,
          totalValue: 0,
          currency: "EGP",
          firstOrderAt: null,
          lastOrderAt: null,
          orders: [],
        };
      }
      return listCustomerSalesOrderHistory(supabase, companyId, customerId);
    },
  });
}

async function dispatchWorkerWhatsApp(input: {
  companyId: string;
  orderId: string;
  workerPhone: string;
  notifyMessage: string;
  idempotencyKey: string;
  /** When true, skip live WhatsApp (local verification). */
  dryRun?: boolean;
  dryRunFail?: boolean;
}) {
  try {
    const { data: orderSettings } = await supabase
      .from("company_order_settings")
      .select("status_notify_audience")
      .eq("company_id", input.companyId)
      .maybeSingle();
    if (orderSettings?.status_notify_audience === "customer") {
      return { notifyOk: true as const, notifyError: null, messageId: null };
    }
  } catch {
    // Missing settings keep the current both-recipient behavior.
  }

  if (input.dryRun) {
    if (input.dryRunFail) {
      await recordDeliveryNotifyResult(supabase, {
        companyId: input.companyId,
        orderId: input.orderId,
        idempotencyKey: input.idempotencyKey,
        ok: false,
        error: "DRY_RUN_FORCED_FAILURE",
      });
      return { notifyOk: false as const, notifyError: "DRY_RUN_FORCED_FAILURE", messageId: null };
    }
    const messageId = `dry-run-${Date.now()}`;
    await recordDeliveryNotifyResult(supabase, {
      companyId: input.companyId,
      orderId: input.orderId,
      idempotencyKey: input.idempotencyKey,
      ok: true,
      messageId,
    });
    return { notifyOk: true as const, notifyError: null, messageId };
  }

  try {
    await waitForCompanyDeliveryPace(input.companyId);
    const detail = await getSalesOrderDetail(supabase, input.companyId, input.orderId);
    // Reconcile prior Meta accept that never flipped status to sent — never send again.
    if (
      detail?.deliveryNotifyMessageId &&
      detail.deliveryNotifyIdempotencyKey === input.idempotencyKey &&
      detail.deliveryNotifyStatus !== "sent"
    ) {
      await reconcileDeliveryNotifyFromReceipt(supabase, {
        companyId: input.companyId,
        orderId: input.orderId,
        idempotencyKey: input.idempotencyKey,
        messageId: detail.deliveryNotifyMessageId,
      });
      return {
        notifyOk: true as const,
        notifyError: null,
        messageId: detail.deliveryNotifyMessageId,
      };
    }
    if (
      detail?.deliveryNotifyStatus === "sent" &&
      detail.deliveryNotifyIdempotencyKey === input.idempotencyKey &&
      detail.deliveryNotifyMessageId
    ) {
      return {
        notifyOk: true as const,
        notifyError: null,
        messageId: detail.deliveryNotifyMessageId,
      };
    }

    const address = [
      detail?.deliveryGovernorate,
      detail?.deliveryCityArea,
      detail?.deliveryAddress,
    ]
      .filter(Boolean)
      .join(" · ");
    let messageId = "";
    // Prefer localized line-oriented freeform (Evolution / open session); fall back to Meta purpose template.
    try {
      const freeform = await sendWhatsAppTextMessage(
        input.companyId,
        input.workerPhone,
        input.notifyMessage,
      );
      messageId =
        freeform && typeof freeform === "object" && "messageId" in freeform
          ? String((freeform as { messageId?: string }).messageId ?? "")
          : "";
    } catch {
      const result = await sendWhatsAppPurposeMessage(
        input.companyId,
        input.workerPhone,
        "delivery_worker_dispatch",
        {
          orderNumber: detail?.orderNumber ?? input.orderId,
          customerName: detail?.customerName ?? "customer",
          deliveryAddress: address || "—",
          customerPhone: detail?.customerPhone ?? "—",
          totalAmount: detail
            ? `${detail.totalAmount} ${detail.currency}`
            : input.notifyMessage.slice(0, 60),
        },
        detail?.preferredLanguage || undefined,
      );
      messageId =
        result && typeof result === "object" && "messageId" in result
          ? String((result as { messageId?: string }).messageId ?? "")
          : "";
    }
    try {
      if (messageId) {
        // Durable receipt first — survives a later status-update failure.
        await recordDeliveryNotifyProviderReceipt(supabase, {
          companyId: input.companyId,
          orderId: input.orderId,
          idempotencyKey: input.idempotencyKey,
          messageId,
        });
      }
      await recordDeliveryNotifyResult(supabase, {
        companyId: input.companyId,
        orderId: input.orderId,
        idempotencyKey: input.idempotencyKey,
        ok: true,
        messageId: messageId || null,
      });
      return { notifyOk: true as const, notifyError: null, messageId: messageId || null };
    } catch (persistError) {
      // Provider already accepted — never mark as provider failure; keep receipt for reconcile.
      if (messageId) {
        try {
          await recordDeliveryNotifyProviderReceipt(supabase, {
            companyId: input.companyId,
            orderId: input.orderId,
            idempotencyKey: input.idempotencyKey,
            messageId,
          });
        } catch {
          /* best-effort */
        }
        return {
          notifyOk: true as const,
          notifyError:
            persistError instanceof Error ? persistError.message : String(persistError),
          messageId,
        };
      }
      throw persistError;
    }
  } catch (error) {
    const notifyError = error instanceof Error ? error.message : String(error);
    await recordDeliveryNotifyResult(supabase, {
      companyId: input.companyId,
      orderId: input.orderId,
      idempotencyKey: input.idempotencyKey,
      ok: false,
      error: notifyError,
    });
    return { notifyOk: false as const, notifyError, messageId: null };
  }
}

export function useSalesOrderApprovalActions(companyId: string | null) {
  const queryClient = useQueryClient();
  const invalidate = async (orderId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: SALES_ORDERS_LIST_KEY }),
      queryClient.invalidateQueries({ queryKey: salesOrderDetailKey(companyId, orderId) }),
      queryClient.invalidateQueries({ queryKey: CUSTOMER_SALES_ORDERS_KEY }),
    ]);
  };

  const approve = useMutation({
    mutationFn: async (input: {
      orderId: string;
      userId: string;
      note?: string;
      dryRunNotify?: boolean;
    }) => {
      if (!companyId) throw new Error("Company required");
      const result = await approveSalesOrder(supabase, { companyId, ...input, language: i18n.language });
      const customerNotify = await dispatchCustomerStatusWhatsApp({
        companyId,
        orderId: input.orderId,
        status: "confirmed",
        dryRun: input.dryRunNotify === true,
      });
      if (result.autoAssigned && result.assignResult) {
        const notify = await dispatchWorkerWhatsApp({
          companyId,
          orderId: input.orderId,
          workerPhone: result.assignResult.workerPhone,
          notifyMessage: result.assignResult.notifyMessage,
          idempotencyKey: result.assignResult.idempotencyKey,
          dryRun: input.dryRunNotify === true,
        });
        return { ...result, ...notify, ...customerNotify };
      }
      return {
        ...result,
        notifyOk: false as const,
        notifyError: null,
        messageId: null,
        ...customerNotify,
      };
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  const reject = useMutation({
    mutationFn: async (input: {
      orderId: string;
      userId: string;
      note?: string;
      dryRunNotify?: boolean;
    }) => {
      if (!companyId) throw new Error("Company required");
      await rejectSalesOrder(supabase, { companyId, ...input });
      const customerNotify = await dispatchCustomerStatusWhatsApp({
        companyId,
        orderId: input.orderId,
        status: "cancelled",
        dryRun: input.dryRunNotify === true,
      });
      return customerNotify;
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  const assignDelivery = useMutation({
    mutationFn: async (input: {
      orderId: string;
      userId: string;
      workerId: string;
      reassign?: boolean;
      reassignmentReason?: string;
      dryRunNotify?: boolean;
      dryRunFail?: boolean;
    }) => {
      if (!companyId) throw new Error("Company required");
      const assigned = await assignSalesOrderDelivery(supabase, {
        companyId,
        orderId: input.orderId,
        userId: input.userId,
        workerId: input.workerId,
        mode: "manual",
        reassign: input.reassign === true,
        reassignmentReason: input.reassignmentReason,
        language: i18n.language,
      });
      const notify = await dispatchWorkerWhatsApp({
        companyId,
        orderId: input.orderId,
        workerPhone: assigned.workerPhone,
        notifyMessage: assigned.notifyMessage,
        idempotencyKey: assigned.idempotencyKey,
        dryRun: input.dryRunNotify === true,
        dryRunFail: input.dryRunFail === true,
      });
      const customerNotify = await dispatchCustomerStatusWhatsApp({
        companyId,
        orderId: input.orderId,
        status: "out_for_delivery",
        dryRun: input.dryRunNotify === true,
      });
      return { ...assigned, ...notify, ...customerNotify };
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  const updateLifecycleStatus = useMutation({
    mutationFn: async (input: {
      orderId: string;
      userId: string;
      toStatus: "processing" | "out_for_delivery" | "delivered";
      note?: string;
      dryRunNotify?: boolean;
    }) => {
      if (!companyId) throw new Error("Company required");
      const detail = await updateSalesOrderLifecycleStatus(supabase, {
        companyId,
        orderId: input.orderId,
        userId: input.userId,
        toStatus: input.toStatus,
        note: input.note,
      });
      const customerNotify = await dispatchCustomerStatusWhatsApp({
        companyId,
        orderId: input.orderId,
        status: input.toStatus,
        dryRun: input.dryRunNotify === true,
      });
      return { detail, ...customerNotify };
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  const retryDeliveryNotify = useMutation({
    mutationFn: async (input: {
      orderId: string;
      userId: string;
      dryRunNotify?: boolean;
      dryRunFail?: boolean;
    }) => {
      if (!companyId) throw new Error("Company required");
      const prepared = await prepareDeliveryNotifyRetry(supabase, {
        companyId,
        orderId: input.orderId,
        userId: input.userId,
        language: i18n.language,
      });
      if (prepared.skipped) {
        return { skipped: true as const, reason: prepared.reason ?? null };
      }
      const notify = await dispatchWorkerWhatsApp({
        companyId,
        orderId: input.orderId,
        workerPhone: prepared.workerPhone!,
        notifyMessage: prepared.notifyMessage!,
        idempotencyKey: prepared.idempotencyKey!,
        dryRun: input.dryRunNotify === true,
        dryRunFail: input.dryRunFail === true,
      });
      return { skipped: false as const, ...notify };
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  const approveCancellation = useMutation({
    mutationFn: async (input: {
      orderId: string;
      requestId: string;
      userId: string;
      decisionReason?: string;
      dryRunNotify?: boolean;
    }) => {
      if (!companyId) throw new Error("Company required");
      const { approveCancellationRequest, recordCancellationNotifyResult } = await import(
        "@/lib/sales-orders/sales-orders-query"
      );
      const result = await approveCancellationRequest(supabase, { companyId, ...input });
      if (result.cancelled && result.workerPhone && result.notifyMessage && result.idempotencyKey) {
        if (input.dryRunNotify === true) {
          const messageId = `dry-run-cancel-${Date.now()}`;
          await recordCancellationNotifyResult(supabase, {
            companyId,
            orderId: input.orderId,
            idempotencyKey: result.idempotencyKey,
            ok: true,
            messageId,
          });
          return { ...result, notifyOk: true as const, notifyError: null, messageId };
        }
        try {
          const detail = await getSalesOrderDetail(supabase, companyId, input.orderId);
          const wa = await sendWhatsAppPurposeMessage(
            companyId,
            result.workerPhone,
            "delivery_worker_cancellation",
            {
              orderNumber: detail?.orderNumber ?? input.orderId,
              customerName: detail?.customerName ?? "customer",
            },
            detail?.preferredLanguage || undefined,
          );
          const messageId =
            wa && typeof wa === "object" && "messageId" in wa
              ? String((wa as { messageId?: string }).messageId ?? "")
              : "";
          await recordCancellationNotifyResult(supabase, {
            companyId,
            orderId: input.orderId,
            idempotencyKey: result.idempotencyKey,
            ok: true,
            messageId: messageId || null,
          });
          return { ...result, notifyOk: true as const, notifyError: null, messageId: messageId || null };
        } catch (error) {
          const notifyError = error instanceof Error ? error.message : String(error);
          await recordCancellationNotifyResult(supabase, {
            companyId,
            orderId: input.orderId,
            idempotencyKey: result.idempotencyKey,
            ok: false,
            error: notifyError,
          });
          return { ...result, notifyOk: false as const, notifyError, messageId: null };
        }
      }
      return { ...result, notifyOk: false as const, notifyError: null, messageId: null };
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  const rejectCancellation = useMutation({
    mutationFn: async (input: {
      orderId: string;
      requestId: string;
      userId: string;
      decisionReason?: string;
    }) => {
      if (!companyId) throw new Error("Company required");
      const { rejectCancellationRequest } = await import("@/lib/sales-orders/sales-orders-query");
      await rejectCancellationRequest(supabase, { companyId, ...input });
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  const partialCancelItems = useMutation({
    mutationFn: async (input: {
      orderId: string;
      userId: string;
      items: PartialCancelItemInput[];
      reason?: string;
      dryRunNotify?: boolean;
    }) => {
      if (!companyId) throw new Error("Company required");
      const result = await partialCancelSalesOrderItems(supabase, {
        companyId,
        orderId: input.orderId,
        userId: input.userId,
        items: input.items,
        reason: input.reason,
      });
      const message = buildPartialCancelCustomerMessageLocalized({
        orderNumber: result.detail.orderNumber,
        customerName: result.detail.customerName,
        removedItemsSummary: result.removedSummary,
        newTotalAmount: result.newTotal,
        currency: result.detail.currency,
        language: result.detail.preferredLanguage,
        fullyCancelled: result.fullyCancelled,
      });
      let customerNotifyOutcome: "sent" | "skipped" | "failed" | "already_sent" = "skipped";
      let customerNotifyReason = "not_attempted";
      if (input.dryRunNotify === true) {
        customerNotifyOutcome = "sent";
        customerNotifyReason = "dry_run";
      } else if (result.detail.customerPhone) {
        try {
          if (result.fullyCancelled) {
            const notify = await dispatchCustomerStatusWhatsApp({
              companyId,
              orderId: input.orderId,
              status: "cancelled",
            });
            customerNotifyOutcome = notify.customerNotifyOutcome;
            customerNotifyReason = notify.customerNotifyReason;
          } else {
            await sendWhatsAppTextMessage(
              companyId,
              result.detail.customerPhone,
              message,
            );
            customerNotifyOutcome = "sent";
            customerNotifyReason = "partial_cancel_freeform";
          }
        } catch (error) {
          customerNotifyOutcome = "failed";
          customerNotifyReason = error instanceof Error ? error.message : String(error);
        }
      } else {
        customerNotifyReason = "no_customer_phone";
      }
      return { ...result, customerNotifyOutcome, customerNotifyReason, customerMessage: message };
    },
    onSuccess: async (_data, variables) => {
      await invalidate(variables.orderId);
    },
  });

  return {
    approve,
    reject,
    assignDelivery,
    updateLifecycleStatus,
    retryDeliveryNotify,
    approveCancellation,
    rejectCancellation,
    partialCancelItems,
  };
}
