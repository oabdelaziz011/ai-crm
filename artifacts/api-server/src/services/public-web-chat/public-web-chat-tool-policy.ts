import type {
  RuntimeToolPort,
  RuntimeToolRouteInput,
  RuntimeToolRouteResult,
  ServiceContext,
} from "@workspace/ai-execution-engine";
import type { ChannelEmployeeRuntimePort } from "@workspace/channel-platform";
import {
  AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY,
  readAgentEmployeeExecutionContext,
  registerConversationToolScope,
  resolveActiveToolScope,
} from "../../platform/employee-runtime-bridge.js";

/**
 * Deny-by-default allowlist for anonymous public Web Chat visitors.
 * Everything else (customer/lead/ticket/invoice/booking record access, CRM search,
 * update/merge/import, create_customer/create_lead, workflow transfer) is blocked.
 */
export const PUBLIC_WEB_CHAT_ALLOWED_TOOL_KEYS = Object.freeze([
  "knowledge_search",
  "search_availability",
  "find_next_available",
  "recommend_appointment",
  "escalate_to_human",
  "queue_handoff",
  // DEMO Beta local E2E sales journey (catalog + COD order). CRM search/create remain denied.
  "search_products",
  "get_product_details",
  "validate_delivery_zone",
  "preview_sales_order",
  "create_sales_order",
  "list_customer_orders",
  "get_customer_order_status",
  "list_customer_orders_for_cancellation",
  "get_order_cancellation_eligibility",
  "confirm_order_cancellation",
] as const);

/**
 * Sales commercial tools that may be opted into per widget config.
 * Never added to the global public allowlist; still require employee assignment ∩
 * commercial entitlement ∩ registration (enforced upstream) and conversation scope
 * at route time.
 */
export const PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS = Object.freeze([
  "create_draft_quote",
  "request_send_quote",
  "list_demo_types",
  "create_demo_booking",
  "qualify_lead",
  "search_customer",
] as const);

/** Auditable Local DEMO journey marker already stored on LOCAL-E2E Sales Widget.config. */
export const PUBLIC_WEB_CHAT_LOCAL_E2E_SALES_JOURNEY = "LOCAL-E2E-SALES-JOURNEY";

const ALLOWED = new Set<string>(PUBLIC_WEB_CHAT_ALLOWED_TOOL_KEYS);
const OPT_IN = new Set<string>(PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS);

export const PUBLIC_WEB_CHAT_TOOL_DENIED_CODE = "PUBLIC_WEB_CHAT_TOOL_BLOCKED";

export type PublicWebChatChannelResolver = {
  isPublicWebChatChannel(companyChannelId: string): Promise<boolean>;
  isPublicWebChatConversation(conversationId: string): Promise<boolean>;
  /**
   * Optional: load widget.config for a company channel so prepare-time can apply
   * per-widget opt-in sales tools without hardcoding employee IDs.
   */
  resolveWidgetConfigByCompanyChannelId?(
    companyChannelId: string,
  ): Promise<Record<string, unknown> | null>;
};

/**
 * Resolve capped opt-in tool keys from widget.config.
 * - `localE2e: "LOCAL-E2E-SALES-JOURNEY"` unlocks the six Sales commercial tools.
 * - `enableAssignedSalesCommercialTools: true` does the same.
 * - `additionalAllowedToolKeys: string[]` may only add keys from the opt-in cap.
 * Unknown / unsafe keys are ignored.
 */
export function resolvePublicWebChatOptInToolKeys(
  widgetConfig: Record<string, unknown> | null | undefined,
): string[] {
  if (!widgetConfig || typeof widgetConfig !== "object") return [];
  const keys = new Set<string>();

  if (
    widgetConfig.localE2e === PUBLIC_WEB_CHAT_LOCAL_E2E_SALES_JOURNEY ||
    widgetConfig.enableAssignedSalesCommercialTools === true
  ) {
    for (const key of PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS) keys.add(key);
  }

  const extra = widgetConfig.additionalAllowedToolKeys;
  if (Array.isArray(extra)) {
    for (const raw of extra) {
      if (typeof raw !== "string") continue;
      const key = raw.trim();
      if (OPT_IN.has(key)) keys.add(key);
    }
  }

  return [...keys];
}

export function isPublicWebChatToolAllowed(toolKey: string): boolean {
  return ALLOWED.has(toolKey);
}

export function isPublicWebChatOptInSalesTool(toolKey: string): boolean {
  return OPT_IN.has(toolKey);
}

/**
 * Base allowlist ∪ (opt-in ∩ capped sales set). Assigned tools not in either stay out.
 */
export function filterPublicWebChatToolKeys(
  toolKeys: readonly string[],
  optInKeys: readonly string[] = [],
): string[] {
  const opted = new Set(
    optInKeys.map((key) => key.trim()).filter((key) => OPT_IN.has(key)),
  );
  return toolKeys.filter((toolKey) => ALLOWED.has(toolKey) || opted.has(toolKey));
}

/**
 * Route-time check: base allowlist always OK; opt-in sales tools only when already
 * present on the conversation's registered employee tool scope (set at prepare after
 * assignment ∩ commercial ∩ widget opt-in).
 */
export function isPublicWebChatToolAllowedForConversation(
  toolKey: string,
  conversationId: string | null | undefined,
): boolean {
  if (ALLOWED.has(toolKey)) return true;
  if (!OPT_IN.has(toolKey)) return false;
  if (!conversationId) return false;
  const scope = resolveActiveToolScope(conversationId);
  return scope?.allowedToolKeys.includes(toolKey) === true;
}

/** Narrows the frozen AI Employee execution context + page context to the public allowlist. */
export function restrictPageContextToPublicWebChat(
  pageContext: Record<string, unknown>,
  optInKeys: readonly string[] = [],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...pageContext, publicWebChat: true };
  if (Array.isArray(pageContext.allowedToolKeys)) {
    next.allowedToolKeys = filterPublicWebChatToolKeys(
      pageContext.allowedToolKeys as string[],
      optInKeys,
    );
  }
  const executionContext = readAgentEmployeeExecutionContext(pageContext);
  if (executionContext) {
    next[AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY] = Object.freeze({
      ...executionContext,
      allowedToolKeys: Object.freeze(
        filterPublicWebChatToolKeys(executionContext.allowedToolKeys, optInKeys),
      ),
    });
  }
  return next;
}

function deniedResult(toolKey: string): RuntimeToolRouteResult {
  return {
    executionId: `public-web-chat-denied-${Date.now()}`,
    toolKey,
    status: "failed",
    output: {
      denied: true,
      errorCode: PUBLIC_WEB_CHAT_TOOL_DENIED_CODE,
      reason: "This action is not available in public website chat.",
    },
    durationMs: 0,
    errorCode: PUBLIC_WEB_CHAT_TOOL_DENIED_CODE,
    errorMessage: "Tool is not available in public website chat.",
  };
}

/**
 * Route-time enforcement for public Web Chat conversations (authoritative).
 * Other channels pass through unchanged. Lookup failure fails closed.
 */
export function createPublicWebChatToolGuard(
  base: RuntimeToolPort,
  resolver: Pick<PublicWebChatChannelResolver, "isPublicWebChatConversation">,
): RuntimeToolPort {
  return {
    allowedToolKeys: () => base.allowedToolKeys(),
    listLlmTools: () => base.listLlmTools(),
    async route(ctx: ServiceContext, input: RuntimeToolRouteInput): Promise<RuntimeToolRouteResult> {
      if (!input.conversationId) return base.route(ctx, input);
      let isPublic: boolean;
      try {
        isPublic = await resolver.isPublicWebChatConversation(input.conversationId);
      } catch {
        return deniedResult(input.toolKey);
      }
      if (isPublic && !isPublicWebChatToolAllowedForConversation(input.toolKey, input.conversationId)) {
        return deniedResult(input.toolKey);
      }
      return base.route(ctx, input);
    },
  };
}

/** Prepare-time narrowing so the LLM is only offered public-safe tools. */
export function withPublicWebChatEmployeeToolPolicy(
  base: ChannelEmployeeRuntimePort,
  resolver: PublicWebChatChannelResolver,
): ChannelEmployeeRuntimePort {
  return {
    ...base,
    async prepareForConversation(input) {
      const prepared = await base.prepareForConversation(input);
      const companyChannelId =
        typeof input.basePageContext?.companyChannelId === "string"
          ? input.basePageContext.companyChannelId
          : null;
      if (!prepared || !companyChannelId) return prepared;
      let isPublicChannel = false;
      try {
        isPublicChannel = await resolver.isPublicWebChatChannel(companyChannelId);
      } catch {
        // Configuration lookup failure is public-safe: do not leave sales tools offered.
        isPublicChannel = true;
      }
      if (!isPublicChannel) return prepared;

      let optInKeys: string[] = [];
      if (typeof resolver.resolveWidgetConfigByCompanyChannelId === "function") {
        try {
          const widgetConfig = await resolver.resolveWidgetConfigByCompanyChannelId(companyChannelId);
          optInKeys = resolvePublicWebChatOptInToolKeys(widgetConfig);
        } catch {
          optInKeys = [];
        }
      }

      const pageContext = restrictPageContextToPublicWebChat(
        prepared.runtimeConfig.pageContext ?? {},
        optInKeys,
      );
      const executionContext = readAgentEmployeeExecutionContext(pageContext);
      if (executionContext) {
        registerConversationToolScope(input.conversationId, {
          allowedToolKeys: executionContext.allowedToolKeys,
          employeeId: executionContext.aiEmployeeId,
          showProductPrices: executionContext.employeeRuntime.pageContext?.showProductPrices === true,
        });
      }
      return {
        ...prepared,
        runtimeConfig: { ...prepared.runtimeConfig, pageContext },
      };
    },
  };
}
