/**
 * When restaurant ordering is enabled on the conversation's WhatsApp, Messenger
 * or Instagram channel, offer the restaurant tools for that turn. Non-restaurant
 * channels stay unchanged. Commercial entitlement still requires the restaurants feature.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { RESTAURANT_ORDER_TOOL_KEYS } from "@workspace/ai-tool-router";
import {
  attachAgentEmployeeExecutionContext,
  readAgentEmployeeExecutionContext,
} from "@login-app/lib/ai-employees/utilities/agent-employee-execution-context.js";
import { registerConversationToolScope } from "@login-app/lib/ai-employees/utilities/tool-scope-context.js";

const SOCIAL_CHANNELS = new Set(["whatsapp", "messenger", "instagram"]);

export async function restaurantOrderingEnabledForConversation(
  client: SupabaseClient,
  companyId: string,
  conversationId: string,
): Promise<boolean> {
  const { data: conversation, error } = await client
    .from("conversations")
    .select("company_channel_id, channel_type")
    .eq("company_id", companyId)
    .eq("id", conversationId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error || !conversation) return false;
  const channelType = String(conversation.channel_type ?? "");
  const companyChannelId = String(conversation.company_channel_id ?? "").trim();
  if (!SOCIAL_CHANNELS.has(channelType) || !companyChannelId) return false;

  const { data: ordering, error: orderingError } = await client
    .from("restaurant_channel_ordering")
    .select("enabled")
    .eq("company_id", companyId)
    .eq("company_channel_id", companyChannelId)
    .maybeSingle();
  if (orderingError || ordering?.enabled !== true) return false;

  const { data: featureOn, error: featureError } = await client.rpc("is_feature_enabled", {
    p_company_id: companyId,
    p_feature_code: "restaurants",
  });
  if (featureError) return false;
  return featureOn === true;
}

export function mergeRestaurantToolKeys(allowedToolKeys: readonly string[]): string[] {
  const next = [...allowedToolKeys];
  for (const key of RESTAURANT_ORDER_TOOL_KEYS) {
    if (!next.includes(key)) next.push(key);
  }
  return next;
}

export function applyRestaurantToolsToPageContext(
  conversationId: string,
  pageContext: Record<string, unknown>,
): Record<string, unknown> {
  const executionContext = readAgentEmployeeExecutionContext(pageContext);
  if (!executionContext) return pageContext;
  const allowedToolKeys = mergeRestaurantToolKeys(executionContext.allowedToolKeys);
  const nextContext = Object.freeze({
    ...executionContext,
    allowedToolKeys: Object.freeze([...allowedToolKeys]),
    pageContext: Object.freeze({
      ...executionContext.pageContext,
      allowedToolKeys,
    }),
    employeeRuntime: Object.freeze({
      ...executionContext.employeeRuntime,
      pageContext: Object.freeze({
        ...executionContext.employeeRuntime.pageContext,
        allowedToolKeys,
      }),
    }),
  });
  registerConversationToolScope(conversationId, {
    allowedToolKeys,
    employeeId: nextContext.aiEmployeeId,
    showProductPrices: nextContext.employeeRuntime.pageContext?.showProductPrices === true,
  });
  return attachAgentEmployeeExecutionContext(
    { ...pageContext, allowedToolKeys },
    nextContext,
  );
}
