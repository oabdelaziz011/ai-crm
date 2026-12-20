import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";

export type CompanyUsageMetricStatus = {
  metric_code: string;
  used: number;
  limit: number | null;
  unlimited: boolean;
  percent: number | null;
};

export type CompanyUsageStatus = {
  company_id: string;
  model: string | null;
  metrics: CompanyUsageMetricStatus[];
};

export type CompanyUsageAlert = {
  company_id: string;
  alert_level: "near" | "reached" | "unlimited" | "ok";
  max_percent: number;
};

export const COMPANY_USAGE_STATUS_KEY = ["billing", "company-usage-status"] as const;
export const COMPANY_USAGE_ALERTS_KEY = ["billing", "company-usage-alerts"] as const;

export function useCompanyUsageStatus(companyId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...COMPANY_USAGE_STATUS_KEY, companyId],
    enabled: enabled && Boolean(companyId),
    queryFn: async (): Promise<CompanyUsageStatus> => {
      const { data, error } = await supabase.rpc("get_company_usage_status_v1", {
        p_company_id: companyId,
      });
      if (error) throw new Error(error.message);
      const record = (data ?? {}) as CompanyUsageStatus;
      return {
        company_id: String(record.company_id ?? companyId),
        model: record.model ?? null,
        metrics: Array.isArray(record.metrics) ? record.metrics : [],
      };
    },
  });
}

export function useCompanyUsageAlerts(enabled = true) {
  return useQuery({
    queryKey: COMPANY_USAGE_ALERTS_KEY,
    enabled,
    queryFn: async (): Promise<CompanyUsageAlert[]> => {
      const { data, error } = await supabase.rpc("list_company_usage_alerts_v1");
      if (error) throw new Error(error.message);
      if (Array.isArray(data)) return data as CompanyUsageAlert[];
      if (data && typeof data === "object") return [data as CompanyUsageAlert];
      return [];
    },
  });
}

export function useInvalidateCompanyUsage() {
  const qc = useQueryClient();
  return (companyId: string) => {
    void qc.invalidateQueries({ queryKey: [...COMPANY_USAGE_STATUS_KEY, companyId] });
    void qc.invalidateQueries({ queryKey: COMPANY_USAGE_ALERTS_KEY });
  };
}

export function useAssertCompanyStorageQuota() {
  return useMutation({
    mutationFn: async (input: { companyId: string; additionalBytes: number }) => {
      const { error } = await supabase.rpc("assert_company_storage_quota_v1", {
        p_company_id: input.companyId,
        p_additional_bytes: input.additionalBytes,
      });
      if (error) throw new Error(error.message);
    },
  });
}
