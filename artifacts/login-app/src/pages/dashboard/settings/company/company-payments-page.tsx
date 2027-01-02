import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/context/auth-context";
import { useAuthUser } from "@/hooks/use-rbac";
import { useToast } from "@/hooks/use-toast";
import { PaymentGatewayRecommendation } from "@/components/payments/payment-gateway-recommendation";
import {
  companyPaymentWebhookUrl,
  disconnectCompanyPaymentAccount,
  createCompanyPaymentLink,
  loadCompanyPaymentAccount,
  loadCompanyPaymentLinks,
  loadCompanyPaymentRoutingSettings,
  loadCountryPaymentProviders,
  loadCountryPaymentRecommendation,
  saveCompanyPaymentAccount,
  saveCompanyPaymentRoutingSettings,
  setCompanyPaymentAccountPriority,
  verifyCompanyPaymentAccount,
  type CompanyPaymentAccount,
} from "@/lib/payments/company-payments-api";
import { createRestaurantPaymentLink } from "@/lib/restaurants/restaurant-payments-api";

const COUNTRIES = ["EG", "SA", "AE", "PK", "OM", "US", "GB", "DE", "FR"] as const;
const METHODS = ["card", "wallet", "apple_pay", "kiosk"] as const;

function configText(config: Record<string, unknown> | undefined, key: string): string {
  const value = config?.[key];
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function accountsOf(account: CompanyPaymentAccount | null): CompanyPaymentAccount[] {
  if (account?.accounts?.length) return account.accounts;
  if (account?.configured && account.id) return [account];
  return [];
}

function ProviderCard(props: {
  account: CompanyPaymentAccount;
  companyId: string;
  canManage: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const account = props.account;
  const provider = account.provider || "paymob";
  const [country, setCountry] = useState(account.country_code || "EG");
  const [mode, setMode] = useState<"test" | "live">(account.mode === "live" ? "live" : "test");
  const [methods, setMethods] = useState<string[]>(account.enabled_methods?.length ? account.enabled_methods : ["card"]);
  const [integrationId, setIntegrationId] = useState(configText(account.public_config, "integration_id"));
  const [iframeId, setIframeId] = useState(configText(account.public_config, "iframe_id"));
  const [priority, setPriority] = useState(String(account.priority ?? 100));
  const [apiKey, setApiKey] = useState("");
  const [hmacKey, setHmacKey] = useState("");
  const [webhookKey, setWebhookKey] = useState("");
  const [editing, setEditing] = useState(false);

  const providersQuery = useQuery({
    queryKey: ["company-payment-providers", country],
    queryFn: () => loadCountryPaymentProviders(country),
  });
  const selectedProvider = (providersQuery.data ?? []).find((item) => item.provider === provider) ?? null;
  const documentedCurrencies = selectedProvider?.documented_currencies ?? [];
  const webhookUrl = account.id ? companyPaymentWebhookUrl(props.companyId, provider, account.id) : null;
  const targetChanged = account.mode !== mode || account.country_code !== country;

  useEffect(() => {
    setCountry(account.country_code || "EG");
    setMode(account.mode === "live" ? "live" : "test");
    setMethods(account.enabled_methods?.length ? account.enabled_methods : ["card"]);
    setIntegrationId(configText(account.public_config, "integration_id"));
    setIframeId(configText(account.public_config, "iframe_id"));
    setPriority(String(account.priority ?? 100));
  }, [account]);

  const save = useMutation({
    mutationFn: async () => {
      const publicConfig: Record<string, unknown> = targetChanged ? {} : { ...(account.public_config ?? {}) };
      for (const [key, value] of [["integration_id", integrationId], ["iframe_id", iframeId]] as const) {
        if (value.trim()) publicConfig[key] = value.trim();
        else delete publicConfig[key];
      }
      await saveCompanyPaymentAccount({
        accountId: account.id,
        countryCode: country,
        provider,
        mode: provider === "sandbox" ? "test" : mode,
        methods,
        publicConfig,
        apiKey: apiKey.trim() || null,
        hmacSecret: provider === "stripe" ? null : hmacKey.trim() || null,
        webhookSecret: webhookKey.trim() || null,
      });
    },
    onSuccess: () => {
      setApiKey("");
      setHmacKey("");
      setWebhookKey("");
      setEditing(false);
      toast({ title: t("companyPayments.saved") });
      props.onChanged();
    },
    onError: (error: Error) => toast({ title: t("companyPayments.saveFailed"), description: error.message, variant: "destructive" }),
  });

  const verify = useMutation({
    mutationFn: () => verifyCompanyPaymentAccount(account.id ?? ""),
    onSuccess: (result) => {
      if (result.verified) toast({ title: t("companyPayments.verified") });
      else toast({ title: t("companyPayments.verifyFailed"), description: result.error ?? "payment_unavailable", variant: "destructive" });
      props.onChanged();
    },
    onError: (error: Error) => toast({ title: t("companyPayments.verifyFailed"), description: error.message, variant: "destructive" }),
  });

  const disconnect = useMutation({
    mutationFn: () => disconnectCompanyPaymentAccount(account.id ?? ""),
    onSuccess: () => {
      toast({ title: t("companyPayments.disconnected") });
      props.onChanged();
    },
    onError: (error: Error) => toast({ title: t("companyPayments.disconnectFailed"), description: error.message, variant: "destructive" }),
  });

  const savePriority = useMutation({
    mutationFn: () => setCompanyPaymentAccountPriority(account.id ?? "", Number(priority)),
    onSuccess: () => {
      toast({ title: t("companyPayments.prioritySaved") });
      props.onChanged();
    },
    onError: (error: Error) => toast({ title: t("companyPayments.saveFailed"), description: error.message, variant: "destructive" }),
  });

  const storedHint = (stored: boolean | undefined) =>
    stored && !targetChanged ? t("companyPayments.storedPlaceholder") : t("companyPayments.emptyPlaceholder");
  const statusLine = [
    account.connection_status === "disconnected" ? t("companyPayments.statuses.disconnected") : t("companyPayments.connected"),
    t(`companyPayments.statuses.${account.connection_status}`),
    account.mode === "live" ? t("companyPayments.liveMode") : t("companyPayments.testMode"),
  ].join(" / ");

  return (
    <section className="grid gap-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-base font-semibold">{t(`companyPayments.providers.${provider}`)}</h4>
          <p className="text-sm text-muted-foreground">{statusLine}</p>
        </div>
        <p className="text-sm">{t("companyPayments.priority")}: {account.priority ?? 100}</p>
      </div>
      <p className="text-sm text-muted-foreground">
        {t("companyPayments.documentedCurrencies")}: {documentedCurrencies.length ? documentedCurrencies.join(", ") : t("companyPayments.currenciesUnverified")}
      </p>
      {account.verified_currency ? <p className="text-sm">{t("companyPayments.verifiedCurrency")}: {account.verified_currency}</p> : null}
      <p className="text-sm">{t("companyPayments.methods")}: {(account.enabled_methods ?? []).map((method) => t(`companyPayments.methodNames.${method}`)).join(", ")}</p>
      {account.last_error ? <p className="text-sm text-destructive">{account.last_error}</p> : null}
      {webhookUrl ? (
        <div className="grid gap-1 text-sm">
          <p className="font-medium">{t("companyPayments.webhookUrl")}</p>
          <code className="break-all rounded-md border px-3 py-2" dir="ltr">{webhookUrl}</code>
        </div>
      ) : null}

      {editing ? (
        <div className="grid gap-4">
          <div className="grid gap-2 md:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={`country-${account.id}`}>{t("companyPayments.country")}</Label>
              <select
                id={`country-${account.id}`}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={country}
                disabled={!props.canManage}
                onChange={(event) => setCountry(event.target.value)}
              >
                {COUNTRIES.map((code) => (
                  <option key={code} value={code}>{t(`companyPayments.countries.${code}`)}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`mode-${account.id}`}>{t("companyPayments.mode")}</Label>
              <select
                id={`mode-${account.id}`}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={mode}
                disabled={!props.canManage || provider === "sandbox"}
                onChange={(event) => setMode(event.target.value === "live" ? "live" : "test")}
              >
                <option value="test">{t("companyPayments.test")}</option>
                <option value="live">{t("companyPayments.live")}</option>
              </select>
            </div>
          </div>
          {targetChanged ? <Alert><AlertDescription>{t("companyPayments.targetChanged")}</AlertDescription></Alert> : null}
          {METHODS.map((method) => (
            <label key={method} className="flex items-center justify-between gap-4 text-sm">
              <span>{t(`companyPayments.methodNames.${method}`)}</span>
              <Switch
                checked={methods.includes(method)}
                disabled={!props.canManage}
                onCheckedChange={(checked) => setMethods((current) => checked ? [...current, method] : current.filter((value) => value !== method))}
              />
            </label>
          ))}
          <p className="text-sm text-muted-foreground">{t("companyPayments.writeOnlyHint")}</p>
          {provider === "stripe" ? <p className="text-sm text-muted-foreground">{t("companyPayments.stripeHint")}</p> : null}
          <div className="grid gap-2">
            <Label htmlFor={`api-${account.id}`}>{provider === "stripe" ? t("companyPayments.stripeSecretKey") : t("companyPayments.apiKey")}</Label>
            <Input id={`api-${account.id}`} type="password" autoComplete="new-password" value={apiKey} placeholder={storedHint(account.has_api_key)} disabled={!props.canManage} onChange={(event) => setApiKey(event.target.value)} />
          </div>
          {provider === "stripe" ? null : (
            <div className="grid gap-2">
              <Label htmlFor={`hmac-${account.id}`}>{t("companyPayments.hmacKey")}</Label>
              <Input id={`hmac-${account.id}`} type="password" autoComplete="new-password" value={hmacKey} placeholder={storedHint(account.has_hmac_secret)} disabled={!props.canManage} onChange={(event) => setHmacKey(event.target.value)} />
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor={`webhook-${account.id}`}>{t("companyPayments.webhookKey")}</Label>
            <Input id={`webhook-${account.id}`} type="password" autoComplete="new-password" value={webhookKey} placeholder={storedHint(account.has_webhook_secret)} disabled={!props.canManage} onChange={(event) => setWebhookKey(event.target.value)} />
          </div>
          {provider === "paymob" ? (
            <div className="grid gap-3 md:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor={`integration-${account.id}`}>{t("companyPayments.integrationId")}</Label>
                <Input id={`integration-${account.id}`} value={integrationId} disabled={!props.canManage} onChange={(event) => setIntegrationId(event.target.value)} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`iframe-${account.id}`}>{t("companyPayments.iframeId")}</Label>
                <Input id={`iframe-${account.id}`} value={iframeId} disabled={!props.canManage} onChange={(event) => setIframeId(event.target.value)} />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {props.canManage ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1">
            <Label htmlFor={`priority-${account.id}`}>{t("companyPayments.priority")}</Label>
            <Input id={`priority-${account.id}`} className="w-24" inputMode="numeric" value={priority} onChange={(event) => setPriority(event.target.value)} />
          </div>
          <Button type="button" variant="outline" disabled={savePriority.isPending} onClick={() => savePriority.mutate()}>
            {t("companyPayments.savePriority")}
          </Button>
          <Button type="button" variant="outline" onClick={() => setEditing((value) => !value)}>
            {editing ? t("companyPayments.cancelEdit") : t("companyPayments.edit")}
          </Button>
          {editing ? (
            <Button type="button" disabled={save.isPending || methods.length === 0} onClick={() => save.mutate()}>
              {t("companyPayments.save")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" disabled={verify.isPending || !account.id || account.connection_status === "disconnected"} onClick={() => verify.mutate()}>
            {t("companyPayments.verify")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={disconnect.isPending || !account.id || account.connection_status === "disconnected"}
            onClick={() => {
              if (window.confirm(t("companyPayments.disconnectConfirm"))) disconnect.mutate();
            }}
          >
            {t("companyPayments.disconnect")}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("companyPayments.readOnly")}</p>
      )}
    </section>
  );
}

function ConnectCard(props: {
  provider: "paymob" | "stripe";
  canManage: boolean;
  defaultCountry: string;
  onChanged: () => void;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [country, setCountry] = useState(props.defaultCountry || "EG");
  const [mode, setMode] = useState<"test" | "live">("test");
  useEffect(() => {
    if (props.defaultCountry) setCountry(props.defaultCountry);
  }, [props.defaultCountry]);
  const [methods, setMethods] = useState<string[]>(["card"]);
  const [integrationId, setIntegrationId] = useState("");
  const [iframeId, setIframeId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hmacKey, setHmacKey] = useState("");
  const [webhookKey, setWebhookKey] = useState("");
  const providersQuery = useQuery({
    queryKey: ["company-payment-providers", country],
    queryFn: () => loadCountryPaymentProviders(country),
  });
  const selectedProvider = (providersQuery.data ?? []).find((item) => item.provider === props.provider) ?? null;

  const save = useMutation({
    mutationFn: async () => {
      const publicConfig: Record<string, unknown> = {};
      if (integrationId.trim()) publicConfig.integration_id = integrationId.trim();
      if (iframeId.trim()) publicConfig.iframe_id = iframeId.trim();
      await saveCompanyPaymentAccount({
        countryCode: country,
        provider: props.provider,
        mode: mode,
        methods,
        publicConfig,
        apiKey: apiKey.trim() || null,
        hmacSecret: props.provider === "stripe" ? null : hmacKey.trim() || null,
        webhookSecret: webhookKey.trim() || null,
      });
    },
    onSuccess: () => {
      setApiKey("");
      setHmacKey("");
      setWebhookKey("");
      toast({ title: t("companyPayments.saved") });
      props.onChanged();
    },
    onError: (error: Error) => toast({ title: t("companyPayments.saveFailed"), description: error.message, variant: "destructive" }),
  });

  if (!props.canManage) return null;

  return (
    <section className="grid gap-4 rounded-xl border border-dashed p-4">
      <h4 className="text-base font-semibold">{t("companyPayments.connectProvider", { provider: t(`companyPayments.providers.${props.provider}`) })}</h4>
      <p className="text-sm text-muted-foreground">{t("companyPayments.connectHint")}</p>
      <div className="grid gap-2 md:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={`connect-country-${props.provider}`}>{t("companyPayments.country")}</Label>
          <select
            id={`connect-country-${props.provider}`}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={country}
            onChange={(event) => setCountry(event.target.value)}
          >
            {COUNTRIES.map((code) => (
              <option key={code} value={code}>{t(`companyPayments.countries.${code}`)}</option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`connect-mode-${props.provider}`}>{t("companyPayments.mode")}</Label>
          <select
            id={`connect-mode-${props.provider}`}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={mode}
            onChange={(event) => setMode(event.target.value === "live" ? "live" : "test")}
          >
            <option value="test">{t("companyPayments.test")}</option>
            <option value="live">{t("companyPayments.live")}</option>
          </select>
        </div>
      </div>
      {selectedProvider && !selectedProvider.implemented ? <Alert><AlertDescription>{t("companyPayments.providerNotReady")}</AlertDescription></Alert> : null}
      <p className="text-sm text-muted-foreground">{t("companyPayments.writeOnlyHint")}</p>
      {props.provider === "stripe" ? <p className="text-sm text-muted-foreground">{t("companyPayments.stripeHint")}</p> : null}
      <Input type="password" autoComplete="new-password" value={apiKey} placeholder={props.provider === "stripe" ? t("companyPayments.stripeSecretKey") : t("companyPayments.apiKey")} onChange={(event) => setApiKey(event.target.value)} />
      {props.provider === "stripe" ? null : (
        <Input type="password" autoComplete="new-password" value={hmacKey} placeholder={t("companyPayments.hmacKey")} onChange={(event) => setHmacKey(event.target.value)} />
      )}
      <Input type="password" autoComplete="new-password" value={webhookKey} placeholder={t("companyPayments.webhookKey")} onChange={(event) => setWebhookKey(event.target.value)} />
      {props.provider === "paymob" ? (
        <div className="grid gap-3 md:grid-cols-2">
          <Input value={integrationId} placeholder={t("companyPayments.integrationId")} onChange={(event) => setIntegrationId(event.target.value)} />
          <Input value={iframeId} placeholder={t("companyPayments.iframeId")} onChange={(event) => setIframeId(event.target.value)} />
        </div>
      ) : null}
      {METHODS.map((method) => (
        <label key={method} className="flex items-center justify-between gap-4 text-sm">
          <span>{t(`companyPayments.methodNames.${method}`)}</span>
          <Switch checked={methods.includes(method)} onCheckedChange={(checked) => setMethods((current) => checked ? [...current, method] : current.filter((value) => value !== method))} />
        </label>
      ))}
      <Button type="button" disabled={save.isPending || methods.length === 0 || selectedProvider?.implemented !== true} onClick={() => save.mutate()}>
        {t("companyPayments.connectProvider", { provider: t(`companyPayments.providers.${props.provider}`) })}
      </Button>
    </section>
  );
}

function RoutingSettingsCard(props: { canManage: boolean; onCountryChange: (country: string) => void }) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: ["company-payment-routing"],
    queryFn: loadCompanyPaymentRoutingSettings,
  });
  const [country, setCountry] = useState("EG");
  const [defaultProvider, setDefaultProvider] = useState("");
  const [fallback, setFallback] = useState(true);
  const [enabled, setEnabled] = useState<string[]>([]);
  const [expiry, setExpiry] = useState("30");

  useEffect(() => {
    const settings = settingsQuery.data;
    if (!settings) return;
    const nextCountry = settings.business_country || "EG";
    setCountry(nextCountry);
    setDefaultProvider(settings.default_provider ?? "");
    setFallback(settings.automatic_fallback !== false);
    setEnabled(settings.enabled_providers ?? []);
    setExpiry(String(settings.link_expiry_minutes ?? 30));
    props.onCountryChange(nextCountry);
  }, [settingsQuery.data]);

  const save = useMutation({
    mutationFn: () => saveCompanyPaymentRoutingSettings({
      businessCountry: country,
      defaultProvider: defaultProvider || null,
      automaticFallback: fallback,
      enabledProviders: enabled,
      linkExpiryMinutes: Number(expiry) || 30,
    }),
    onSuccess: () => {
      toast({ title: t("companyPayments.routingSaved") });
      void queryClient.invalidateQueries({ queryKey: ["company-payment-routing"] });
      void queryClient.invalidateQueries({ queryKey: ["company-payment-recommendation"] });
    },
    onError: (error: Error) => toast({ title: t("companyPayments.saveFailed"), description: error.message, variant: "destructive" }),
  });

  return (
    <section className="grid gap-4 rounded-xl border p-4">
      <div className="grid gap-2 md:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="business-country">{t("companyPayments.businessCountry")}</Label>
          <select
            id="business-country"
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={country}
            disabled={!props.canManage}
            onChange={(event) => {
              setCountry(event.target.value);
              props.onCountryChange(event.target.value);
            }}
          >
            {COUNTRIES.map((code) => (
              <option key={code} value={code}>{t(`companyPayments.countries.${code}`)}</option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="default-provider">{t("companyPayments.defaultProvider")}</Label>
          <select
            id="default-provider"
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={defaultProvider}
            disabled={!props.canManage}
            onChange={(event) => setDefaultProvider(event.target.value)}
          >
            <option value="">{t("companyPayments.priorityOrder")}</option>
            <option value="paymob">{t("companyPayments.providers.paymob")}</option>
            <option value="stripe">{t("companyPayments.providers.stripe")}</option>
            <option value="sandbox">{t("companyPayments.providers.sandbox")}</option>
          </select>
        </div>
      </div>
      <label className="flex items-center justify-between gap-4 text-sm">
        <span>{t("companyPayments.automaticFallback")}</span>
        <Switch checked={fallback} disabled={!props.canManage} onCheckedChange={setFallback} />
      </label>
      {(["paymob", "stripe", "sandbox"] as const).map((provider) => (
        <label key={provider} className="flex items-center justify-between gap-4 text-sm">
          <span>{t("companyPayments.enabledProvider", { provider: t(`companyPayments.providers.${provider}`) })}</span>
          <Switch
            checked={enabled.length === 0 || enabled.includes(provider)}
            disabled={!props.canManage}
            onCheckedChange={(checked) => {
              setEnabled((current) => {
                const base = current.length === 0 ? ["paymob", "stripe", "sandbox"] : current;
                return checked ? [...new Set([...base, provider])] : base.filter((item) => item !== provider);
              });
            }}
          />
        </label>
      ))}
      <div className="grid gap-2 md:max-w-xs">
        <Label htmlFor="link-expiry">{t("companyPayments.linkExpiryMinutes")}</Label>
        <Input id="link-expiry" inputMode="numeric" value={expiry} disabled={!props.canManage} onChange={(event) => setExpiry(event.target.value)} />
      </div>
      {props.canManage ? (
        <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
          {t("companyPayments.saveRouting")}
        </Button>
      ) : null}
    </section>
  );
}

function PaymentLinksPanel(props: { companyId: string; canManage: boolean }) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const linksQuery = useQuery({
    queryKey: ["company-payment-links", props.companyId],
    queryFn: loadCompanyPaymentLinks,
  });
  const replace = useMutation({
    mutationFn: async (link: { module: string; order_id: string }): Promise<{ checkoutUrl: string }> => {
      if (link.module === "restaurant") {
        const created = await createRestaurantPaymentLink(props.companyId, link.order_id, true);
        return { checkoutUrl: created.checkoutUrl };
      }
      const created = await createCompanyPaymentLink({
        targetId: link.order_id,
        module: link.module === "reservations" ? "reservations" : "products",
        replace: true,
      });
      return { checkoutUrl: created.checkoutUrl ?? "" };
    },
    onSuccess: () => {
      toast({ title: t("companyPayments.linkReplaced") });
      void queryClient.invalidateQueries({ queryKey: ["company-payment-links", props.companyId] });
    },
    onError: (error: Error) => toast({ title: t("companyPayments.linkReplaceFailed"), description: error.message, variant: "destructive" }),
  });
  const links = linksQuery.data ?? [];

  if (linksQuery.error) return <Alert variant="destructive"><AlertDescription>{(linksQuery.error as Error).message}</AlertDescription></Alert>;
  if (!links.length) return <p className="text-sm text-muted-foreground">{t("companyPayments.noPaymentLinks")}</p>;

  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="min-w-full text-sm">
        <thead className="bg-muted/40 text-left">
          <tr>
            <th className="px-3 py-2">{t("companyPayments.linkId")}</th>
            <th className="px-3 py-2">{t("companyPayments.orderId")}</th>
            <th className="px-3 py-2">{t("companyPayments.customer")}</th>
            <th className="px-3 py-2">{t("companyPayments.amount")}</th>
            <th className="px-3 py-2">{t("companyPayments.provider")}</th>
            <th className="px-3 py-2">{t("companyPayments.paymentUrl")}</th>
            <th className="px-3 py-2">{t("companyPayments.createdAt")}</th>
            <th className="px-3 py-2">{t("companyPayments.expiresAt")}</th>
            <th className="px-3 py-2">{t("companyPayments.status")}</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {links.map((link) => (
            <tr key={link.id} className="border-t align-top">
              <td className="px-3 py-2 font-mono text-xs">{link.id}</td>
              <td className="px-3 py-2 font-mono text-xs">{link.order_id}</td>
              <td className="px-3 py-2">{link.customer ?? "—"}</td>
              <td className="px-3 py-2">{link.amount} {link.currency}</td>
              <td className="px-3 py-2">{t(`companyPayments.providers.${link.provider}`)}</td>
              <td className="px-3 py-2">
                {link.checkout_url && link.status === "pending" ? (
                  <a className="break-all text-primary underline" href={link.checkout_url} target="_blank" rel="noreferrer">{link.checkout_url}</a>
                ) : (link.checkout_url ?? "—")}
              </td>
              <td className="px-3 py-2">{new Date(link.created_at).toLocaleString()}</td>
              <td className="px-3 py-2">{new Date(link.expires_at).toLocaleString()}</td>
              <td className="px-3 py-2">
                {t(`companyPayments.linkStatuses.${link.status}`, { defaultValue: link.status })}
                {link.late_payment ? ` · ${t("companyPayments.latePayment")}` : ""}
                {link.reconciliation_required ? ` · ${t("companyPayments.reconciliationRequired")}` : ""}
              </td>
              <td className="px-3 py-2">
                {props.canManage && ["restaurant", "products", "reservations"].includes(link.module) && ["pending", "expired", "failed", "cancelled", "unknown"].includes(link.status) ? (
                  <Button type="button" variant="outline" disabled={replace.isPending} onClick={() => replace.mutate(link)}>
                    {t("companyPayments.replaceLink")}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CompanyPaymentsPage() {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const { company } = useAuth();
  const { hasPermission, isSuperAdmin } = useAuthUser();
  const canManage = isSuperAdmin || hasPermission("settings.edit");
  const companyId = company?.id ?? null;
  const [tab, setTab] = useState<"settings" | "links">("settings");
  const [businessCountry, setBusinessCountry] = useState("EG");

  const accountQuery = useQuery({
    queryKey: ["company-payment-account", companyId],
    enabled: Boolean(companyId),
    queryFn: loadCompanyPaymentAccount,
  });
  const recommendationQuery = useQuery({
    queryKey: ["company-payment-recommendation", businessCountry],
    enabled: Boolean(companyId),
    queryFn: () => loadCountryPaymentRecommendation(businessCountry),
  });
  const accounts = useMemo(() => accountsOf(accountQuery.data ?? null), [accountQuery.data]);
  const connectable = new Set(
    (recommendationQuery.data?.providers ?? [])
      .filter((item) => item.implemented && (item.provider === "paymob" || item.provider === "stripe"))
      .map((item) => item.provider),
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["company-payment-account", companyId] });
    void queryClient.invalidateQueries({ queryKey: ["company-payment-modules"] });
    void queryClient.invalidateQueries({ queryKey: ["company-payment-links", companyId] });
  };

  if (!companyId) return <p className="text-sm text-muted-foreground">{t("companyPayments.companyRequired")}</p>;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold">{t("companyPayments.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("companyPayments.subtitle")}</p>
      </div>
      <div className="flex gap-2">
        <Button type="button" variant={tab === "settings" ? "default" : "outline"} onClick={() => setTab("settings")}>
          {t("companyPayments.settingsTab")}
        </Button>
        <Button type="button" variant={tab === "links" ? "default" : "outline"} onClick={() => setTab("links")}>
          {t("companyPayments.linksTab")}
        </Button>
      </div>
      {tab === "links" ? <PaymentLinksPanel companyId={companyId} canManage={canManage} /> : (
        <>
          <RoutingSettingsCard canManage={canManage} onCountryChange={setBusinessCountry} />
          <PaymentGatewayRecommendation country={businessCountry} />
          {accountQuery.error ? <Alert variant="destructive"><AlertDescription>{(accountQuery.error as Error).message}</AlertDescription></Alert> : null}
          <p className="text-sm text-muted-foreground">{t("companyPayments.priorityHint")}</p>
          {accounts.map((account) => (
            <ProviderCard key={account.id ?? account.provider} account={account} companyId={companyId} canManage={canManage} onChanged={refresh} />
          ))}
          {connectable.has("paymob") ? (
            <ConnectCard provider="paymob" defaultCountry={businessCountry} canManage={canManage} onChanged={refresh} />
          ) : null}
          {connectable.has("stripe") ? (
            <ConnectCard provider="stripe" defaultCountry={businessCountry} canManage={canManage} onChanged={refresh} />
          ) : null}
        </>
      )}
    </div>
  );
}
