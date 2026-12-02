/**
 * Human approval = purchase confirmation boundary for Sales Orders.
 * Creates/reuses CRM Customer, links originating Lead only, confirms order via RPC.
 * Resumable / idempotent: retries reconcile without duplicate customers or conversion history.
 *
 * Authorization:
 * - orders.approve (app preflight + sales_order_approve_purchase_atomic)
 * - leads.convert when order has lead_id (app preflight + lead_conversion_try_claim)
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseSalesOrderPorts } from "@workspace/ai-tool-router";
import { LEAD_PERMISSIONS } from "@workspace/lead-platform";
import { createSupabaseCustomerServicePort } from "@/lib/crm/supabase-customer-service-adapter";
import { createLoginAppLeadPlatformServices } from "@/lib/lead-platform/lead-platform-factory";
import type { SalesOrderDetail } from "./sales-order-types";

export type ApproveSalesOrderPurchaseCoreResult = {
  customerId: string;
  leadId: string | null;
  alreadyApproved: boolean;
  leadLinked: boolean;
};

export type ConfirmPurchaseLeadSnapshot = {
  id: string;
  customerId: string | null;
  lifecycleStatus: string | null;
};

export type ConfirmPurchaseDeps = {
  assertCanApprovePurchase: (companyId: string) => Promise<void>;
  assertCanConvertLead: (companyId: string) => Promise<void>;
  upsertCustomerByPhone: (input: {
    companyId: string;
    userId: string;
    conversationId: string;
    name: string;
    phone: string;
    email: string | null;
    preferredLanguage: string | null;
    secondaryPhone: string | null;
    deliveryAddress: string | null;
    deliveryGovernorate: string | null;
    deliveryCityArea: string | null;
    deliveryLat: number | null;
    deliveryLng: number | null;
    deliveryLocationUrl: string | null;
  }) => Promise<{ customerId: string }>;
  loadLead: (input: {
    companyId: string;
    leadId: string;
  }) => Promise<ConfirmPurchaseLeadSnapshot | null>;
  preLinkLead: (input: {
    companyId: string;
    leadId: string;
    customerId: string;
    userId: string;
  }) => Promise<void>;
  convertLead: (input: {
    companyId: string;
    leadId: string;
    userId: string;
    verifiedPermissions: ReadonlySet<string>;
  }) => Promise<void>;
  approvePurchaseAtomic: (input: {
    companyId: string;
    orderId: string;
    customerId: string;
    userId: string;
    note?: string | null;
  }) => Promise<{
    customerId: string;
    leadId: string | null;
    alreadyApproved: boolean;
  }>;
};

async function rpcHasCompanyPermission(
  client: SupabaseClient,
  companyId: string,
  code: string,
): Promise<boolean> {
  const { data: isSuper, error: superError } = await client.rpc("is_super_admin");
  if (superError) throw new Error(superError.message);
  if (isSuper === true) return true;
  const { data, error } = await client.rpc("has_company_permission", {
    p_company_id: companyId,
    p_code: code,
  });
  if (error) throw new Error(error.message);
  return data === true;
}

export async function assertCanApprovePurchase(
  client: SupabaseClient,
  companyId: string,
): Promise<void> {
  const allowed = await rpcHasCompanyPermission(client, companyId, "orders.approve");
  if (!allowed) {
    throw new Error("Missing permission: orders.approve");
  }
}

export async function assertCanConvertLeadForPurchase(
  client: SupabaseClient,
  companyId: string,
): Promise<void> {
  const allowed = await rpcHasCompanyPermission(client, companyId, LEAD_PERMISSIONS.convert);
  if (!allowed) {
    throw new Error(`Missing permission: ${LEAD_PERMISSIONS.convert}`);
  }
}

export function createDefaultConfirmPurchaseDeps(client: SupabaseClient): ConfirmPurchaseDeps {
  return {
    async assertCanApprovePurchase(companyId) {
      await assertCanApprovePurchase(client, companyId);
    },
    async assertCanConvertLead(companyId) {
      await assertCanConvertLeadForPurchase(client, companyId);
    },
    async upsertCustomerByPhone(input) {
      const customerService = createSupabaseCustomerServicePort(client, () => input.userId);
      const ports = createSupabaseSalesOrderPorts(client, {
        customerService,
        resolveActorUserIdForCompany: async () => input.userId,
      });
      return ports.upsertCustomerByPhone(input);
    },
    async loadLead(input) {
      const { data: lead, error } = await client
        .from("leads")
        .select("id, customer_id, lifecycle_status")
        .eq("id", input.leadId)
        .eq("company_id", input.companyId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!lead) return null;
      return {
        id: String(lead.id),
        customerId: lead.customer_id ? String(lead.customer_id) : null,
        lifecycleStatus: lead.lifecycle_status ? String(lead.lifecycle_status) : null,
      };
    },
    async preLinkLead(input) {
      const { error } = await client
        .from("leads")
        .update({
          customer_id: input.customerId,
          is_qualified: true,
          updated_at: new Date().toISOString(),
          updated_by: input.userId,
        })
        .eq("id", input.leadId)
        .eq("company_id", input.companyId)
        .is("customer_id", null);
      if (error) throw new Error(error.message);
    },
    async convertLead(input) {
      const platform = createLoginAppLeadPlatformServices(client);
      const verified = input.verifiedPermissions;
      await platform.commands.convertLead(
        {
          userId: input.userId,
          companyId: input.companyId,
          isSuperAdmin: false,
          hasPermission: (code: string) => verified.has(code),
        },
        {
          companyId: input.companyId,
          leadId: input.leadId,
          mode: "customer",
        },
      );
    },
    async approvePurchaseAtomic(input) {
      const { data, error } = await client.rpc("sales_order_approve_purchase_atomic", {
        p_company_id: input.companyId,
        p_order_id: input.orderId,
        p_customer_id: input.customerId,
        p_actor_user_id: input.userId,
        p_note: input.note?.trim() || null,
      });
      if (error) throw new Error(error.message);
      const row = (data ?? {}) as Record<string, unknown>;
      return {
        customerId: row.customer_id ? String(row.customer_id) : input.customerId,
        leadId: row.lead_id ? String(row.lead_id) : null,
        alreadyApproved: row.already_approved === true,
      };
    },
  };
}

/**
 * Core purchase confirmation. Caller supplies the loaded order detail to avoid circular imports.
 * Does not send notifications.
 *
 * Atomicity note: customer upsert + LeadCommandService.convertLead + approve RPC are
 * resumable steps (not one DB transaction). Retries are safe:
 * - customer upsert is phone-idempotent
 * - convertLead replays when already converted
 * - approve RPC is idempotent when already confirmed with same customer
 *
 * Optional `deps` enables isolated failure-injection tests; production callers omit it.
 */
export async function confirmSalesOrderPurchaseCore(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    userId: string;
    note?: string;
    detail: SalesOrderDetail;
  },
  deps: ConfirmPurchaseDeps = createDefaultConfirmPurchaseDeps(client),
): Promise<ApproveSalesOrderPurchaseCoreResult> {
  const { detail } = input;

  if (detail.status === "confirmed" && detail.customerId) {
    return {
      customerId: detail.customerId,
      leadId: detail.leadId,
      alreadyApproved: true,
      leadLinked: Boolean(detail.leadId),
    };
  }

  if (detail.status !== "pending_approval") {
    throw new Error("Only pending_approval orders can be approved.");
  }

  await deps.assertCanApprovePurchase(input.companyId);

  const verifiedPermissions = new Set<string>(["orders.approve"]);
  if (detail.leadId) {
    await deps.assertCanConvertLead(input.companyId);
    // Only permissions proven via has_company_permission preflight enter the set.
    verifiedPermissions.add(LEAD_PERMISSIONS.convert);
  }

  const customer = await deps.upsertCustomerByPhone({
    companyId: input.companyId,
    userId: input.userId,
    conversationId: detail.conversationId ?? "",
    name: detail.customerName,
    phone: detail.customerPhone,
    email: detail.customerEmail || null,
    preferredLanguage: detail.preferredLanguage || null,
    secondaryPhone: detail.customerSecondaryPhone || null,
    deliveryAddress: detail.deliveryAddress || null,
    deliveryGovernorate: detail.deliveryGovernorate || null,
    deliveryCityArea: detail.deliveryCityArea || null,
    deliveryLat: detail.deliveryLat,
    deliveryLng: detail.deliveryLng,
    deliveryLocationUrl: detail.deliveryLocationUrl || null,
  });

  let leadLinked = false;
  if (detail.leadId) {
    const lead = await deps.loadLead({ companyId: input.companyId, leadId: detail.leadId });
    if (!lead) {
      throw new Error("Originating Lead was not found for this company.");
    }
    if (lead.customerId && lead.customerId !== customer.customerId) {
      throw new Error("Originating Lead is already linked to a different CRM Customer.");
    }

    if (!lead.customerId) {
      await deps.preLinkLead({
        companyId: input.companyId,
        leadId: detail.leadId,
        customerId: customer.customerId,
        userId: input.userId,
      });
    }

    await deps.convertLead({
      companyId: input.companyId,
      leadId: detail.leadId,
      userId: input.userId,
      verifiedPermissions,
    });
    leadLinked = true;
  }

  const approved = await deps.approvePurchaseAtomic({
    companyId: input.companyId,
    orderId: input.orderId,
    customerId: customer.customerId,
    userId: input.userId,
    note: input.note,
  });

  return {
    customerId: approved.customerId,
    leadId: approved.leadId ?? detail.leadId,
    alreadyApproved: approved.alreadyApproved,
    leadLinked,
  };
}
