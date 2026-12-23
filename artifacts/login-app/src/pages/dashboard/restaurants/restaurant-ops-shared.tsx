import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ModulePageHeader } from "@/components/dashboard/module-page-header";
import { useAuth } from "@/context/auth-context";
import { useCompanyPermissionAuth } from "@/hooks/billing/use-company-permission-auth";
import { useToast } from "@/hooks/use-toast";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import type { RestaurantBranchOption } from "@/lib/restaurants/restaurant-ordering";
import { restaurantOpsErrorKey } from "@/lib/restaurants/restaurant-phase7";
import { supabase } from "@/lib/supabase";

export const RESTAURANT_SELECT_CLASS =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

export async function callRestaurantRpc(name: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

export function useRestaurantOpsErrors() {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const errorText = (message: string): string => {
    const key = restaurantOpsErrorKey(message);
    return key ? t(key) : message;
  };
  const showError = (title: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    toast({ title, description: errorText(message), variant: "destructive" });
  };
  return { errorText, showError };
}

export function useRestaurantPageAccess(permissions: readonly string[]) {
  const { company } = useAuth();
  const { hasCompanyPermission, isReady } = useCompanyPermissionAuth();
  return {
    companyId: company?.id ?? null,
    isReady,
    can: hasCompanyPermission,
    canView: permissions.some((code) => hasCompanyPermission(code)),
  };
}

/** Branches the signed-in user may operate, with the first one preselected. */
export function useRestaurantBranches(companyId: string | null, enabled: boolean) {
  const [branchId, setBranchId] = useState("");
  const query = useQuery({
    queryKey: ["restaurant-ops", companyId, "branches"],
    enabled: Boolean(companyId) && enabled,
    queryFn: async () =>
      restaurantRpcRows<RestaurantBranchOption>(await callRestaurantRpc("restaurant_accessible_branches")),
  });

  useEffect(() => {
    const rows = query.data;
    if (!rows) return;
    if (!rows.some((branch) => branch.id === branchId)) setBranchId(rows[0]?.id ?? "");
  }, [branchId, query.data]);

  return { branches: query.data ?? [], branchId, setBranchId, query };
}

export function RestaurantBranchSelect({
  id,
  state,
  disabled,
}: {
  id: string;
  state: ReturnType<typeof useRestaurantBranches>;
  disabled?: boolean;
}) {
  const { t } = useTranslation("common");
  const { errorText } = useRestaurantOpsErrors();
  return (
    <div className="grid max-w-sm gap-2">
      <Label htmlFor={id}>{t("restaurantOps.branch")}</Label>
      <Select
        value={state.branchId || undefined}
        disabled={disabled}
        onValueChange={state.setBranchId}
      >
        <SelectTrigger id={id} className="h-10">
          <SelectValue placeholder={t("restaurantOps.chooseBranch")} />
        </SelectTrigger>
        <SelectContent>
          {state.branches.map((branch) => (
            <SelectItem key={branch.id} value={branch.id}>{branch.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {state.query.error ? (
        <p className="text-sm text-destructive">{errorText(state.query.error.message)}</p>
      ) : null}
      {state.query.isSuccess && state.branches.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantOps.noBranches")}</p>
      ) : null}
    </div>
  );
}

export function RestaurantPageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  const { i18n } = useTranslation("common");
  return (
    <div dir={i18n.dir()} className="text-start">
      <ModulePageHeader title={title} subtitle={subtitle} actions={actions} />
    </div>
  );
}

/**
 * Loading, permission and missing-company states shared by the restaurant pages.
 * Null means the page may render.
 */
export function useRestaurantPageGate(access: ReturnType<typeof useRestaurantPageAccess>) {
  const { t } = useTranslation("common");
  if (!access.companyId) {
    return <Alert><AlertDescription>{t("restaurantOps.companyRequired")}</AlertDescription></Alert>;
  }
  if (!access.isReady) return <p className="text-sm text-muted-foreground">{t("restaurantOps.loading")}</p>;
  if (!access.canView) {
    return <Alert variant="destructive"><AlertDescription>{t("restaurantOps.permissionDenied")}</AlertDescription></Alert>;
  }
  return null;
}

export function RestaurantQueryError({ error }: { error: Error | null }) {
  const { errorText } = useRestaurantOpsErrors();
  if (!error) return null;
  return <Alert variant="destructive"><AlertDescription>{errorText(error.message)}</AlertDescription></Alert>;
}
