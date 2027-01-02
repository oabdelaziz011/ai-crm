/**
 * Shared payment eligibility. Restaurant, products, and reservations open online
 * checkout only when the connected verified provider supports the snapshotted
 * transaction currency. Amounts are never converted.
 */
import type {
  RestaurantMerchantCredentials,
  RestaurantPaymentProvider,
  RestaurantPaymentProviderKey,
} from "../restaurant-payments/restaurant-payment-provider.js";

export type PaymentRoutingFailure =
  | "currency_unsupported"
  | "payment_unavailable"
  | "payment_provider_unavailable"
  | "default_provider_unavailable";

export class PaymentRoutingError extends Error {
  readonly code: PaymentRoutingFailure;
  constructor(code: PaymentRoutingFailure) {
    super(code);
    this.name = "PaymentRoutingError";
    this.code = code;
  }
}

const PAYMOB_HOSTS: Record<string, string> = {
  EG: "https://accept.paymob.com/api",
  SA: "https://ksa.paymob.com/api",
  AE: "https://uae.paymob.com/api",
  OM: "https://oman.paymob.com/api",
};

const PAYMOB_DOCUMENTED_CURRENCIES: Record<string, readonly string[]> = {
  EG: ["EGP"],
  SA: ["SAR"],
  AE: ["AED"],
  OM: ["OMR"],
};

/** Stripe merchant accounts are limited to countries Stripe lists as supported. */
const STRIPE_MERCHANT_COUNTRIES = new Set(["AE", "US", "GB", "DE", "FR"]);

export function normalizePaymentCurrency(value: unknown): string | null {
  const currency = String(value ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

export function paymobApiBaseUrl(countryCode: string | null | undefined): string {
  const country = String(countryCode ?? "EG").trim().toUpperCase();
  return PAYMOB_HOSTS[country] ?? PAYMOB_HOSTS.EG;
}

export function documentedPaymobCurrencies(countryCode: string | null | undefined): readonly string[] {
  const country = String(countryCode ?? "").trim().toUpperCase();
  return PAYMOB_DOCUMENTED_CURRENCIES[country] ?? [];
}

function recordedSandboxCurrencies(credentials: RestaurantMerchantCredentials): string[] {
  const configured = credentials.publicConfig.supported_currencies;
  const recorded = Array.isArray(configured)
    ? configured.map((item) => normalizePaymentCurrency(item)).filter((item): item is string => Boolean(item))
    : [];
  const verified = normalizePaymentCurrency(credentials.verifiedCurrency);
  if (verified && !recorded.includes(verified)) recorded.push(verified);
  return recorded;
}

function merchantCountry(credentials: RestaurantMerchantCredentials): string {
  const country = String(credentials.countryCode ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(country) ? country : "EG";
}

export async function assertCheckoutEligible(input: {
  credentials: RestaurantMerchantCredentials;
  currency: unknown;
  provider: RestaurantPaymentProvider;
  storeVerifiedCurrency?: (currency: string) => Promise<void>;
}): Promise<{ provider: RestaurantPaymentProviderKey; currency: string }> {
  const currency = normalizePaymentCurrency(input.currency);
  if (!currency) throw new PaymentRoutingError("currency_unsupported");

  const { credentials, provider } = input;
  if (provider.key !== credentials.provider) throw new PaymentRoutingError("payment_unavailable");
  if (credentials.connectionStatus !== "verified") throw new PaymentRoutingError("payment_unavailable");
  if (!credentials.enabledMethods.includes("card")) throw new PaymentRoutingError("payment_unavailable");

  if (credentials.provider === "sandbox") {
    if (credentials.mode !== "test") throw new PaymentRoutingError("currency_unsupported");
    const recorded = recordedSandboxCurrencies(credentials);
    if (recorded.length > 0 && !recorded.includes(currency)) {
      throw new PaymentRoutingError("currency_unsupported");
    }
    return { provider: "sandbox", currency };
  }

  if (credentials.provider === "stripe") {
    if (credentials.mode !== "test" && credentials.mode !== "live") throw new PaymentRoutingError("payment_unavailable");
    const stripeCountry = merchantCountry(credentials);
    if (!STRIPE_MERCHANT_COUNTRIES.has(stripeCountry)) throw new PaymentRoutingError("payment_unavailable");
    let verified = normalizePaymentCurrency(credentials.verifiedCurrency);
    if (!verified) {
      if (!provider.readVerifiedCurrency) throw new PaymentRoutingError("currency_unsupported");
      try {
        verified = normalizePaymentCurrency(await provider.readVerifiedCurrency(credentials));
      } catch {
        throw new PaymentRoutingError("payment_provider_unavailable");
      }
      if (!verified) throw new PaymentRoutingError("payment_provider_unavailable");
      if (input.storeVerifiedCurrency) {
        try {
          await input.storeVerifiedCurrency(verified);
        } catch {
          // The checkout decision uses the currency just confirmed with Stripe.
        }
      }
    }
    if (verified !== currency) throw new PaymentRoutingError("currency_unsupported");
    return { provider: "stripe", currency };
  }

  if (credentials.provider !== "paymob") throw new PaymentRoutingError("payment_unavailable");
  if (credentials.mode !== "test" && credentials.mode !== "live") {
    throw new PaymentRoutingError("payment_unavailable");
  }

  const country = merchantCountry(credentials);
  const companyCountry = String(credentials.companyCountry ?? "").trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(companyCountry) && country !== companyCountry) {
    throw new PaymentRoutingError("currency_unsupported");
  }
  const documented = documentedPaymobCurrencies(country);
  if (documented.length === 0 || !documented.includes(currency)) {
    throw new PaymentRoutingError("currency_unsupported");
  }

  let verified = normalizePaymentCurrency(credentials.verifiedCurrency);
  if (!verified) {
    if (!provider.readVerifiedCurrency) throw new PaymentRoutingError("currency_unsupported");
    try {
      verified = normalizePaymentCurrency(await provider.readVerifiedCurrency(credentials));
    } catch {
      throw new PaymentRoutingError("payment_provider_unavailable");
    }
    if (!verified) throw new PaymentRoutingError("payment_provider_unavailable");
    if (input.storeVerifiedCurrency) {
      try {
        await input.storeVerifiedCurrency(verified);
      } catch {
        // The checkout decision uses the currency just confirmed with the provider.
      }
    }
  }

  if (verified !== currency) throw new PaymentRoutingError("currency_unsupported");
  return { provider: "paymob", currency };
}

function accountPriority(credentials: RestaurantMerchantCredentials): number {
  const priority = Number(credentials.priority);
  return Number.isFinite(priority) ? priority : 100;
}

export type PaymentRoutingSettings = {
  defaultProvider?: string | null;
  automaticFallback?: boolean;
  enabledProviders?: string[] | null;
  linkExpiryMinutes?: number;
};

export function paymentRoutingSettingsFromRow(value: unknown): PaymentRoutingSettings {
  const row = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const enabled = Array.isArray(row.enabled_providers) ? row.enabled_providers.map((item) => String(item)) : [];
  const expiry = Number(row.link_expiry_minutes);
  return {
    defaultProvider: typeof row.default_provider === "string" ? row.default_provider : null,
    automaticFallback: row.automatic_fallback !== false,
    enabledProviders: enabled,
    linkExpiryMinutes: Number.isFinite(expiry) ? Math.min(1440, Math.max(5, Math.trunc(expiry))) : 30,
  };
}

async function firstEligible(
  accounts: RestaurantMerchantCredentials[],
  input: {
    currency: string;
    providerFor: (key: RestaurantPaymentProviderKey) => RestaurantPaymentProvider | null;
    storeVerifiedCurrency?: (credentials: RestaurantMerchantCredentials, currency: string) => Promise<void>;
  },
): Promise<{ selected: RestaurantMerchantCredentials | null; providerUnavailable: boolean; currencyRejected: boolean }> {
  let providerUnavailable = false;
  let currencyRejected = false;
  for (const credentials of accounts) {
    const provider = input.providerFor(credentials.provider);
    if (!provider) continue;
    try {
      await assertCheckoutEligible({
        credentials,
        currency: input.currency,
        provider,
        storeVerifiedCurrency: input.storeVerifiedCurrency
          ? (verified) => input.storeVerifiedCurrency!(credentials, verified)
          : undefined,
      });
      return { selected: credentials, providerUnavailable, currencyRejected };
    } catch (error) {
      if (error instanceof PaymentRoutingError && error.code === "payment_provider_unavailable") {
        providerUnavailable = true;
      } else if (error instanceof PaymentRoutingError && error.code === "currency_unsupported") {
        currencyRejected = true;
      }
    }
  }
  return { selected: null, providerUnavailable, currencyRejected };
}

/** Picks the eligible default provider, then priority. Never chooses at random. */
export async function selectEligibleAccount(input: {
  accounts: RestaurantMerchantCredentials[];
  currency: unknown;
  providerFor: (key: RestaurantPaymentProviderKey) => RestaurantPaymentProvider | null;
  storeVerifiedCurrency?: (credentials: RestaurantMerchantCredentials, currency: string) => Promise<void>;
  settings?: PaymentRoutingSettings;
}): Promise<RestaurantMerchantCredentials> {
  const currency = normalizePaymentCurrency(input.currency);
  if (!currency) throw new PaymentRoutingError("currency_unsupported");

  const enabled = (input.settings?.enabledProviders ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean);
  const ordered = [...input.accounts]
    .filter((account) => enabled.length === 0 || enabled.includes(account.provider))
    .sort((left, right) => {
      const priority = accountPriority(left) - accountPriority(right);
      return priority !== 0 ? priority : left.accountId.localeCompare(right.accountId);
    });

  const defaultProvider = String(input.settings?.defaultProvider ?? "").trim().toLowerCase();
  const fallback = input.settings?.automaticFallback !== false;
  const lookup = {
    currency,
    providerFor: input.providerFor,
    storeVerifiedCurrency: input.storeVerifiedCurrency,
  };

  if (defaultProvider) {
    const preferred = await firstEligible(
      ordered.filter((account) => account.provider === defaultProvider),
      lookup,
    );
    if (preferred.selected) return preferred.selected;
    if (!fallback) throw new PaymentRoutingError("default_provider_unavailable");
    const alternative = await firstEligible(
      ordered.filter((account) => account.provider !== defaultProvider),
      lookup,
    );
    if (alternative.selected) return alternative.selected;
    if (preferred.providerUnavailable || alternative.providerUnavailable) {
      throw new PaymentRoutingError("payment_provider_unavailable");
    }
    if (preferred.currencyRejected || alternative.currencyRejected) {
      throw new PaymentRoutingError("currency_unsupported");
    }
    throw new PaymentRoutingError("default_provider_unavailable");
  }

  const selected = await firstEligible(ordered, lookup);
  if (selected.selected) return selected.selected;
  if (selected.providerUnavailable) throw new PaymentRoutingError("payment_provider_unavailable");
  if (selected.currencyRejected) throw new PaymentRoutingError("currency_unsupported");
  throw new PaymentRoutingError("payment_unavailable");
}
