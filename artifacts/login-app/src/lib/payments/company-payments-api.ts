import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";
import { supabase } from "@/lib/supabase";

export type CompanyPaymentAccount = {
  configured: boolean;
  id?: string;
  country_code?: string;
  provider?: string;
  mode?: "test" | "live";
  connection_status: "disconnected" | "pending" | "verified" | "failed";
  enabled_methods: string[];
  public_config: Record<string, unknown>;
  has_api_key: boolean;
  has_hmac_secret: boolean;
  has_webhook_secret: boolean;
  last_verified_at?: string | null;
  last_error?: string | null;
  verified_currency?: string | null;
  preferred_provider?: string | null;
  priority?: number;
  accounts?: CompanyPaymentAccount[];
};

export type CompanyPaymentModules = {
  verified: boolean;
  restaurant: boolean;
  products: boolean;
  reservations: boolean;
};

export type CountryPaymentProvider = {
  provider: string;
  implemented: boolean;
  recommended?: boolean;
  documented_currencies?: string[];
  methods?: string[];
  sandbox_available?: boolean;
  api_region?: string | null;
  display_name?: string;
  onboarding_requirements?: string | null;
  availability_reason?: string | null;
};

export type CountryPaymentRecommendation = {
  country_code: string | null;
  country_name?: string | null;
  default_currency?: string | null;
  recommended_provider?: string | null;
  providers: CountryPaymentProvider[];
  reason?: string | null;
};

export type CompanyPaymentRoutingSettings = {
  business_country: string | null;
  default_provider: string | null;
  automatic_fallback: boolean;
  enabled_providers: string[];
  link_expiry_minutes: number;
};

export type CompanyPaymentLink = {
  id: string;
  module: string;
  order_id: string;
  customer: string | null;
  amount: number;
  currency: string;
  provider: string;
  account_id: string;
  checkout_url: string | null;
  created_at: string;
  expires_at: string;
  status: string;
  provider_order_ref?: string | null;
  provider_txn_ref?: string | null;
  late_payment?: boolean;
  reconciliation_required?: boolean;
  checkout_outcome?: string | null;
};

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export function loadCompanyPaymentAccount() {
  return rpc<CompanyPaymentAccount>("company_payment_account_get");
}

export function saveCompanyPaymentAccount(input: {
  accountId?: string | null;
  countryCode: string;
  provider: string;
  mode: "test" | "live";
  methods: string[];
  publicConfig: Record<string, unknown>;
  apiKey: string | null;
  hmacSecret: string | null;
  webhookSecret: string | null;
}) {
  return rpc<CompanyPaymentAccount>("company_payment_account_save", {
    p_country_code: input.countryCode,
    p_provider: input.provider,
    p_mode: input.mode,
    p_enabled_methods: input.methods,
    p_public_config: input.publicConfig,
    p_api_key: input.apiKey,
    p_hmac_secret: input.hmacSecret,
    p_webhook_secret: input.webhookSecret,
    p_account_id: input.accountId ?? null,
  });
}

export function disconnectCompanyPaymentAccount(accountId: string) {
  return rpc<CompanyPaymentAccount>("company_payment_account_disconnect", { p_account_id: accountId });
}

export function setCompanyPaymentAccountPriority(accountId: string, priority: number) {
  return rpc<CompanyPaymentAccount>("company_payment_account_set_priority", {
    p_account_id: accountId,
    p_priority: priority,
  });
}

export function loadCountryPaymentProviders(countryCode: string) {
  return rpc<CountryPaymentProvider[]>("company_payment_providers_for_country", { p_country_code: countryCode });
}

export function loadCountryPaymentRecommendation(country: string) {
  return rpc<CountryPaymentRecommendation>("company_payment_recommend_for_country", { p_country: country });
}

export function loadCompanyPaymentRoutingSettings() {
  return rpc<CompanyPaymentRoutingSettings>("company_payment_routing_settings_get");
}

export function saveCompanyPaymentRoutingSettings(input: {
  businessCountry: string;
  defaultProvider: string | null;
  automaticFallback: boolean;
  enabledProviders: string[];
  linkExpiryMinutes: number;
}) {
  return rpc<CompanyPaymentRoutingSettings>("company_payment_routing_settings_save", {
    p_business_country: input.businessCountry,
    p_default_provider: input.defaultProvider,
    p_automatic_fallback: input.automaticFallback,
    p_enabled_providers: input.enabledProviders,
    p_link_expiry_minutes: input.linkExpiryMinutes,
  });
}

export function loadCompanyPaymentLinks() {
  return rpc<CompanyPaymentLink[]>("company_payment_links_list");
}

export function loadCompanyPaymentModules() {
  return rpc<CompanyPaymentModules>("company_payment_modules_get");
}

export function saveCompanyPaymentModule(module: "restaurant" | "products" | "reservations", enabled: boolean) {
  return rpc<CompanyPaymentModules>("company_payment_module_save", { p_module: module, p_enabled: enabled });
}

export async function loadPublicPaymentOptions(slug: string) {
  const { data, error } = await supabase.rpc("website_public_payment_options", { p_slug: slug });
  if (error) throw new Error(error.message);
  const row = data && typeof data === "object" ? data as Record<string, unknown> : {};
  return {
    restaurant: row.restaurant === true,
    products: row.products === true,
    reservations: row.reservations === true,
  };
}

export async function createCompanyPaymentLink(input: {
  targetId: string;
  module: "products" | "reservations";
  replace?: boolean;
}) {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API_SERVER_NOT_CONFIGURED");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
  const response = await fetch(`${base}/company-payments/orders/${encodeURIComponent(input.targetId)}/payment-link`, {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify({ module: input.module, replace: input.replace === true }),
  });
  const payload = await response.json().catch(() => ({})) as { checkoutUrl?: string; code?: string; error?: string };
  if (!response.ok || !payload.checkoutUrl) throw new Error(payload.code ?? payload.error ?? `request_failed_${response.status}`);
  return payload;
}

export async function verifyCompanyPaymentAccount(accountId: string) {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API_SERVER_NOT_CONFIGURED");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
  const response = await fetch(`${base}/company-payments/account/verify`, {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify({ accountId }),
  });
  const payload = await response.json().catch(() => ({})) as { verified?: boolean; error?: string; code?: string };
  if (!response.ok) throw new Error(payload.code ?? payload.error ?? `request_failed_${response.status}`);
  return payload;
}

export function companyPaymentWebhookUrl(companyId: string, provider: string, accountId?: string | null): string | null {
  const base = resolveAuthenticatedApiBase();
  if (!base) return null;
  const absolute = base.startsWith("http") ? base : `${window.location.origin}${base}`;
  const suffix = accountId ? `/${accountId}` : "";
  return `${absolute}/restaurant-payments/webhooks/${provider}/${companyId}${suffix}`;
}

export async function startPublicCompanyCheckout(input: {
  path: "shop-checkout" | "booking-checkout";
  slug: string;
  targetId: string;
  phone: string;
}): Promise<string> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API_SERVER_NOT_CONFIGURED");
  const response = await fetch(`${base}/public/company-payments/${input.path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slug: input.slug, targetId: input.targetId, phone: input.phone }),
  });
  const payload = await response.json().catch(() => ({})) as { checkoutUrl?: string; error?: string };
  if (!response.ok || !payload.checkoutUrl) throw new Error(payload.error ?? "payment_unavailable");
  return payload.checkoutUrl;
}
