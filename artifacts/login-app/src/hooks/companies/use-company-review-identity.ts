import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import type { Company, CompanyBillingProfileSummary, CompanyPrimaryBranchSummary } from "@/lib/types";

export type CompanyReviewIdentity = {
  company: Partial<Company> & {
    branding?: { general?: { website?: string | null; description?: string | null } } | null;
  };
  billingProfile: CompanyBillingProfileSummary | null;
  branch: CompanyPrimaryBranchSummary | null;
  currency: string | null;
  ownerPhone: string | null;
  ownerJobTitle: string | null;
};

function firstRow<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export function useCompanyReviewIdentity(companyId: string, enabled = true) {
  return useQuery({
    queryKey: ["companies", "review-identity", companyId],
    enabled: enabled && Boolean(companyId),
    staleTime: 0,
    queryFn: async (): Promise<CompanyReviewIdentity> => {
      const [{ data: company, error: companyError }, billingResult, branchResult, currencyResult, ownerResult] =
        await Promise.all([
          supabase
            .from("companies")
            .select(
              "id, name, industry, business_type, contact_person, contact_email, contact_phone, acquisition_source, acquisition_source_detail, billing_cycle, branding",
            )
            .eq("id", companyId)
            .maybeSingle(),
          supabase
            .from("company_billing_profiles")
            .select("legal_name, address, tax_id, commercial_registration")
            .eq("company_id", companyId)
            .maybeSingle(),
          supabase
            .from("branches")
            .select("id, city, country, address_line1, timezone, is_primary, deleted_at")
            .eq("company_id", companyId)
            .is("deleted_at", null),
          supabase
            .from("company_financial_settings")
            .select("default_currency")
            .eq("company_id", companyId)
            .maybeSingle(),
          supabase
            .from("profiles")
            .select("full_name, phone, job_title, created_at")
            .eq("company_id", companyId)
            .order("created_at", { ascending: true }),
        ]);

      if (companyError) throw new Error(companyError.message);
      if (billingResult.error) throw new Error(billingResult.error.message);
      if (branchResult.error) throw new Error(branchResult.error.message);

      const branches = (branchResult.data ?? []) as Array<CompanyPrimaryBranchSummary & { is_primary?: boolean | null }>;
      const branch = branches.find((row) => row.is_primary) ?? branches[0] ?? null;
      const owners = (ownerResult.error ? [] : ownerResult.data ?? []) as Array<{
        full_name?: string | null;
        phone?: string | null;
        job_title?: string | null;
      }>;
      const contactPerson = String((company as { contact_person?: string | null } | null)?.contact_person ?? "").trim();
      const owner =
        owners.find((row) => contactPerson && String(row.full_name ?? "").trim() === contactPerson) ?? owners[0] ?? null;

      return {
        company: (company ?? {}) as CompanyReviewIdentity["company"],
        billingProfile: firstRow(billingResult.data as CompanyBillingProfileSummary | null),
        branch,
        currency:
          !currencyResult.error && currencyResult.data?.default_currency
            ? String(currencyResult.data.default_currency).toUpperCase()
            : null,
        ownerPhone: owner?.phone?.trim() || null,
        ownerJobTitle: owner?.job_title?.trim() || null,
      };
    },
  });
}
