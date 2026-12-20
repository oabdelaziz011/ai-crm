import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";

export const COMPANY_COMMERCIAL_REQUESTS_KEY = ["companies", "commercial-requests"] as const;

export type CompanyCommercialRequest = {
  id: string;
  company_id: string;
  company_name: string | null;
  request_type: "feature" | "usage_limit" | "resource_limit" | "package_upgrade";
  target_key: string;
  payload: Record<string, unknown>;
  reason: string | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  admin_note: string | null;
  created_at: string;
};

export type CompanyCommercialRequestOptions = {
  features: Array<{ code: string; label: string }>;
  metrics: Array<{ code: string; label: string }>;
  plans: Array<{ id: string; code: string; name: string }>;
};

function asRequests(data: unknown): CompanyCommercialRequest[] {
  const row = Array.isArray(data) ? data[0] : data;
  return Array.isArray(row) ? (row as CompanyCommercialRequest[]) : [];
}

export function useCompanyCommercialRequests(
  companyId: string | null,
  status: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: [...COMPANY_COMMERCIAL_REQUESTS_KEY, companyId, status],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("list_company_commercial_requests_v1", {
        p_company_id: companyId,
        p_status: status,
      });
      if (error) throw new Error(error.message);
      return asRequests(data);
    },
  });
}

export function useCompanyCommercialRequestOptions(companyId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...COMPANY_COMMERCIAL_REQUESTS_KEY, "options", companyId],
    enabled: enabled && Boolean(companyId),
    queryFn: async (): Promise<CompanyCommercialRequestOptions> => {
      const { data, error } = await supabase.rpc("get_company_commercial_request_options_v1", {
        p_company_id: companyId,
      });
      if (error) throw new Error(error.message);
      const row = (Array.isArray(data) ? data[0] : data) as CompanyCommercialRequestOptions;
      return {
        features: row?.features ?? [],
        metrics: row?.metrics ?? [],
        plans: row?.plans ?? [],
      };
    },
  });
}

export function useCreateCompanyCommercialRequests() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      companyId: string;
      items: Array<{
        requestType: CompanyCommercialRequest["request_type"];
        payload: Record<string, unknown>;
        reason: string;
      }>;
    }) => {
      const { data, error } = await supabase.rpc("create_company_commercial_requests_v1", {
        p_company_id: input.companyId,
        p_items: input.items.map((item) => ({
          request_type: item.requestType,
          payload: item.payload,
          reason: item.reason,
        })),
      });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: COMPANY_COMMERCIAL_REQUESTS_KEY });
    },
  });
}

export function useCancelCompanyCommercialRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (requestId: string) => {
      const { data, error } = await supabase.rpc("cancel_company_commercial_request_v1", {
        p_request_id: requestId,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: COMPANY_COMMERCIAL_REQUESTS_KEY });
    },
  });
}

export function useReviewCompanyCommercialRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { requestId: string; decision: "approved" | "rejected"; note: string }) => {
      const { data, error } = await supabase.rpc("review_company_commercial_request_v1", {
        p_request_id: input.requestId,
        p_decision: input.decision,
        p_admin_note: input.note,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: COMPANY_COMMERCIAL_REQUESTS_KEY });
    },
  });
}
