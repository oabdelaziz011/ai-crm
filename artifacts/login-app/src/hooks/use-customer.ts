import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useUser } from "@/context/auth-context";
import { supabase } from "@/lib/supabase";
import type { Customer } from "@/lib/types";
import { CUSTOMERS_KEY } from "./use-customers";

export const customerKey = (customerId: string | null | undefined) =>
  ["customer", customerId] as const;

export function useCustomer(customerId: string | null | undefined) {
  const { profile } = useUser();
  const companyId = profile?.company_id ?? null;
  return useQuery({
    queryKey: [...customerKey(customerId), companyId],
    enabled: Boolean(customerId && companyId),
    queryFn: async (): Promise<Customer> => {
      const { data, error } = await supabase
        .from("customers")
        .select("id, user_id, company_id, name, email, phone, phone_e164, phone_country_iso, phone_region_source, phone_national, secondary_phone, secondary_phone_e164, delivery_address, delivery_governorate, delivery_city_area, delivery_city, delivery_district, delivery_country, delivery_lat, delivery_lng, age, date_of_birth, gender, company_name, notes, source, status, avatar_url, created_at, updated_at")
        .eq("id", customerId!)
        .eq("company_id", companyId!)
        .maybeSingle();
      // maybeSingle: 0 rows → data=null (cross-tenant / missing). Avoid PostgREST
      // "Cannot coerce the result to a single JSON object" from .single().
      if (error) throw new Error(error.message);
      if (!data) {
        throw new Error("CUSTOMER_NOT_FOUND");
      }
      return data as Customer;
    },
  });
}

export function useCustomerRealtime(customerId: string | null | undefined) {
  const qc = useQueryClient();

  useEffect(() => {
    if (!customerId) return;

    const channel = supabase
      .channel(`customer:${customerId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "customers",
          filter: `id=eq.${customerId}`,
        },
        () => {
          void qc.invalidateQueries({ queryKey: customerKey(customerId) });
          void qc.invalidateQueries({ queryKey: CUSTOMERS_KEY });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [customerId, qc]);
}
