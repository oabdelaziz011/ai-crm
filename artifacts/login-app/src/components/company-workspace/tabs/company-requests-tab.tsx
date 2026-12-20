import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/auth-context";
import { useCompanyWorkspace } from "@/context/company-workspace-context";
import {
  useCancelCompanyCommercialRequest,
  useCompanyCommercialRequestOptions,
  useCompanyCommercialRequests,
  useCreateCompanyCommercialRequest,
  type CompanyCommercialRequest,
} from "@/hooks/companies/use-company-commercial-requests";

export function CompanyRequestsTab() {
  const { t } = useTranslation("common");
  const { company } = useAuth();
  const { bundle, permissions } = useCompanyWorkspace();
  const companyId = company?.id ?? bundle?.companyId ?? null;
  const requests = useCompanyCommercialRequests(companyId, null, Boolean(companyId && permissions.canSubscription));
  const options = useCompanyCommercialRequestOptions(companyId, Boolean(companyId && permissions.canSubscription));
  const createRequest = useCreateCompanyCommercialRequest();
  const cancelRequest = useCancelCompanyCommercialRequest();
  const [requestType, setRequestType] = useState<CompanyCommercialRequest["request_type"]>("feature");
  const [target, setTarget] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!permissions.canSubscription || !companyId) {
    return (
      <div className="rounded-2xl border border-border bg-background p-8 text-center text-sm text-muted-foreground">
        {t("companyWorkspace.subscription.ownerOnly")}
      </div>
    );
  }

  const submit = () => {
    setError(null);
    const payload: Record<string, unknown> =
      requestType === "feature"
        ? { feature_code: target }
        : requestType === "usage_limit"
          ? { metric_code: target, included_quantity: Number(quantity), is_unlimited: false }
          : requestType === "resource_limit"
            ? { resource: target, requested_limit: Number(quantity) }
            : { plan_id: target };
    createRequest.mutate(
      { companyId, requestType, payload, reason },
      {
        onSuccess: () => {
          setReason("");
          setQuantity("");
        },
        onError: (err) => setError(err.message),
      },
    );
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold tracking-tight">{t("companyWorkspace.requests.title")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("companyWorkspace.requests.subtitle")}</p>
      </div>

      <div className="grid gap-3 rounded-2xl border border-border/60 bg-card p-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>{t("companyWorkspace.requests.type")}</span>
          <select
            className="w-full rounded-md border border-border bg-background px-3 py-2"
            value={requestType}
            onChange={(event) => {
              setRequestType(event.target.value as CompanyCommercialRequest["request_type"]);
              setTarget("");
            }}
          >
            <option value="feature">{t("companyWorkspace.requests.types.feature")}</option>
            <option value="usage_limit">{t("companyWorkspace.requests.types.usage_limit")}</option>
            <option value="resource_limit">{t("companyWorkspace.requests.types.resource_limit")}</option>
            <option value="package_upgrade">{t("companyWorkspace.requests.types.package_upgrade")}</option>
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span>{t("companyWorkspace.requests.target")}</span>
          <select
            className="w-full rounded-md border border-border bg-background px-3 py-2"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          >
            <option value="">{t("companyWorkspace.requests.choose")}</option>
            {requestType === "feature"
              ? (options.data?.features ?? []).map((item) => (
                  <option key={item.code} value={item.code}>{item.label || item.code}</option>
                ))
              : null}
            {requestType === "usage_limit"
              ? (options.data?.metrics ?? []).map((item) => (
                  <option key={item.code} value={item.code}>{item.label || item.code}</option>
                ))
              : null}
            {requestType === "resource_limit" ? (
              <>
                <option value="users">{t("companyWorkspace.requests.users")}</option>
                <option value="branches">{t("companyWorkspace.requests.branches")}</option>
              </>
            ) : null}
            {requestType === "package_upgrade"
              ? (options.data?.plans ?? []).map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))
              : null}
          </select>
        </label>
        {requestType === "usage_limit" || requestType === "resource_limit" ? (
          <label className="space-y-1 text-sm">
            <span>{t("companyWorkspace.requests.requestedLimit")}</span>
            <input
              className="w-full rounded-md border border-border bg-background px-3 py-2"
              inputMode="decimal"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </label>
        ) : null}
        <label className="space-y-1 text-sm md:col-span-2">
          <span>{t("companyWorkspace.requests.reason")}</span>
          <textarea
            className="min-h-20 w-full rounded-md border border-border bg-background px-3 py-2"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        {requestType === "package_upgrade" ? (
          <p className="text-sm text-muted-foreground md:col-span-2">{t("companyWorkspace.requests.upgradeNote")}</p>
        ) : null}
        {error ? <p className="text-sm text-destructive md:col-span-2">{error}</p> : null}
        <div className="md:col-span-2">
          <Button type="button" disabled={!target || createRequest.isPending} onClick={submit}>
            {t("companyWorkspace.requests.submit")}
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        {(requests.data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("companyWorkspace.requests.empty")}</p>
        ) : (
          (requests.data ?? []).map((row) => (
            <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 px-3 py-2 text-sm">
              <div>
                <p className="font-medium">{t(`companyWorkspace.requests.types.${row.request_type}`)} · {row.target_key}</p>
                <p className="text-muted-foreground">{t(`companyWorkspace.requests.status.${row.status}`)}</p>
                {row.admin_note ? <p>{row.admin_note}</p> : null}
              </div>
              {row.status === "pending" ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={cancelRequest.isPending}
                  onClick={() => cancelRequest.mutate(row.id)}
                >
                  {t("companyWorkspace.requests.cancel")}
                </Button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
