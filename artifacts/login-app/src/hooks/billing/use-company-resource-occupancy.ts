import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import type { CompanyResourceOccupancy } from "@/lib/billing/company-resource-limits";

export const COMPANY_RESOURCE_OCCUPANCY_KEY = ["billing", "company-resource-occupancy"] as const;

export function useCompanyResourceOccupancy(companyId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...COMPANY_RESOURCE_OCCUPANCY_KEY, companyId],
    enabled: enabled && Boolean(companyId),
    retry: 4,
    retryDelay: (attempt) => Math.min(800 * 2 ** attempt, 4_000),
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<CompanyResourceOccupancy | null> => {
      if (!companyId) return null;
      let lastError: unknown;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("restaurant_request_timeout")), 12_000);
          });
          const { data, error } = await Promise.race([
            supabase.rpc("get_company_resource_occupancy_v1", {
              p_company_id: companyId,
            }),
            timeout,
          ]);
          if (error) throw new Error(error.message);
          return (data as CompanyResourceOccupancy | null) ?? null;
        } catch (error) {
          lastError = error;
          const message = error instanceof Error ? error.message : String(error);
          const transient = /restaurant_request_timeout|failed to fetch|networkerror|abort|timeout/i.test(message);
          if (!transient || attempt === 2) throw error;
          await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      throw lastError instanceof Error ? lastError : new Error("restaurant_request_timeout");
    },
  });
}

export function useSetCompanyResourceLimits() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      companyId: string;
      maxUsers: number | null;
      maxBranches: number | null;
      source?: "contract" | "manual";
    }) => {
      const { data, error } = await supabase.rpc("set_company_resource_limits_v1", {
        p_company_id: input.companyId,
        p_max_users: input.maxUsers,
        p_max_branches: input.maxBranches,
        p_source: input.source ?? "contract",
      });
      if (error) throw new Error(error.message);
      return data as CompanyResourceOccupancy;
    },
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({
        queryKey: [...COMPANY_RESOURCE_OCCUPANCY_KEY, variables.companyId],
      });
    },
  });
}
