import type { ConversationServices, ServiceContext as ConversationServiceContext } from "@workspace/ai-conversation";
import type { IntentEngineServices } from "@workspace/ai-intent-engine";
import type { AIExecutionServices, EnterpriseAIRuntimeService } from "@workspace/ai-execution-engine";
import type { AIProviderServices } from "@workspace/ai-provider-layer";
import type { PromptOrchestratorServices } from "@workspace/ai-prompt-orchestrator";
import { detectReplyLanguage } from "@workspace/ai-prompt-orchestrator";
import { assembleEmployeePromptKnowledge } from "../utils/runtime-utils.js";
import type { RetrievalServices } from "@workspace/retrieval-engine";
import type { VectorQueryServices } from "@workspace/vector-query";
import type { Customer360Dto, Customer360Loader } from "@workspace/customer-360";
import type { KnowledgeRuntimeProvider } from "@workspace/knowledge-runtime";
import { persistOutgoingOnce } from "./persist-outgoing-once.js";
import type { RuntimeEnginePorts } from "../ports/runtime-ports.js";
import type { ServiceContext } from "../types.js";
import {
  mapRetrievalSnapshotToKnowledgeContext,
} from "../utils/runtime-utils.js";

/**
 * Prefer stamped WhatsApp channel identity over a possibly-stale conversation.customer_id.
 * Kept local to avoid a runtime-integration ↔ ai-tool-router dependency cycle.
 */
function toIsoTimestamp(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string") return value;
  return value == null ? "" : String(value);
}

function readTrustedCustomerIdFromConversation(input: {
  customerId: string | null | undefined;
  metadata?: Record<string, unknown> | null;
}): string | null {
  const meta = input.metadata ?? {};
  if (Object.prototype.hasOwnProperty.call(meta, "trustedChannelCustomerId")) {
    const stamped = meta.trustedChannelCustomerId;
    if (typeof stamped === "string" && stamped.trim()) return stamped.trim();
    return null;
  }
  const existing = typeof input.customerId === "string" ? input.customerId.trim() : "";
  return existing || null;
}
export type RuntimeEngineDependencies = {
  conversation: ConversationServices;
  intent: IntentEngineServices;
  vectorQuery: VectorQueryServices;
  retrieval: RetrievalServices;
  prompt: PromptOrchestratorServices;
  execution: AIExecutionServices;
  provider: AIProviderServices;
};

export type RuntimeEnginePortOptions = {
  customer360Loader?: Customer360Loader;
  knowledgeRuntimeProvider?: KnowledgeRuntimeProvider;
  resolveActorUserId?: (companyId: string) => Promise<string | null>;
  /** Dashboard chat uses conversation orchestration + tools; webhooks use template-only builds. */
  promptMode?: "webhook" | "dashboard";
  /** Load prior scheduling tool executions for cross-turn booking slot binding. */
  loadRestaurantEmployeeBriefing?: (input: {
    companyId: string;
    conversationId: string;
    messageText: string;
  }) => Promise<string | null>;
  loadRestaurantMenuReplyImages?: (input: {
    companyId: string;
    conversationId: string;
    messageText?: string;
  }) => Promise<Array<{ url: string; caption: string }>>;
  loadConversationSchedulingToolSeed?: (
    conversationId: string,
  ) => Promise<
    Array<{
      toolKey: string;
      executionId: string;
      status: string;
      input?: Record<string, unknown> | null;
      output: Record<string, unknown> | null;
      durationMs: number;
    }>
  >;
};

function readSenderHint(
  metadata: Record<string, unknown>,
  pageContext?: Record<string, unknown>,
): { senderEmail?: string | null; senderPhone?: string | null } {
  const merged = { ...metadata, ...(pageContext ?? {}) };
  const senderExternalId =
    typeof merged.senderExternalId === "string"
      ? merged.senderExternalId
      : typeof merged.externalUserId === "string"
        ? merged.externalUserId
        : null;

  if (senderExternalId?.includes("@")) {
    return { senderEmail: senderExternalId.toLowerCase(), senderPhone: null };
  }

  if (senderExternalId && /\d{7,}/.test(senderExternalId)) {
    return { senderEmail: null, senderPhone: senderExternalId };
  }

  return {
    senderEmail: typeof merged.senderEmail === "string" ? merged.senderEmail : null,
    senderPhone: typeof merged.senderPhone === "string" ? merged.senderPhone : null,
  };
}

function requireEnterpriseRuntime(
  execution: AIExecutionServices,
): EnterpriseAIRuntimeService {
  if (!execution.enterpriseRuntime) {
    throw new Error("Enterprise AI Runtime is not configured. Wire prompt + gateway integrations.");
  }
  return execution.enterpriseRuntime;
}

function asConversationContext(ctx: ServiceContext): ConversationServiceContext {
  return ctx as ConversationServiceContext;
}

export function createRuntimeEnginePorts(deps: RuntimeEngineDependencies): RuntimeEnginePorts {
  return {
    conversation: {
      async findConversation(conversationId) {
        throw new Error("findConversation requires ServiceContext — use coordinator ports with ctx-aware adapters.");
      },
      async listRecentMessages(conversationId, limit = 10) {
        throw new Error("listRecentMessages requires ServiceContext.");
      },
      async addIncomingMessage(ctx, input) {
        const { message } = await deps.conversation.messages.addIncomingMessageIdempotent(
          asConversationContext(ctx),
          {
            conversationId: input.conversationId,
            messageType: "incoming",
            contentType: "text",
            content: input.content,
            metadata: input.metadata,
          },
        );
        return {
          id: message.id,
          role: "customer",
          content: message.content,
          createdAt: toIsoTimestamp(message.created_at),
        };
      },
      async addOutgoingMessage(ctx, input) {
        const correlationId =
          typeof input.metadata?.correlationId === "string" ? input.metadata.correlationId : null;
        const { message } = await persistOutgoingOnce({
          correlationId,
          insert: (externalMessageId) =>
            deps.conversation.messages.addMessage(asConversationContext(ctx), {
              conversationId: input.conversationId,
              messageType: "outgoing",
              contentType: "text",
              content: input.content,
              metadata: input.metadata,
              externalMessageId,
            }),
          findExisting: (externalMessageId) =>
            deps.conversation.messages.findByConversationAndExternalMessageId(
              asConversationContext(ctx),
              input.conversationId,
              externalMessageId,
            ),
        });
        return {
          id: message.id,
          role: "assistant",
          content: message.content,
          createdAt: toIsoTimestamp(message.created_at),
        };
      },
    },
    state: {
      async getCurrentState(ctx, conversationId) {
        return deps.conversation.state.getCurrentState(asConversationContext(ctx), conversationId);
      },
    },
    intent: {
      async resolveIntent(ctx, input) {
        const result = await deps.intent.engine.resolve(asConversationContext(ctx), input);
        return {
          intentKey: result.intent_key,
          confidence: result.confidence,
          matchedTool: result.matched_tool,
          reason: result.reason,
          requiresHuman: result.requires_human,
          requiresLlm: result.requires_llm,
          status: result.status,
        };
      },
    },
    retrieval: {
      async runRetrieval(ctx, input) {
        if (input.queryVector || input.embeddingId) {
          const vectorStoreConnectionId = input.vectorStoreConnectionId ?? input.connectionId;
          if (!vectorStoreConnectionId) {
            throw new Error("vectorStoreConnectionId or connectionId is required for legacy retrieval.");
          }

          const vectorQuery = await deps.vectorQuery.management.executeQuery(asConversationContext(ctx), {
            companyId: input.companyId,
            connectionId: vectorStoreConnectionId,
            collectionId: input.collectionId,
            queryVector: input.queryVector,
            embeddingId: input.embeddingId,
            correlationId: input.correlationId,
          });

          const retrieval = await deps.retrieval.retrieval.retrieve(asConversationContext(ctx), {
            companyId: input.companyId,
            vectorQueryExecutionId: vectorQuery.executionId,
            correlationId: input.correlationId,
          });

          return {
            vectorQueryExecutionId: vectorQuery.executionId,
            retrieval: {
              executionId: retrieval.executionId,
              contextId: retrieval.context.contextId,
              chunkCount: retrieval.context.chunkCount,
              totalTokens: retrieval.context.totalTokens,
              chunks: retrieval.context.chunks.map((chunk) => ({
                content: chunk.content,
                metadata: chunk.metadata,
              })),
            },
          };
        }

        const vectorStoreConnectionId = input.vectorStoreConnectionId ?? input.connectionId;
        if (!input.question?.trim()) {
          throw new Error("question is required for semantic retrieval.");
        }
        if (!input.embeddingConnectionId) {
          throw new Error("embeddingConnectionId is required for semantic retrieval.");
        }
        if (!vectorStoreConnectionId) {
          throw new Error("vectorStoreConnectionId or connectionId is required for semantic retrieval.");
        }

        const orchestrated = await deps.retrieval.orchestration.retrieveFromQuestion(
          asConversationContext(ctx),
          {
            companyId: input.companyId,
            question: input.question,
            embeddingConnectionId: input.embeddingConnectionId,
            vectorStoreConnectionId,
            collectionId: input.collectionId,
            correlationId: input.correlationId,
          },
        );

        return {
          vectorQueryExecutionId: orchestrated.vectorQueryExecutionId,
          retrieval: {
            executionId: orchestrated.executionId,
            contextId: orchestrated.context.contextId,
            chunkCount: orchestrated.context.chunkCount,
            totalTokens: orchestrated.context.totalTokens,
            chunks: orchestrated.context.chunks.map((chunk) => ({
              content: chunk.content,
              metadata: chunk.metadata,
            })),
          },
        };
      },
    },
    prompt: {
      async buildPrompt(ctx, input) {
        const runtime = requireEnterpriseRuntime(deps.execution);
        const built = await runtime.buildPrompt(asConversationContext(ctx), {
          companyId: input.companyId,
          conversationId: input.conversationId,
          templateType: "conversation",
          promptContext: {
            companyId: input.companyId,
            conversationId: input.conversationId,
            conversationState: input.conversationState,
            conversationSummary: null,
            recentMessages: input.recentMessages.map((message) => ({
              role: message.role,
              content: message.content,
            })),
            intentDecision: {
              intent_key: input.intent.intentKey,
              confidence: input.intent.confidence,
              matched_tool: input.intent.matchedTool,
              reason: input.intent.reason,
            },
            knowledge: mapRetrievalSnapshotToKnowledgeContext(input.retrieval),
            pageContext: input.pageContext,
          },
          recentMessages: input.recentMessages.map((message) => ({
            role: message.role,
            content: message.content,
            createdAt: message.createdAt,
          })),
          conversationWindow: { maxMessages: 20, tokenBudget: 4096 },
        });

        if (!built.buildId) {
          throw new Error("Prompt build did not persist a build identifier.");
        }

        return {
          buildId: built.buildId,
          templateKey: built.templateKey,
          finalPrompt: built.finalPrompt,
        };
      },
    },
    execution: {
      async execute(ctx, input) {
        const runtime = requireEnterpriseRuntime(deps.execution);
        const result = await runtime.execute(asConversationContext(ctx), {
          companyId: input.companyId,
          conversationId: input.conversationId,
          promptBuildId: input.promptBuildId,
          providerConnectionId: input.providerConnectionId,
          providerKey: input.providerKey,
          model: input.model,
          policy: input.policy,
          stream: input.policy?.streaming,
          onStreamChunk: input.onStreamChunk,
          abortSignal: input.abortSignal,
          promptContext: input.pageContext ? { pageContext: input.pageContext } : {},
        });

        return {
          executionId: result.executionId,
          providerKey: result.providerKey,
          model: result.model,
          status: result.status,
          latencyMs: result.latencyMs,
          tokenUsage: {
            promptTokens: result.tokenUsage.prompt_tokens,
            completionTokens: result.tokenUsage.completion_tokens,
            totalTokens: result.tokenUsage.total_tokens,
          },
          responseContent: result.responseText,
          ...(result.deliveryOutcome ? { deliveryOutcome: result.deliveryOutcome } : {}),
          ...(result.replyImages?.length ? { replyImages: result.replyImages } : {}),
        };
      },
    },
    provider: {
      async resolveProvider(ctx, input) {
        if (input.providerConnectionId) {
          const connection = await deps.provider.registry.getConnection(
            asConversationContext(ctx),
            input.providerConnectionId,
          );
          const providerKey = connection.ai_provider_definition?.key;
          if (!providerKey) {
            throw new Error("Provider definition is missing on the selected connection.");
          }
          return { providerKey, connectionId: connection.id };
        }

        const connections = await deps.provider.registry.listConnections(asConversationContext(ctx), {
          companyId: input.companyId,
        });
        const selected =
          connections.find((item) => item.is_default && item.is_enabled) ??
          connections.find((item) => item.is_enabled);
        if (!selected) {
          return { providerKey: "stub", connectionId: null };
        }
        const providerKey = selected.ai_provider_definition?.key;
        if (!providerKey) {
          throw new Error("Provider definition is missing on the default connection.");
        }
        return { providerKey, connectionId: selected.id };
      },
    },
  };
}

export function createRuntimeEnginePortsWithContext(
  deps: RuntimeEngineDependencies,
  ctx: ServiceContext,
  options: RuntimeEnginePortOptions = {},
): RuntimeEnginePorts {
  const base = createRuntimeEnginePorts(deps);
  const knowledgeRuntime = options.knowledgeRuntimeProvider;
  return {
    ...base,
    conversation: {
      ...base.conversation,
      async findConversation(conversationId) {
        const record = await deps.conversation.conversations.getConversation(
          asConversationContext(ctx),
          conversationId,
        );
        return {
          id: record.id,
          companyId: record.company_id,
          state: record.state,
          customerId: record.customer_id,
          channelType: record.channel_type,
          metadata: record.metadata ?? {},
        };
      },
      async listRecentMessages(conversationId, limit = 10) {
        const messages = await deps.conversation.messages.listMessages(asConversationContext(ctx), {
          conversationId,
          limit,
        });
        return messages.map((message) => ({
          id: message.id,
          role:
            message.message_type === "incoming"
              ? "customer"
              : message.message_type === "outgoing"
                ? "assistant"
                : "system",
          content: message.content,
          createdAt: toIsoTimestamp(message.created_at),
        }));
      },
    },
    retrieval: {
      ...base.retrieval,
      async runRetrieval(retrievalCtx, input) {
        if (input.queryVector || input.embeddingId) {
          return base.retrieval.runRetrieval(retrievalCtx, input);
        }

        if (!knowledgeRuntime) {
          throw new Error("knowledgeRuntimeProvider is required for semantic retrieval.");
        }

        const context = await knowledgeRuntime.retrieve(retrievalCtx, {
          companyId: input.companyId,
          question: input.question ?? "",
          collectionId: input.collectionId,
          embeddingConnectionId: input.embeddingConnectionId!,
          vectorStoreConnectionId: input.vectorStoreConnectionId ?? input.connectionId!,
          correlationId: input.correlationId,
          searchMode: "hybrid",
          rerank: true,
        });

        const snapshot = knowledgeRuntime.toRetrievalSnapshot(context);
        if (!snapshot) {
          const executionId = context.executionId?.trim() ?? "";
          return {
            vectorQueryExecutionId: context.vectorQueryExecutionId,
            retrieval: {
              executionId,
              contextId: executionId,
              chunkCount: 0,
              totalTokens: 0,
              chunks: [],
            },
          };
        }

        return {
          vectorQueryExecutionId: snapshot.vectorQueryExecutionId,
          retrieval: snapshot,
        };
      },
    },
    prompt: {
      ...base.prompt,
      async buildPrompt(promptCtx, input) {
        const runtime = requireEnterpriseRuntime(deps.execution);
        const conversationRecord = await deps.conversation.conversations.getConversation(
          asConversationContext(promptCtx),
          input.conversationId,
        );
        const senderHint = readSenderHint(conversationRecord.metadata ?? {}, input.pageContext);

        let customer360: Customer360Dto | null = null;
        // Channel webhooks: skip Customer360 — multi-second DB load + stale booking timeline noise.
        if (options.customer360Loader && options.promptMode !== "webhook") {
          const actorUserId =
            promptCtx.userId ??
            (await options.resolveActorUserId?.(input.companyId)) ??
            "system";

          customer360 = await options.customer360Loader.load(
            {
              companyId: input.companyId,
              actorUserId,
              isSuperAdmin: promptCtx.isSuperAdmin,
              hasPermission: promptCtx.hasPermission,
            },
            {
              companyId: input.companyId,
              conversationId: input.conversationId,
              customerId: conversationRecord.customer_id,
              channelType: conversationRecord.channel_type,
              senderEmail: senderHint.senderEmail,
              senderPhone: senderHint.senderPhone,
              recentMessages: input.recentMessages.map((message) => ({
                role: message.role,
                content: message.content,
                createdAt: message.createdAt,
              })),
            },
          );
        }

        const earlierUserTexts = input.recentMessages
          .filter((message) => message.role === "customer")
          .map((message) => message.content)
          .filter((content) => content.trim() !== input.messageText.trim());
        const replyLanguage = detectReplyLanguage(input.messageText, earlierUserTexts);
        const catalogPromptAddon =
          typeof input.pageContext?.schedulingCatalogPrompt === "string"
            ? input.pageContext.schedulingCatalogPrompt.trim()
            : "";
        const assembledPrompt = assembleEmployeePromptKnowledge({
          mode: options.promptMode ?? "webhook",
          companyInstructions:
            typeof input.pageContext?.systemPrompt === "string" ? input.pageContext.systemPrompt : "",
          catalogAddon: catalogPromptAddon,
          senderHint: senderHint.senderPhone
            ? `CHANNEL SENDER:\n- WhatsApp phone: ${senderHint.senderPhone}\n- Use this number for search_customer / create_customer unless the customer gives a different mobile.`
            : "",
          retrieval: input.retrieval,
        });
        const systemInstructions = [...assembledPrompt.systemInstructions];
        if (options.loadRestaurantEmployeeBriefing) {
          try {
            const briefing = await options.loadRestaurantEmployeeBriefing({
              companyId: input.companyId,
              conversationId: input.conversationId,
              messageText: input.messageText,
            });
            if (briefing?.trim()) systemInstructions.push(briefing.trim());
          } catch {
            systemInstructions.push(
              "RESTAURANT BRIEFING\nRestaurant configuration could not be loaded. Tell the customer the restaurant information is temporarily unavailable. Do not invent services, hours, menu items, or prices.",
            );
          }
        }

        const built = await runtime.buildPrompt(asConversationContext(promptCtx), {
          companyId: input.companyId,
          conversationId: input.conversationId,
          templateType: "conversation",
          ...(options.promptMode === "dashboard"
            ? {
                orchestrationMode: "conversation" as const,
                currentUserMessage: input.messageText,
                toolsEnabled: true,
              }
            : {}),
          promptContext: {
            companyId: input.companyId,
            conversationId: input.conversationId,
            conversationState: input.conversationState,
            conversationSummary: null,
            recentMessages: input.recentMessages.map((message) => ({
              role: message.role,
              content: message.content,
            })),
            intentDecision: {
              intent_key: input.intent.intentKey,
              confidence: input.intent.confidence,
            matched_tool: input.intent.matchedTool,
            reason: input.intent.reason,
            },
            knowledge: assembledPrompt.knowledge,
            systemInstructions,
            language: replyLanguage,
            pageContext: input.pageContext,
            assembledContext: input.pageContext?.assembledContext,
            memorySnapshot: input.pageContext?.memorySnapshot,
            customer360:
              customer360 ??
              (input.pageContext?.assembledContext as { customer360?: Customer360Dto } | undefined)
                ?.customer360 ??
              undefined,
          },
          recentMessages: input.recentMessages.map((message) => ({
            role: message.role,
            content: message.content,
            createdAt: message.createdAt,
          })),
          conversationWindow:
            options.promptMode === "webhook"
              ? { maxMessages: 12, tokenBudget: 2400 }
              : { maxMessages: 20, tokenBudget: 4096 },
        });

        if (!built.buildId) {
          throw new Error("Prompt build did not persist a build identifier.");
        }

        return {
          buildId: built.buildId,
          templateKey: built.templateKey,
          finalPrompt: built.finalPrompt,
          ...(options.promptMode === "dashboard" && built.messagePlan
            ? { messagePlan: built.messagePlan }
            : {}),
        };
      },
    },
    execution: {
      ...base.execution,
      async execute(executionCtx, input) {
        const runtime = requireEnterpriseRuntime(deps.execution);
        let trustedCustomerId: string | null = null;
        let trustedCustomerName: string | null = null;
        try {
          const conversationRecord = await deps.conversation.conversations.getConversation(
            asConversationContext(executionCtx),
            input.conversationId,
          );
          const meta = (conversationRecord.metadata ?? {}) as Record<string, unknown>;
          // Webhook: prefer stamped WhatsApp identity over a possibly-stale conversation.customer_id.
          // Dashboard: same helper — stamp absent → fall back to conversation.customer_id.
          trustedCustomerId = readTrustedCustomerIdFromConversation({
            customerId: conversationRecord.customer_id,
            metadata: meta,
          });
          const stampedName =
            typeof meta.trustedCustomerName === "string" ? meta.trustedCustomerName.trim() : "";
          const stampedDigits = stampedName.replace(/[\s+\-()]/g, "");
          trustedCustomerName =
            stampedName &&
            !/^\d{1,20}$/.test(stampedDigits) &&
            !/^(whatsapp|sms)\s+\+?\d{6,20}$/i.test(stampedName)
              ? stampedName
              : null;
        } catch {
          // Fail closed — no trusted identity if conversation cannot be loaded.
        }

        let priorSchedulingToolExecutions: Array<{
          toolKey: string;
          executionId: string;
          status: string;
          input?: Record<string, unknown> | null;
          output: Record<string, unknown> | null;
          durationMs: number;
        }> = [];
        if (options.loadConversationSchedulingToolSeed) {
          try {
            priorSchedulingToolExecutions = await options.loadConversationSchedulingToolSeed(
              input.conversationId,
            );
          } catch {
            priorSchedulingToolExecutions = [];
          }
        }

        const result = await runtime.execute(asConversationContext(executionCtx), {
          companyId: input.companyId,
          conversationId: input.conversationId,
          promptBuildId: input.promptBuildId,
          providerConnectionId: input.providerConnectionId,
          providerKey: input.providerKey,
          model: input.model,
          policy: input.policy,
          stream: input.policy?.streaming,
          onStreamChunk: input.onStreamChunk,
          abortSignal: input.abortSignal,
          ...(options.promptMode === "dashboard"
            ? {
                orchestrationMode: "conversation" as const,
                toolsEnabled: true,
              }
            : {
                // Webhook AI Employee path still needs tools for booking/tickets.
                toolsEnabled: true,
              }),
          promptContext: {
            ...(trustedCustomerId ? { trustedCustomerId } : {}),
            ...(trustedCustomerName ? { trustedCustomerName } : {}),
            ...(priorSchedulingToolExecutions.length > 0
              ? { priorSchedulingToolExecutions }
              : {}),
            ...(input.pageContext ? { pageContext: input.pageContext } : {}),
          },
        });

        return {
          executionId: result.executionId,
          providerKey: result.providerKey,
          model: result.model,
          status: result.status,
          latencyMs: result.latencyMs,
          tokenUsage: {
            promptTokens: result.tokenUsage.prompt_tokens,
            completionTokens: result.tokenUsage.completion_tokens,
            totalTokens: result.tokenUsage.total_tokens,
          },
          responseContent: result.responseText,
          ...(result.deliveryOutcome ? { deliveryOutcome: result.deliveryOutcome } : {}),
          ...(await restaurantReplyImages(options, input, result.replyImages)),
        };
      },
    },
  };
}

async function restaurantReplyImages(
  options: RuntimeEnginePortOptions,
  input: { companyId: string; conversationId: string; messageText?: string },
  existing: ReadonlyArray<{ url: string; caption: string }> | undefined,
): Promise<{ replyImages?: Array<{ url: string; caption: string }> }> {
  const images = [...(existing ?? [])];
  if (options.loadRestaurantMenuReplyImages) {
    try {
      images.push(...(await options.loadRestaurantMenuReplyImages(input)));
    } catch {
      // Text reply still goes out when menu images cannot be prepared.
    }
  }
  return images.length ? { replyImages: images.slice(0, 5) } : {};
}
