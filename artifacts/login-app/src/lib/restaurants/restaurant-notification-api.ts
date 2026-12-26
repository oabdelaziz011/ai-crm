import { supabase } from "@/lib/supabase";
import {
  isAuthenticatedApiConfigured,
  resolveAuthenticatedApiBase,
} from "@/lib/api-server/normalize-api-base";

export type RestaurantNotificationJob = {
  purpose_key: string;
  language_code: string;
  state: string;
  last_error: string | null;
  last_error_code: string | null;
  updated_at: string | null;
  attempt_count: number;
};

export type RestaurantNotificationProviderStatus = {
  companyId: string;
  activeProvider: "meta_cloud" | "evolution_api" | "none";
  connectionState: "connected" | "disconnected" | "incomplete" | "invalid" | "expired" | "missing";
  meta: {
    configured: boolean;
    connected: boolean;
    enabled: boolean;
    hasPhoneNumberId: boolean;
    hasWabaId: boolean;
    hasAccessToken: boolean;
    tokenStatus: string;
    lastAuthError: string | null;
  };
  evolution: {
    configured: boolean;
    enabled: boolean;
    connectionState: string;
    lastError: string | null;
  };
  jobs: RestaurantNotificationJob[];
  embeddedSignup: { serverEnabled: boolean };
  missingSteps: string[];
};

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function restaurantNotificationRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("VITE_API_SERVER_URL is not configured");
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...(await authHeaders()), ...(init?.headers ?? {}) },
    credentials: "include",
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!response.ok) {
    throw new Error(payload.message ?? payload.error ?? `Restaurant notification API failed (${response.status})`);
  }
  return payload;
}

export function fetchRestaurantNotificationProviderStatus(): Promise<RestaurantNotificationProviderStatus> {
  return restaurantNotificationRequest("/restaurant/notifications/provider-status");
}

export function validateRestaurantNotificationConnection() {
  return restaurantNotificationRequest<{
    ok: boolean;
    provider: string;
    connectionState: string;
    tokenStatus: string;
    phoneNumberBelongsToWaba: boolean | null;
    error: string | null;
  }>("/restaurant/notifications/validate-connection", { method: "POST", body: "{}" });
}

export function reconcileRestaurantNotificationTemplates() {
  return restaurantNotificationRequest<{
    status: string;
    queued: number;
    requiredPurposes: string[];
    reason: string | null;
  }>("/restaurant/notifications/templates/reconcile", { method: "POST", body: "{}" });
}

export function retryFailedRestaurantNotificationTemplates() {
  return restaurantNotificationRequest<{ retried: number; status: string }>(
    "/restaurant/notifications/templates/retry-failed",
    { method: "POST", body: "{}" },
  );
}

export function isRestaurantNotificationApiConfigured(): boolean {
  return isAuthenticatedApiConfigured();
}
