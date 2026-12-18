import type { SupabaseClient } from "@supabase/supabase-js";
import {
  detectCustomerSpokenLanguage,
  type SalesOrderMessageLang,
} from "./sales-order-whatsapp-copy";

/** Latest clear language from the customer's incoming WhatsApp messages. */
export async function loadCustomerSpokenLanguage(
  client: SupabaseClient,
  conversationId: string | null | undefined,
): Promise<SalesOrderMessageLang | null> {
  const id = String(conversationId ?? "").trim();
  if (!id) return null;
  const { data, error } = await client
    .from("conversation_messages")
    .select("content, message_type, created_at")
    .eq("conversation_id", id)
    .eq("message_type", "incoming")
    .order("created_at", { ascending: false })
    .limit(30);
  if (error || !data?.length) return null;
  const texts = [...data]
    .reverse()
    .map((row) => String((row as { content?: string | null }).content ?? ""));
  return detectCustomerSpokenLanguage(texts);
}
