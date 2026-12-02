import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RuntimeToolPort, RuntimeToolRouteInput, ServiceContext } from "@workspace/ai-execution-engine";
import type { ChannelEmployeeRuntimePort } from "@workspace/channel-platform";
import {
  AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY,
  clearConversationToolScope,
  readAgentEmployeeExecutionContext,
  registerConversationToolScope,
  resolveActiveToolScope,
} from "../../platform/employee-runtime-bridge.js";
import {
  PUBLIC_WEB_CHAT_ALLOWED_TOOL_KEYS,
  PUBLIC_WEB_CHAT_LOCAL_E2E_SALES_JOURNEY,
  PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS,
  PUBLIC_WEB_CHAT_TOOL_DENIED_CODE,
  createPublicWebChatToolGuard,
  filterPublicWebChatToolKeys,
  resolvePublicWebChatOptInToolKeys,
  restrictPageContextToPublicWebChat,
  withPublicWebChatEmployeeToolPolicy,
} from "./public-web-chat-tool-policy.js";

const UNSAFE_TOOLS = [
  "search_customers",
  "get_customer",
  "update_customer",
  "merge_customers",
  "import_customers",
  "create_customer",
  "create_lead",
  "search_leads",
  "get_invoice",
  "search_invoices",
  "get_ticket",
  "search_tickets",
  "get_booking",
  "crm_lookup",
  "internal_search",
  "transfer_workflow",
  "create_draft_quote",
  "request_send_quote",
  "qualify_lead",
  "list_demo_types",
  "search_demo_availability",
  "find_next_demo",
  "create_demo_booking",
];

const ctx = {} as ServiceContext;

function createBaseToolPort() {
  const routed: string[] = [];
  const port: RuntimeToolPort = {
    allowedToolKeys: () => [...UNSAFE_TOOLS, ...PUBLIC_WEB_CHAT_ALLOWED_TOOL_KEYS],
    listLlmTools: () => [],
    async route(_ctx, input: RuntimeToolRouteInput) {
      routed.push(input.toolKey);
      return {
        executionId: "x",
        toolKey: input.toolKey,
        status: "completed",
        output: {},
        durationMs: 1,
        errorCode: null,
        errorMessage: null,
      };
    },
  };
  return { port, routed };
}

const resolver = {
  async isPublicWebChatConversation(id: string) {
    if (id === "broken") throw new Error("db down");
    return id.startsWith("public-");
  },
  async isPublicWebChatChannel(id: string) {
    return id === "widget-channel";
  },
};

function executionContext(allowedToolKeys: string[]) {
  return Object.freeze({
    aiEmployeeId: "employee-1",
    allowedToolKeys: Object.freeze([...allowedToolKeys]),
    employeeRuntime: {},
    providerConnectionId: "provider-1",
    executionPolicy: {},
    knowledgeRetrieval: null,
    pageContext: {},
  });
}

describe("29. Public Web Chat tool policy", () => {
  it("allowlist contains no customer/CRM/record/import/merge/update tools", () => {
    for (const tool of UNSAFE_TOOLS) {
      assert.equal((PUBLIC_WEB_CHAT_ALLOWED_TOOL_KEYS as readonly string[]).includes(tool), false, tool);
    }
    assert.deepEqual(
      filterPublicWebChatToolKeys([...UNSAFE_TOOLS, "knowledge_search", "search_products", "create_sales_order"]),
      ["knowledge_search", "search_products", "create_sales_order"],
    );
  });

  it("route-time guard blocks unsafe tools on public web chat conversations", async () => {
    const { port, routed } = createBaseToolPort();
    const guarded = createPublicWebChatToolGuard(port, resolver);
    for (const toolKey of UNSAFE_TOOLS) {
      const result = await guarded.route(ctx, {
        conversationId: "public-1",
        toolKey,
        input: { query: "someone else" },
        triggeredBy: "llm",
      } as RuntimeToolRouteInput);
      assert.equal(result.status, "failed", toolKey);
      assert.equal(result.errorCode, PUBLIC_WEB_CHAT_TOOL_DENIED_CODE);
    }
    assert.deepEqual(routed, []);
    const allowed = await guarded.route(ctx, {
      conversationId: "public-1",
      toolKey: "knowledge_search",
      input: {},
      triggeredBy: "llm",
    } as RuntimeToolRouteInput);
    assert.equal(allowed.status, "completed");
  });

  it("other channels (WhatsApp, internal AI chat, email) are unaffected", async () => {
    const { port, routed } = createBaseToolPort();
    const guarded = createPublicWebChatToolGuard(port, resolver);
    const result = await guarded.route(ctx, {
      conversationId: "whatsapp-1",
      toolKey: "search_customers",
      input: {},
      triggeredBy: "llm",
    } as RuntimeToolRouteInput);
    assert.equal(result.status, "completed");
    assert.deepEqual(routed, ["search_customers"]);
  });

  it("classification failure fails closed", async () => {
    const { port, routed } = createBaseToolPort();
    const guarded = createPublicWebChatToolGuard(port, resolver);
    const result = await guarded.route(ctx, {
      conversationId: "broken",
      toolKey: "knowledge_search",
      input: {},
      triggeredBy: "llm",
    } as RuntimeToolRouteInput);
    assert.equal(result.status, "failed");
    assert.deepEqual(routed, []);
  });

  it("page context + frozen employee execution context are narrowed to the allowlist", () => {
    const narrowed = restrictPageContextToPublicWebChat({
      allowedToolKeys: ["search_customers", "knowledge_search"],
      [AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY]: executionContext(["update_customer", "escalate_to_human"]),
    });
    assert.equal(narrowed.publicWebChat, true);
    assert.deepEqual(narrowed.allowedToolKeys, ["knowledge_search"]);
    assert.deepEqual(readAgentEmployeeExecutionContext(narrowed)?.allowedToolKeys, ["escalate_to_human"]);
  });

  it("employee runtime policy narrows only for the widget channel and re-registers the conversation scope", async () => {
    const base: ChannelEmployeeRuntimePort = {
      async prepareForConversation() {
        return {
          employeeId: "employee-1",
          runtimeConfig: {
            providerConnectionId: "provider-1",
            pageContext: {
              allowedToolKeys: ["search_customers", "knowledge_search"],
              [AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY]: executionContext(["search_customers", "knowledge_search"]),
            },
          },
        };
      },
    } as unknown as ChannelEmployeeRuntimePort;
    const wrapped = withPublicWebChatEmployeeToolPolicy(base, resolver);

    const publicPrepared = await wrapped.prepareForConversation({
      conversationId: "public-conv-1",
      basePageContext: { companyChannelId: "widget-channel" },
    } as never);
    assert.deepEqual(publicPrepared?.runtimeConfig.pageContext?.allowedToolKeys, ["knowledge_search"]);
    assert.deepEqual(resolveActiveToolScope("public-conv-1")?.allowedToolKeys, ["knowledge_search"]);
    assert.equal(resolveActiveToolScope("public-conv-1")?.showProductPrices, false);

    const otherPrepared = await wrapped.prepareForConversation({
      conversationId: "wa-conv-1",
      basePageContext: { companyChannelId: "whatsapp-channel" },
    } as never);
    assert.deepEqual(otherPrepared?.runtimeConfig.pageContext?.allowedToolKeys, [
      "search_customers",
      "knowledge_search",
    ]);
  });

  it("configuration lookup failure still denies sales, quote, and product-demo tools", async () => {
    const failingResolver = {
      async isPublicWebChatConversation() {
        throw new Error("configuration lookup failed");
      },
      async isPublicWebChatChannel() {
        throw new Error("configuration lookup failed");
      },
    };
    const { port, routed } = createBaseToolPort();
    const guarded = createPublicWebChatToolGuard(port, failingResolver);
    for (const toolKey of ["qualify_lead", "create_customer", "create_draft_quote", "create_demo_booking"]) {
      const result = await guarded.route(ctx, {
        conversationId: "public-lookup-failed",
        toolKey,
        input: {},
        triggeredBy: "llm",
      } as RuntimeToolRouteInput);
      assert.equal(result.status, "failed", toolKey);
      assert.equal(result.errorCode, PUBLIC_WEB_CHAT_TOOL_DENIED_CODE);
    }
    assert.deepEqual(routed, []);

    const base: ChannelEmployeeRuntimePort = {
      async prepareForConversation() {
        return {
          employeeId: "employee-1",
          runtimeConfig: {
            providerConnectionId: "provider-1",
            pageContext: {
              allowedToolKeys: [
                "qualify_lead",
                "create_customer",
                "create_draft_quote",
                "list_demo_types",
                "create_demo_booking",
                "knowledge_search",
              ],
              [AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY]: executionContext([
                "qualify_lead",
                "create_customer",
                "create_draft_quote",
                "list_demo_types",
                "create_demo_booking",
                "knowledge_search",
              ]),
            },
          },
        };
      },
    } as unknown as ChannelEmployeeRuntimePort;
    const wrapped = withPublicWebChatEmployeeToolPolicy(base, failingResolver);
    const prepared = await wrapped.prepareForConversation({
      conversationId: "public-lookup-failed",
      basePageContext: { companyChannelId: "widget-channel" },
    } as never);
    assert.deepEqual(prepared?.runtimeConfig.pageContext?.allowedToolKeys, ["knowledge_search"]);
    assert.deepEqual(readAgentEmployeeExecutionContext(prepared?.runtimeConfig.pageContext)?.allowedToolKeys, [
      "knowledge_search",
    ]);
  });

  it("opt-in resolver unlocks only the capped sales tools from widget config", () => {
    assert.deepEqual(resolvePublicWebChatOptInToolKeys(null), []);
    assert.deepEqual(resolvePublicWebChatOptInToolKeys({}), []);
    assert.deepEqual(
      resolvePublicWebChatOptInToolKeys({ localE2e: PUBLIC_WEB_CHAT_LOCAL_E2E_SALES_JOURNEY }).sort(),
      [...PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS].sort(),
    );
    assert.deepEqual(
      resolvePublicWebChatOptInToolKeys({
        additionalAllowedToolKeys: ["create_draft_quote", "create_customer", "transfer_workflow"],
      }),
      ["create_draft_quote"],
    );
  });

  it("widget opt-in keeps assigned sales tools for Local DEMO journey and leaves other widgets denied", async () => {
    const assigned = [
      "knowledge_search",
      "search_products",
      "create_draft_quote",
      "request_send_quote",
      "list_demo_types",
      "create_demo_booking",
      "qualify_lead",
      "search_customer",
      "create_customer",
    ];
    const base: ChannelEmployeeRuntimePort = {
      async prepareForConversation() {
        return {
          employeeId: "employee-demo",
          runtimeConfig: {
            providerConnectionId: "provider-1",
            pageContext: {
              allowedToolKeys: assigned,
              [AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY]: executionContext(assigned),
            },
          },
        };
      },
    } as unknown as ChannelEmployeeRuntimePort;

    const demoResolver = {
      ...resolver,
      async resolveWidgetConfigByCompanyChannelId(channelId: string) {
        if (channelId === "widget-channel") {
          return { localE2e: PUBLIC_WEB_CHAT_LOCAL_E2E_SALES_JOURNEY, aiEnabled: true };
        }
        return { aiEnabled: true };
      },
    };

    const wrapped = withPublicWebChatEmployeeToolPolicy(base, demoResolver);
    const opted = await wrapped.prepareForConversation({
      conversationId: "public-opt-in",
      basePageContext: { companyChannelId: "widget-channel" },
    } as never);
    const optedKeys = opted?.runtimeConfig.pageContext?.allowedToolKeys as string[];
    for (const key of PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS) {
      assert.equal(optedKeys.includes(key), true, key);
    }
    assert.equal(optedKeys.includes("search_products"), true);
    assert.equal(optedKeys.includes("create_customer"), false);
    assert.deepEqual(resolveActiveToolScope("public-opt-in")?.allowedToolKeys, optedKeys);

    // Route-time: opted tools allowed only via conversation scope.
    const { port, routed } = createBaseToolPort();
    const guarded = createPublicWebChatToolGuard(port, demoResolver);
    for (const toolKey of PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS) {
      const result = await guarded.route(ctx, {
        conversationId: "public-opt-in",
        toolKey,
        input: {},
        triggeredBy: "llm",
      } as RuntimeToolRouteInput);
      assert.equal(result.status, "completed", toolKey);
    }
    assert.equal(routed.length, PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS.length);

    // Different conversation / widget without opt-in stays blocked even if employee has tools.
    clearConversationToolScope("public-no-opt");
    const deniedPrep = await wrapped.prepareForConversation({
      conversationId: "public-no-opt",
      basePageContext: { companyChannelId: "other-widget-channel" },
    } as never);
    // other-widget-channel is not "widget-channel" → resolver.isPublicWebChatChannel false → no narrow
    // Force public narrowing via widget-channel without journey config:
    const plainResolver = {
      ...resolver,
      async resolveWidgetConfigByCompanyChannelId() {
        return { aiEnabled: true };
      },
    };
    const plainWrapped = withPublicWebChatEmployeeToolPolicy(base, plainResolver);
    const plain = await plainWrapped.prepareForConversation({
      conversationId: "public-plain",
      basePageContext: { companyChannelId: "widget-channel" },
    } as never);
    const plainKeys = plain?.runtimeConfig.pageContext?.allowedToolKeys as string[];
    assert.deepEqual(plainKeys.sort(), ["knowledge_search", "search_products"].sort());
    for (const toolKey of PUBLIC_WEB_CHAT_OPT_IN_SALES_TOOL_KEYS) {
      assert.equal(plainKeys.includes(toolKey), false, toolKey);
      const result = await createPublicWebChatToolGuard(port, plainResolver).route(ctx, {
        conversationId: "public-plain",
        toolKey,
        input: {},
        triggeredBy: "llm",
      } as RuntimeToolRouteInput);
      assert.equal(result.status, "failed", toolKey);
    }
    void deniedPrep;
  });

  it("unassigned opt-in tools stay unavailable even when widget journey is enabled", async () => {
    const base: ChannelEmployeeRuntimePort = {
      async prepareForConversation() {
        return {
          employeeId: "employee-partial",
          runtimeConfig: {
            providerConnectionId: "provider-1",
            pageContext: {
              allowedToolKeys: ["knowledge_search", "search_products", "create_draft_quote"],
              [AGENT_EMPLOYEE_EXECUTION_CONTEXT_KEY]: executionContext([
                "knowledge_search",
                "search_products",
                "create_draft_quote",
              ]),
            },
          },
        };
      },
    } as unknown as ChannelEmployeeRuntimePort;
    const demoResolver = {
      ...resolver,
      async resolveWidgetConfigByCompanyChannelId() {
        return { localE2e: PUBLIC_WEB_CHAT_LOCAL_E2E_SALES_JOURNEY };
      },
    };
    const prepared = await withPublicWebChatEmployeeToolPolicy(base, demoResolver).prepareForConversation({
      conversationId: "public-partial",
      basePageContext: { companyChannelId: "widget-channel" },
    } as never);
    const keys = prepared?.runtimeConfig.pageContext?.allowedToolKeys as string[];
    assert.equal(keys.includes("create_draft_quote"), true);
    assert.equal(keys.includes("qualify_lead"), false);
    assert.equal(keys.includes("search_customer"), false);
  });
});
