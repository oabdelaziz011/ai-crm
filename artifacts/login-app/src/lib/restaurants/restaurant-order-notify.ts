import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";
import { supabase } from "@/lib/supabase";

export async function notifyRestaurantOrderStatus(orderId: string): Promise<{
  delivery_state?: string;
  event_key?: string | null;
  last_error?: string | null;
} | null> {
  const base = resolveAuthenticatedApiBase();
  if (!base || !orderId) return null;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${base}/restaurant-orders/${encodeURIComponent(orderId)}/status-message`, {
    method: "POST",
    headers,
    credentials: "include",
    body: "{}",
  });
  const payload = (await response.json().catch(() => ({}))) as {
    delivery_state?: string;
    event_key?: string | null;
    last_error?: string | null;
  };
  if (!response.ok) {
    throw new Error(typeof (payload as { error?: string }).error === "string"
      ? (payload as { error?: string }).error
      : "notification_load_failed");
  }
  return payload;
}
