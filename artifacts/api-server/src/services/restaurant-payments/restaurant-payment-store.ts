import type { RestaurantMerchantCredentials, RestaurantPaymentProviderCode } from "./restaurant-payment-provider.js";

export type RestaurantPaymentAttempt = {
  id: string;
  companyId: string;
  branchId: string;
  orderId: string;
  provider: RestaurantPaymentProviderCode;
  status: string;
  amount: number;
  currency: string;
  checkoutUrl: string | null;
  providerOrderRef: string | null;
  expiresAt: string;
};

export type RestaurantPaymentOrder = {
  id: string;
  companyId: string;
  branchId: string;
  orderNumber: string;
  displayNumber: number | null;
  total: number;
  currency: string;
  paymentStatus: string;
  paymentMethod: string | null;
  sourceChannel: string;
  guestContact: Record<string, unknown> | null;
};

export type RestaurantPaymentStore = {
  credentials(companyId: string): Promise<RestaurantMerchantCredentials | null>;
  markVerified(companyId: string, ok: boolean, error: string | null): Promise<void>;
  createAttempt(input: {
    companyId: string;
    orderId: string;
    idempotencyKey: string;
    currency?: string | null;
    expiresMinutes?: number;
  }): Promise<RestaurantPaymentAttempt>;
  setCheckout(attemptId: string, providerOrderRef: string, checkoutUrl: string): Promise<RestaurantPaymentAttempt>;
  applyWebhook(input: {
    companyId: string;
    provider: string;
    providerEventId: string;
    status: string;
    amount: number | null;
    currency: string | null;
    attemptId: string | null;
    orderId: string | null;
    providerOrderRef: string | null;
    providerTxnRef: string | null;
    payload: Record<string, unknown>;
  }): Promise<{ applied: boolean; reason: string | null }>;
  loadOrder(companyId: string, orderId: string): Promise<RestaurantPaymentOrder | null>;
  loadAttempt(attemptId: string): Promise<RestaurantPaymentAttempt | null>;
  receiptText(orderId: string): Promise<string | null>;
  findSocialConversation(orderId: string): Promise<{ conversationId: string; companyId: string; channel: string } | null>;
  findWebsiteChannel(orderId: string, companyId: string): Promise<{ conversationId: string } | null>;
  completeRefund(refundId: string, ok: boolean, providerRefundRef: string | null, error: string | null): Promise<void>;
  loadRefund(refundId: string): Promise<{
    id: string;
    companyId: string;
    orderId: string;
    amount: number;
    status: string;
    providerTxnRef: string | null;
  } | null>;
};
