/**
 * Provider contract for restaurant merchant payments.
 *
 * Every call receives the restaurant's own credentials. Adapters never read
 * platform (SaaS billing) credentials from the environment, never log
 * credentials, and never see card numbers: card entry happens on the
 * provider's hosted page.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type RestaurantPaymentProviderKey = "paymob" | "sandbox" | "stripe";
export type RestaurantPaymentProviderCode = RestaurantPaymentProviderKey;

/** Decrypted by restaurant_payment_credentials_for_provider. Server memory only. */
export type RestaurantMerchantCredentials = {
  accountId: string;
  companyId: string;
  provider: RestaurantPaymentProviderKey;
  mode: "test" | "live";
  connectionStatus: string;
  /** Merchant-enabled methods. Hosted checkout currently uses the card method. */
  enabledMethods: string[];
  publicConfig: Record<string, unknown>;
  apiKey: string | null;
  hmacSecret: string | null;
  webhookSecret: string | null;
  /** Kept as the database string so microseconds survive the round trip. */
  updatedAt: string | null;
  /** Merchant country from the company payment account. Used for Paymob hosts. */
  countryCode?: string | null;
  /** Integration currency confirmed after a successful provider lookup. */
  verifiedCurrency?: string | null;
  /** Lower numbers win when more than one connected account can take the currency. */
  priority?: number | null;
  /** Company country derived from the company operational currency, when known. */
  companyCountry?: string | null;
};

export type RestaurantCheckoutRequest = {
  attemptId: string;
  orderNumber: string;
  amountCents: number;
  currency: string;
  expiresInSeconds: number;
  customer: { name: string | null; phone: string | null; email: string | null };
};

export type RestaurantCheckoutResult = {
  providerOrderRef: string | null;
  checkoutUrl: string;
};

export type RestaurantCheckoutCancelResult = {
  cancelled: boolean;
  reason: string;
};

export type RestaurantCheckoutReconcileResult = {
  outcome: "open" | "paid" | "none" | "unknown";
  providerOrderRef: string | null;
  checkoutUrl: string | null;
  providerTxnRef: string | null;
};

export type RestaurantCheckoutReconcileRequest = {
  attemptId: string;
  providerOrderRef: string | null;
  checkoutUrl: string | null;
};

export type RestaurantWebhookRequest = {
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, unknown>;
};

export type RestaurantProviderPaymentStatus =
  | "processing"
  | "paid"
  | "failed"
  | "expired"
  | "cancelled"
  | "refunded"
  | "partially_refunded";

export type RestaurantProviderPaymentEvent = {
  /** Unique within one merchant. The service namespaces it by company. */
  eventId: string;
  status: RestaurantProviderPaymentStatus;
  amount: number | null;
  currency: string | null;
  attemptId: string | null;
  providerOrderRef: string | null;
  providerTxnRef: string | null;
  /** Stored in payment history. No card data and no secrets. */
  payload: Record<string, unknown>;
};

export type RestaurantWebhookVerification =
  /** `event: null` is an authentic or irrelevant delivery that changes nothing. */
  | {
      ok: true;
      event: RestaurantProviderPaymentEvent | null;
      /** Signed failed refund child. Does not change the original capture by itself. */
      refundFailure?: {
        providerTxnRef: string;
        amount: number | null;
      } | null;
    }
  | { ok: false; reason: "invalid_signature" | "invalid_payload" | "missing_secret" };

export type RestaurantRefundRequest = {
  refundId: string;
  providerTxnRef: string;
  amountCents: number;
  currency: string;
};

export type RestaurantRefundResult =
  | { outcome: "succeeded"; providerRefundRef: string }
  | { outcome: "failed"; error: string }
  /** The provider may or may not have moved money. The refund stays pending. */
  | { outcome: "unknown" };

export interface RestaurantPaymentProvider {
  readonly key: RestaurantPaymentProviderKey;
  verifyAccount(
    credentials: RestaurantMerchantCredentials,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Paymob looks up the integration currency. Sandbox has no remote lookup. */
  readVerifiedCurrency?(credentials: RestaurantMerchantCredentials): Promise<string | null>;
  createCheckout(
    credentials: RestaurantMerchantCredentials,
    request: RestaurantCheckoutRequest,
  ): Promise<RestaurantCheckoutResult>;
  /** Invalidate an unpaid hosted session when the provider supports it. */
  cancelCheckout?(
    credentials: RestaurantMerchantCredentials,
    request: RestaurantCheckoutReconcileRequest,
  ): Promise<RestaurantCheckoutCancelResult>;
  /** Look up a checkout by provider reference or the attempt idempotency key. */
  reconcileCheckout?(
    credentials: RestaurantMerchantCredentials,
    request: RestaurantCheckoutReconcileRequest,
  ): Promise<RestaurantCheckoutReconcileResult>;
  verifyWebhook(
    credentials: RestaurantMerchantCredentials,
    request: RestaurantWebhookRequest,
  ): RestaurantWebhookVerification;
  refund(
    credentials: RestaurantMerchantCredentials,
    request: RestaurantRefundRequest,
  ): Promise<RestaurantRefundResult>;
}

/** Carries a stable code only. Provider response bodies are never attached. */
export class RestaurantPaymentProviderError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "RestaurantPaymentProviderError";
    this.code = code;
  }
}

export function hmacHex(algorithm: "sha256" | "sha512", secret: string, data: string | Buffer): string {
  return createHmac(algorithm, secret).update(data).digest("hex");
}

export function hexSignaturesMatch(expected: string, received: string): boolean {
  const left = Buffer.from(expected.toLowerCase(), "utf8");
  const right = Buffer.from(received.trim().toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function parseJsonObject(rawBody: Buffer): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(rawBody.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
