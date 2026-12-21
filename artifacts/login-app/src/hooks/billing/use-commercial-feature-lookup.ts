import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/context/auth-context";
import { actsAsPlatformSuperAdmin } from "@/lib/platform/company-workspace-nav";
import {
  bindCompanyFeatureEntitlementClient,
  hasCompanyFeature,
} from "@/lib/billing/company-feature-entitlement-service";
import { BILLING_FEATURE_CODES, toBillingFeatureCode } from "@/lib/billing/feature-code-map";
import type { BillingFeatureCode } from "@/lib/billing/feature-code-map";
import { COMPANY_FEATURE_ENABLED_MAP_QUERY_KEY } from "@/hooks/billing/use-feature-definition-permissions";
import { supabase } from "@/lib/supabase";

bindCompanyFeatureEntitlementClient(supabase);

export type CommercialFeatureLookup = (featureCode: string) => boolean | undefined;

/**
 * Single commercial feature map for sidebar + route shell.
 *
 * Uses `is_feature_enabled` (via hasCompanyFeature) — available to any
 * authenticated company member — NOT `get_company_entitlements`, which
 * requires billing.view / billing.view_own / subscriptions.view / admin and
 * would fail-closed hide Omnichannel for desk roles like Human Handoff Agent.
 *
 * Returns:
 * - undefined while loading / on error (fail closed for commercial routes)
 * - true/false once resolved
 */
export function useCommercialFeatureLookup(): {
  lookup: CommercialFeatureLookup;
  isLoading: boolean;
  isError: boolean;
  isResolved: boolean;
} {
  const { company, isSuperAdmin } = useAuth();
  const platformSuperAdmin = actsAsPlatformSuperAdmin(isSuperAdmin);
  const companyId = company?.id ?? null;
  const approvalStatus = company?.approval_status;

  const query = useQuery({
    queryKey: ["billing", COMPANY_FEATURE_ENABLED_MAP_QUERY_KEY, companyId] as const,
    enabled: Boolean(companyId) && !platformSuperAdmin,
    staleTime: 60_000,
    queryFn: async (): Promise<Map<string, boolean>> => {
      if (!companyId) return new Map();
      const entries = await Promise.all(
        BILLING_FEATURE_CODES.map(async (code) => {
          const enabled = await hasCompanyFeature(companyId, code);
          return [code, enabled] as const;
        }),
      );
      return new Map(entries);
    },
  });

  const enabledByCode = query.data ?? new Map<string, boolean>();

  const isLoading = Boolean(companyId) && !platformSuperAdmin && query.isLoading;
  const isError = Boolean(companyId) && !platformSuperAdmin && query.isError;
  const isResolved = platformSuperAdmin || !companyId || (!isLoading && !isError);

  const lookup: CommercialFeatureLookup = (featureCode: string) => {
    if (platformSuperAdmin) return true;
    if (!companyId) return false;

    // Client-side early deny for pending/rejected (server also enforces).
    if (approvalStatus === "pending" || approvalStatus === "rejected") {
      return false;
    }

    if (isLoading || isError) return undefined;

    const code = (toBillingFeatureCode(featureCode) ?? featureCode) as BillingFeatureCode | string;
    if (!enabledByCode.has(code)) {
      // Missing from catalog response → deny commercial (fail closed)
      return false;
    }
    return enabledByCode.get(code) === true;
  };

  return { lookup, isLoading, isError, isResolved };
}
