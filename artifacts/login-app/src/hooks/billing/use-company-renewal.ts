import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { COMPANIES_KEY } from "@/hooks/use-companies";
import { COMPANY_SUBSCRIPTIONS_KEY } from "@/hooks/billing/use-company-subscriptions";

export type CompanyRenewalPreview = {
  company_id: string;
  company_name: string;
  company_status: string | null;
  approval_status: string | null;
  suspension_reason: string | null;
  subscription_id: string | null;
  subscription_status: string | null;
  current_plan_id: string | null;
  current_plan_name: string | null;
  current_period_end: string | null;
  current_payable_amount?: number | string | null;
  current_list_amount?: number | string | null;
  billing_cycle: "monthly" | "yearly" | string;
  selected_plan_id: string | null;
  scheduled_plan_id: string | null;
  scheduled_plan_apply_at: string | null;
  apply_immediately: boolean;
  administrative_suspension: boolean;
  quote: {
    plan_id?: string;
    plan_name?: string;
    billing_cycle?: string;
    list_amount?: number | null;
    discount_percent?: number | null;
    discount_amount?: number | null;
    payable_amount?: number | null;
    source?: string;
    currency?: string | null;
    tax_rate?: number | null;
    tax_amount?: number | null;
    total_amount?: number | null;
    requires_agreed_amount?: boolean;
    allows_new_agreed_amount?: boolean;
  };
};

export function useCompanyRenewalPreview(
  companyId: string | null,
  planId: string | null,
  billingCycle: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: ["billing", "renewal-preview", companyId, planId, billingCycle],
    enabled: enabled && Boolean(companyId),
    queryFn: async (): Promise<CompanyRenewalPreview> => {
      const { data, error } = await supabase.rpc("preview_company_renewal_v1", {
        p_company_id: companyId,
        p_plan_id: planId,
        p_billing_cycle: billingCycle,
      });
      if (error) throw new Error(error.message);
      const row = Array.isArray(data) ? data[0] : data;
      return row as CompanyRenewalPreview;
    },
  });
}

export function useRenewCompanySubscription() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      companyId: string;
      planId: string;
      billingCycle: string;
      amount: number | null;
      paymentMethodCode: string;
      idempotencyKey: string;
      discountAmount?: number;
      discountPercent?: number | null;
    }) => {
      const { data, error } = await supabase.rpc("renew_company_subscription_v1", {
        p_company_id: input.companyId,
        p_plan_id: input.planId,
        p_billing_cycle: input.billingCycle,
        p_amount: input.amount,
        p_payment_method_code: input.paymentMethodCode,
        p_idempotency_key: input.idempotencyKey,
        p_discount_amount: input.discountAmount ?? 0,
        p_discount_percent: input.discountPercent ?? null,
      });
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
    },
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({ queryKey: COMPANIES_KEY });
      void qc.invalidateQueries({ queryKey: COMPANY_SUBSCRIPTIONS_KEY });
      void qc.invalidateQueries({ queryKey: ["billing", "invoices", variables.companyId] });
      void qc.invalidateQueries({ queryKey: ["billing", "renewal-preview", variables.companyId] });
      void qc.invalidateQueries({ queryKey: ["billing", "platform"] });
    },
  });
}
