import { createPaymobRestaurantPaymentProvider } from "./paymob-restaurant-payment-provider.js";
import type { RestaurantPaymentProvider } from "./restaurant-payment-provider.js";
import { createSandboxRestaurantPaymentProvider } from "./sandbox-restaurant-payment-provider.js";
import { createStripeRestaurantPaymentProvider } from "./stripe-restaurant-payment-provider.js";

export type RestaurantPaymentProviderRegistry = {
  get(key: unknown): RestaurantPaymentProvider | null;
};

/** Public origin of this API, used for links that leave the server. Not a credential. */
export function resolveRestaurantPaymentPublicBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.PUBLIC_API_BASE_URL || env.API_PUBLIC_ORIGIN || env.VITE_API_SERVER_URL || "")
    .trim()
    .replace(/\/+$/, "");
}

export function createRestaurantPaymentProviderRegistry(
  options: { fetchImpl?: typeof fetch; publicBaseUrl?: string } = {},
): RestaurantPaymentProviderRegistry {
  const providers = new Map<string, RestaurantPaymentProvider>(
    [
      createPaymobRestaurantPaymentProvider({ fetchImpl: options.fetchImpl }),
      createSandboxRestaurantPaymentProvider({
        publicBaseUrl: options.publicBaseUrl ?? resolveRestaurantPaymentPublicBaseUrl(),
      }),
      createStripeRestaurantPaymentProvider({ fetchImpl: options.fetchImpl }),
    ].map((provider) => [provider.key, provider]),
  );
  return {
    get: (key) => (typeof key === "string" ? (providers.get(key) ?? null) : null),
  };
}
