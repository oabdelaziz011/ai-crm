import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/context/auth-context";
import {
  aiEmployeeDetailKey,
  aiEmployeeKnowledgeKey,
  aiEmployeesListKey,
  aiEmployeeToolsKey,
  invalidateAiEmployeeQueries,
  upsertAiEmployeeInListCaches,
} from "@/lib/ai-employees/cache";
import { getAiEmployeeServices } from "@/lib/ai-employees/browser-services";
import { assertAiEmployeeSafeToDelete } from "@/lib/ai-employees/services/assert-ai-employee-safe-to-archive";
import { AiEmployeeRegistryError } from "@/lib/ai-employees/services";
import { AI_EMPLOYEE_CAPABILITY_FEATURE_CODES } from "@/lib/ai-employees/utilities/ai-employee-capability-catalog";
import {
  bindCompanyFeatureEntitlementClient,
  hasCompanyFeature,
} from "@/lib/billing/company-feature-entitlement-service";
import i18n from "@/i18n";
import type { AiEmployeeFormValues, AiEmployeeListFilter } from "@/lib/ai-employees/types";
import { supabase } from "@/lib/supabase";

bindCompanyFeatureEntitlementClient(supabase);

const services = getAiEmployeeServices();

export function useAiEmployees(companyId: string | null, filter: AiEmployeeListFilter = {}) {
  return useQuery({
    queryKey: aiEmployeesListKey(companyId, filter),
    enabled: Boolean(companyId),
    queryFn: () => services.registry.list(companyId!, filter),
    refetchOnMount: "always",
  });
}

export function useAiEmployeesInfinite(companyId: string | null, filter: AiEmployeeListFilter = {}) {
  return useInfiniteQuery({
    queryKey: [...aiEmployeesListKey(companyId, filter), "infinite"],
    enabled: Boolean(companyId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => services.registry.listPage(companyId!, filter, pageParam),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

export function useAiEmployee(companyId: string | null, agentId: string | null) {
  return useQuery({
    queryKey: aiEmployeeDetailKey(companyId, agentId),
    enabled: Boolean(companyId && agentId),
    queryFn: () => services.registry.getById(agentId!, companyId!),
  });
}

export function useAiEmployeeToolOptions() {
  return useQuery({
    queryKey: aiEmployeeToolsKey(),
    staleTime: 60_000,
    queryFn: () => services.registry.listToolOptions(),
  });
}

/**
 * Tool assignment follows the commercial source of truth.
 * `get_company_entitlements` needs billing view and fails closed for editors who can still manage agents.
 */
export function useAiEmployeeCapabilityFeatures(companyId: string | null) {
  return useQuery({
    queryKey: ["ai-employees", "capability-features", companyId] as const,
    enabled: Boolean(companyId),
    staleTime: 30_000,
    queryFn: async (): Promise<string[]> => {
      if (!companyId) return [];
      const resolved = await Promise.all(
        AI_EMPLOYEE_CAPABILITY_FEATURE_CODES.map(async (code) => {
          const enabled = await hasCompanyFeature(companyId, code);
          return enabled ? code : null;
        }),
      );
      return resolved.filter((code): code is (typeof AI_EMPLOYEE_CAPABILITY_FEATURE_CODES)[number] => Boolean(code));
    },
  });
}

export function useAiEmployeeKnowledgeOptions(companyId: string | null) {
  return useQuery({
    queryKey: aiEmployeeKnowledgeKey(companyId),
    enabled: Boolean(companyId),
    queryFn: () => services.registry.listKnowledgeOptions(companyId!),
  });
}

export function useCreateAiEmployee(companyId: string | null) {
  const qc = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: (values: AiEmployeeFormValues) => {
      if (!companyId) throw new Error("Company required");
      return services.registry.create(companyId, values, user?.id ?? null);
    },
    onSuccess: (employee) => {
      upsertAiEmployeeInListCaches(qc, companyId, employee);
      qc.setQueryData(aiEmployeeDetailKey(companyId, employee.id), employee);
      invalidateAiEmployeeQueries(qc, companyId, employee.id);
    },
  });
}

export function useUpdateAiEmployee(companyId: string | null, agentId: string | null) {
  const qc = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: (values: AiEmployeeFormValues) => {
      if (!companyId || !agentId) throw new Error("AI Employee required");
      return services.registry.update(agentId, companyId, values, user?.id ?? null);
    },
    onSuccess: (employee) => {
      upsertAiEmployeeInListCaches(qc, companyId, employee);
      if (agentId) {
        qc.setQueryData(aiEmployeeDetailKey(companyId, agentId), employee);
      }
    },
    onSettled: () => {
      invalidateAiEmployeeQueries(qc, companyId, agentId);
    },
  });
}

export function useDeleteAiEmployee(companyId: string | null) {
  const qc = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: (agentId: string) => {
      if (!companyId) throw new Error("Company required");
      return services.registry.softDelete(agentId, companyId, user?.id ?? null);
    },
    onSuccess: (_result, agentId) => {
      invalidateAiEmployeeQueries(qc, companyId, agentId);
    },
  });
}

export function formatAiEmployeeError(error: unknown): string {
  if (error instanceof AiEmployeeRegistryError) {
    if (error.code === "delete_blocked" || error.code === "archive_blocked") {
      const first = error.details?.blockers?.[0]?.reason;
      return first || error.message;
    }
    if (error.code === "already_archived") {
      return error.message;
    }
    if (error.code === "invalid_state") {
      return error.message;
    }
    if (error.code === "duplicate_name") {
      return i18n.t("aiEmployees.errors.duplicateName", { name: error.message, ns: "common" });
    }
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "An unexpected error occurred";
}

export function useCheckAiEmployeeDeleteDependencies(companyId: string | null) {
  return useMutation({
    mutationFn: async (agentId: string) => {
      if (!companyId) throw new Error("Company required");
      return assertAiEmployeeSafeToDelete(supabase, companyId, agentId);
    },
  });
}

/** @deprecated Use useCheckAiEmployeeDeleteDependencies */
export function useCheckAiEmployeeArchiveDependencies(companyId: string | null) {
  return useCheckAiEmployeeDeleteDependencies(companyId);
}

export { invalidateAiEmployeeQueries };
