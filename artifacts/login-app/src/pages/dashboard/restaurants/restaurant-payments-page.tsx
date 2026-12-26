import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Link } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase";
import {
  restaurantPaymentWebhookUrl,
  verifyRestaurantMerchantAccount,
} from "@/lib/restaurants/restaurant-payments-api";
import {
  formatRestaurantDateTime,
  RESTAURANT_MERCHANT_METHODS,
  RESTAURANT_MERCHANT_PROVIDERS,
  RESTAURANT_PAYMENTS_MANAGE,
  RESTAURANT_PAYMENTS_VIEW,
  type RestaurantMerchantAccount,
  type RestaurantMerchantProvider,
} from "@/lib/restaurants/restaurant-phase7";
import {
  callRestaurantRpc,
  RESTAURANT_SELECT_CLASS,
  RestaurantPageHeader,
  RestaurantQueryError,
  useRestaurantOpsErrors,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import { RestaurantPageFrame, RestaurantStatusBadge, RestaurantSurface } from "./restaurant-ui";

const PAYMENTS_KEY = "restaurant-payments";

function configText(config: Record<string, unknown> | undefined, key: string): string {
  const value = config?.[key];
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

export function RestaurantPaymentsPage() {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { showError, errorText } = useRestaurantOpsErrors();
  const access = useRestaurantPageAccess([RESTAURANT_PAYMENTS_VIEW, RESTAURANT_PAYMENTS_MANAGE]);
  const { companyId } = access;
  const canManage = access.can(RESTAURANT_PAYMENTS_MANAGE);
  const queryKey = [PAYMENTS_KEY, companyId];

  const accountQuery = useQuery({
    queryKey,
    enabled: Boolean(companyId) && access.isReady && access.canView,
    queryFn: async () =>
      (await callRestaurantRpc("restaurant_payment_account_get")) as RestaurantMerchantAccount,
  });
  const account = accountQuery.data ?? null;
  const currencyQuery = useQuery({
    queryKey: [PAYMENTS_KEY, companyId, "currency"],
    enabled: Boolean(companyId) && access.isReady && access.canView,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_branch_settings")
        .select("currency")
        .eq("company_id", companyId);
      if (error) throw new Error(error.message);
      const codes = [...new Set((data ?? []).map((row) => String((row as { currency?: string | null }).currency ?? "").trim().toUpperCase()).filter(Boolean))];
      return codes.join(" · ");
    },
  });

  const [provider, setProvider] = useState<RestaurantMerchantProvider>("paymob");
  const [mode, setMode] = useState<"test" | "live">("test");
  const [methods, setMethods] = useState<string[]>(["card"]);
  const [integrationId, setIntegrationId] = useState("");
  const [iframeId, setIframeId] = useState("");
  // Write-only: these start empty and are cleared after every save.
  const [apiKey, setApiKey] = useState("");
  const [hmacKey, setHmacKey] = useState("");
  const [webhookKey, setWebhookKey] = useState("");

  useEffect(() => {
    if (!account) return;
    setProvider(account.provider ?? "paymob");
    setMode(account.mode ?? "test");
    setMethods(account.enabled_methods.length > 0 ? account.enabled_methods : ["card"]);
    setIntegrationId(configText(account.public_config, "integration_id"));
    setIframeId(configText(account.public_config, "iframe_id"));
  }, [account]);

  const targetChanged = Boolean(account?.configured) && (account?.provider !== provider || account?.mode !== mode);

  const save = useMutation({
    mutationFn: async () => {
      const publicConfig: Record<string, unknown> = targetChanged ? {} : { ...(account?.public_config ?? {}) };
      for (const [key, value] of [["integration_id", integrationId], ["iframe_id", iframeId]] as const) {
        if (value.trim()) publicConfig[key] = value.trim();
        else delete publicConfig[key];
      }
      await callRestaurantRpc("restaurant_payment_account_save", {
        p_provider: provider,
        p_mode: mode,
        p_enabled_methods: methods,
        p_public_config: publicConfig,
        p_api_key: apiKey.trim() || null,
        p_hmac_secret: hmacKey.trim() || null,
        p_webhook_secret: webhookKey.trim() || null,
      });
    },
    onSuccess: () => {
      setApiKey("");
      setHmacKey("");
      setWebhookKey("");
      toast({ title: t("restaurantPayments.saved") });
    },
    onError: (error: Error) => showError(t("restaurantPayments.saveFailed"), error),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const verify = useMutation({
    mutationFn: () => verifyRestaurantMerchantAccount(companyId!),
    onSuccess: (result) => {
      if (result.verified) toast({ title: t("restaurantPayments.verified") });
      else showError(t("restaurantPayments.verifyFailed"), new Error(result.error ?? "payment_unavailable"));
    },
    onError: (error: Error) => showError(t("restaurantPayments.verifyFailed"), error),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const gate = useRestaurantPageGate(access);
  if (gate) return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;

  const storedHint = (stored: boolean | undefined) =>
    stored && !targetChanged ? t("restaurantPayments.storedPlaceholder") : t("restaurantPayments.emptyPlaceholder");
  const webhookUrl = companyId ? restaurantPaymentWebhookUrl(companyId, provider) : null;
  const toggleMethod = (method: string, checked: boolean) =>
    setMethods((current) => (checked ? [...current, method] : current.filter((value) => value !== method)));

  return (
    <RestaurantPageFrame>
      <RestaurantPageHeader title={t("restaurantPayments.title")} subtitle={t("restaurantPayments.subtitle")} />
      <RestaurantQueryError error={accountQuery.error} />
      <RestaurantQueryError error={currencyQuery.error} />
      {accountQuery.isPending ? (
        <p className="text-sm text-muted-foreground">{t("restaurantOps.loading")}</p>
      ) : null}

      <RestaurantSurface className="grid gap-2 p-4">
        <h2 className="text-lg font-semibold">{t("restaurantPayments.stepCurrency")}</h2>
        <p className="text-sm">
          {t("restaurantPayments.collectionCurrency")}: {currencyQuery.data || "—"}
        </p>
        <p className="text-sm text-muted-foreground">{t("restaurantPayments.collectionCurrencyHint")}</p>
        <Link href="~/dashboard/settings/restaurant" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          {t("restaurantPayments.openSettings")}
        </Link>
      </RestaurantSurface>

      {account ? (
        <>
          <RestaurantSurface className="grid gap-4 p-4">
            <h2 className="text-lg font-semibold">{t("restaurantPayments.stepProvider")}</h2>
            <div className="grid gap-2 md:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="restaurant-merchant-provider">{t("restaurantPayments.provider")}</Label>
                <select
                  id="restaurant-merchant-provider"
                  className={RESTAURANT_SELECT_CLASS}
                  value={provider}
                  disabled={!canManage}
                  onChange={(event) => {
                    const next = event.target.value === "sandbox" ? "sandbox" : "paymob";
                    setProvider(next);
                    if (next === "sandbox") setMode("test");
                  }}
                >
                  {RESTAURANT_MERCHANT_PROVIDERS.map((code) => (
                    <option key={code} value={code}>{t(`restaurantPayments.providers.${code}`)}</option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="restaurant-merchant-mode">{t("restaurantPayments.mode")}</Label>
                <select
                  id="restaurant-merchant-mode"
                  className={RESTAURANT_SELECT_CLASS}
                  value={mode}
                  disabled={!canManage || provider === "sandbox"}
                  onChange={(event) => setMode(event.target.value === "live" ? "live" : "test")}
                >
                  <option value="test">{t("restaurantPayments.test")}</option>
                  <option value="live">{t("restaurantPayments.live")}</option>
                </select>
              </div>
            </div>
            {targetChanged ? (
              <Alert><AlertDescription>{t("restaurantPayments.targetChanged")}</AlertDescription></Alert>
            ) : null}
          </RestaurantSurface>

          <RestaurantSurface className="grid gap-4 p-4">
            <h2 className="text-lg font-semibold">{t("restaurantPayments.stepMethods")}</h2>
            <div className="grid gap-2">
              <p className="text-sm font-medium">{t("restaurantPayments.methods")}</p>
              {RESTAURANT_MERCHANT_METHODS.map((method) => (
                <label key={method} className="flex items-center justify-between gap-4">
                  <span>{t(`restaurantPayments.methodNames.${method}`)}</span>
                  <Switch
                    checked={methods.includes(method)}
                    disabled={!canManage}
                    onCheckedChange={(checked) => toggleMethod(method, checked)}
                  />
                </label>
              ))}
            </div>
          </RestaurantSurface>

          <RestaurantSurface className="grid gap-4 p-4">
            <h2 className="text-lg font-semibold">{t("restaurantPayments.stepKeys")}</h2>
            <p className="text-sm text-muted-foreground">{t("restaurantPayments.writeOnlyHint")}</p>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-merchant-api-key">{t("restaurantPayments.apiKey")}</Label>
              <Input
                id="restaurant-merchant-api-key"
                type="password"
                autoComplete="new-password"
                value={apiKey}
                placeholder={storedHint(account.has_api_key)}
                disabled={!canManage}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-merchant-hmac">{t("restaurantPayments.hmacKey")}</Label>
              <Input
                id="restaurant-merchant-hmac"
                type="password"
                autoComplete="new-password"
                value={hmacKey}
                placeholder={storedHint(account.has_hmac_secret)}
                disabled={!canManage}
                onChange={(event) => setHmacKey(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-merchant-webhook-key">{t("restaurantPayments.webhookKey")}</Label>
              <Input
                id="restaurant-merchant-webhook-key"
                type="password"
                autoComplete="new-password"
                value={webhookKey}
                placeholder={storedHint(account.has_webhook_secret)}
                disabled={!canManage}
                onChange={(event) => setWebhookKey(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t("restaurantPayments.webhookKeyHint")}</p>
            </div>

            <div className="grid gap-2 md:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="restaurant-merchant-integration">{t("restaurantPayments.integrationId")}</Label>
                <Input
                  id="restaurant-merchant-integration"
                  value={integrationId}
                  disabled={!canManage}
                  onChange={(event) => setIntegrationId(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="restaurant-merchant-iframe">{t("restaurantPayments.iframeId")}</Label>
                <Input
                  id="restaurant-merchant-iframe"
                  value={iframeId}
                  disabled={!canManage}
                  onChange={(event) => setIframeId(event.target.value)}
                />
              </div>
            </div>

            {webhookUrl ? (
              <div className="grid gap-1 text-sm">
                <p className="font-medium">{t("restaurantPayments.webhookUrl")}</p>
                <code className="break-all rounded-md border px-3 py-2" dir="ltr">{webhookUrl}</code>
              </div>
            ) : null}

            {canManage ? (
              <Button type="button" disabled={save.isPending || methods.length === 0} onClick={() => save.mutate()}>
                {t("restaurantPayments.save")}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">{t("restaurantPayments.readOnly")}</p>
            )}
          </RestaurantSurface>

          <RestaurantSurface className="grid gap-3 p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">{t("restaurantPayments.stepVerify")}</h2>
              <RestaurantStatusBadge
                status={account.connection_status}
                label={t(`restaurantPayments.statuses.${account.connection_status}`)}
              />
            </div>
            {account.last_verified_at ? (
              <p className="text-muted-foreground">
                {t("restaurantPayments.lastVerified", {
                  time: formatRestaurantDateTime(account.last_verified_at, i18n.language),
                })}
              </p>
            ) : null}
            {account.last_error ? <p className="text-destructive">{errorText(account.last_error)}</p> : null}
            {canManage ? (
              <Button
                type="button"
                variant="outline"
                disabled={verify.isPending || save.isPending || !account.configured || account.connection_status === "disconnected"}
                onClick={() => verify.mutate()}
              >
                {t("restaurantPayments.verify")}
              </Button>
            ) : null}
          </RestaurantSurface>
        </>
      ) : null}
    </RestaurantPageFrame>
  );
}

export default RestaurantPaymentsPage;
