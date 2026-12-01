export type WhatsAppProviderKind = "meta_cloud" | "twilio" | "360dialog" | "evolution_api";

export type MetaWhatsAppConfig = {
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  webhookVerifyToken: string;
  apiVersion?: string;
  appSecret?: string;
  defaultLanguage: string;
};

export type WhatsAppOutboundMessage = {
  to: string;
  /** Null when sending session freeform text (Meta type: text). */
  templateKey: string | null;
  /** Null/empty → Meta type: text using fallbackText. Non-empty → type: template. */
  templateId: string | null;
  languageCode: string;
  bodyParameters: string[];
  fallbackText: string;
};

export type WhatsAppTransportSendResult = {
  messageId: string | null;
  provider: string;
};

export type WhatsAppTransportHealthResult = {
  ok: boolean;
  provider: string;
  latencyMs: number;
  error?: string;
};

/** Transport port — Meta Cloud API today; Twilio / 360dialog later. */
export interface WhatsAppTransport {
  readonly provider: WhatsAppProviderKind;
  send(message: WhatsAppOutboundMessage, config: MetaWhatsAppConfig): Promise<WhatsAppTransportSendResult>;
  healthCheck(config: MetaWhatsAppConfig): Promise<WhatsAppTransportHealthResult>;
}

export type RenderedWhatsAppMessage = {
  templateKey: string | null;
  templateId: string | null;
  languageCode: string;
  bodyParameters: string[];
  fallbackText: string;
};

export type WhatsAppDeliveryResult = {
  queueId: string;
  notificationId: string | null;
  companyId: string;
  provider: string;
  status: "completed" | "failed";
  durationMs: number;
  attempts: number;
  lastError: string | null;
  recipientPhone: string | null;
  messageId: string | null;
  templateKey: string | null;
  timestamp: string;
};

export type WhatsAppTokenStatus = "valid" | "expired" | "invalid" | "unknown" | "missing";

export type CompanyWhatsAppSettings = {
  companyId: string;
  enabled: boolean;
  provider: WhatsAppProviderKind;
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  webhookVerifyToken: string;
  apiVersion: string;
  appSecret: string;
  /** Persisted Meta Callback URL (public, non-secret). Empty = use env-derived default in UI. */
  webhookCallbackUrl: string;
  defaultLanguage: string;
  maxRetryCount: number;
  /**
   * Purpose → Meta template binding. Only bindings with approvalStatus "approved"
   * may be sent. Empty object means no transactional templates configured.
   */
  templateBindings: import("@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates").CompanyWhatsAppTemplateBindings;
  hasAccessToken: boolean;
  hasWebhookVerifyToken: boolean;
  hasAppSecret: boolean;
  tokenStatus: WhatsAppTokenStatus;
  tokenExpiresAt?: string | null;
  tokenCheckedAt?: string | null;
  lastSuccessfulSendAt?: string | null;
  lastAuthError?: string | null;
  lastAuthErrorAt?: string | null;
  lastAuthErrorCode?: number | null;
  updatedAt?: string;
};

export type RecipientPhoneValidation = {
  valid: boolean;
  normalized: string | null;
  error?: string;
};

export type RecipientOptInStatus = {
  optedIn: boolean;
  reason?: string;
};

export const WHATSAPP_PROVIDER = "meta_cloud" as const;

export const DEFAULT_WHATSAPP_MAX_RETRY = 3;

export const WHATSAPP_RETRY_BACKOFF_MS = [0, 30_000, 120_000, 300_000] as const;
