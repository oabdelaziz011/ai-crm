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

const RESTAURANT_RPC_TIMEOUT_MS = 12_000;

function isTransientRestaurantError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /restaurant_request_timeout|failed to fetch|networkerror|abort|timeout|econnreset|econnrefused/i.test(message);
}

async function callRestaurantRpcOnce(name: string, args?: Record<string, unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("restaurant_request_timeout")), RESTAURANT_RPC_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([supabase.rpc(name, args), timeout]);
    if (error) throw new Error(error.message);
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isRestaurantAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /authentication_required|jwt expired|session expired/i.test(message);
}

export async function callRestaurantRpc(name: string, args?: Record<string, unknown>): Promise<unknown> {
  let lastError: unknown;
  let authRetried = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await callRestaurantRpcOnce(name, args);
    } catch (error) {
      lastError = error;
      if (!authRetried && isRestaurantAuthError(error)) {
        authRetried = true;
        await supabase.auth.getSession();
        try {
          return await callRestaurantRpcOnce(name, args);
        } catch (retryError) {
          lastError = retryError;
          error = retryError;
        }
      }
      if (!isTransientRestaurantError(error) || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("restaurant_request_timeout");
}

/** Keep the signed-in session fresh while kitchen and POS stay open. */
export function useRestaurantLiveSession(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      void supabase.auth.getSession();
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled]);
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

const RESTAURANT_ACTIVE_BRANCH_KEY = "restaurant-active-branch";

function readRestaurantActiveBranch(companyId: string | null): string {
  if (!companyId || typeof window === "undefined") return "";
  return window.localStorage.getItem(`${RESTAURANT_ACTIVE_BRANCH_KEY}:${companyId}`) ?? "";
}

function writeRestaurantActiveBranch(companyId: string | null, branchId: string) {
  if (!companyId || typeof window === "undefined") return;
  if (!branchId) {
    window.localStorage.removeItem(`${RESTAURANT_ACTIVE_BRANCH_KEY}:${companyId}`);
    return;
  }
  window.localStorage.setItem(`${RESTAURANT_ACTIVE_BRANCH_KEY}:${companyId}`, branchId);
}

/** Branches the signed-in user may operate, restoring the last branch they chose. */
export function useRestaurantBranches(companyId: string | null, enabled: boolean) {
  const [branchId, setBranchIdState] = useState("");
  const query = useQuery({
    queryKey: ["restaurant-ops", companyId, "branches"],
    enabled: Boolean(companyId) && enabled,
    queryFn: async () =>
      restaurantRpcRows<RestaurantBranchOption>(await callRestaurantRpc("restaurant_accessible_branches")),
  });

  useEffect(() => {
    setBranchIdState(readRestaurantActiveBranch(companyId));
  }, [companyId]);

  useEffect(() => {
    const rows = query.data;
    if (!rows) return;
    if (rows.some((branch) => branch.id === branchId)) return;
    const saved = readRestaurantActiveBranch(companyId);
    if (rows.some((branch) => branch.id === saved)) {
      setBranchIdState(saved);
      return;
    }
    const only = rows.length === 1 ? rows[0]?.id ?? "" : "";
    setBranchIdState(only);
    if (saved) writeRestaurantActiveBranch(companyId, only);
  }, [branchId, companyId, query.data]);

  const setBranchId = (nextBranchId: string) => {
    setBranchIdState(nextBranchId);
    writeRestaurantActiveBranch(companyId, nextBranchId);
  };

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
  if (/authentication_required|jwt expired|session expired/i.test(error.message)) return null;
  return <Alert variant="destructive"><AlertDescription>{errorText(error.message)}</AlertDescription></Alert>;
}
