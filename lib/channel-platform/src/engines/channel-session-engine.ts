import type { ChannelPlatformPorts } from "../ports/channel-platform-ports.js";
import type { ResolveSessionInput } from "../repositories/channel-platform-repositories.js";
import type { ChannelSessionRepository } from "../repositories/channel-platform-repositories.js";
import type { ChannelSessionRecord, ServiceContext } from "../types.js";
import { ValidationError } from "../errors.js";

function readAiEmployeeId(metadata: Record<string, unknown> | null | undefined): string | null {
  if (!metadata) return null;
  const value = metadata.aiEmployeeId;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export class ChannelSessionEngine {
  constructor(
    private readonly sessionRepository: ChannelSessionRepository,
    private readonly ports: ChannelPlatformPorts,
  ) {}

  async resolveSession(
    ctx: ServiceContext,
    input: ResolveSessionInput,
  ): Promise<ChannelSessionRecord> {
    const existing = await this.sessionRepository.findByExternalThread(
      input.companyChannelId,
      input.externalThreadId,
    );

    if (existing) {
      const rotatedClosed = await this.maybeRotateForClosedConversation(ctx, input, existing);
      if (rotatedClosed) return rotatedClosed;
      const rotated = await this.maybeRotateForAiEmployee(ctx, input, existing);
      return rotated ?? existing;
    }

    let conversationId = input.conversationId;

    if (!conversationId) {
      const desiredEmployeeId = readAiEmployeeId(input.employeeConversationMetadata);
      conversationId = await this.createConversationForSession({
        ...input,
        employeeConversationMetadata:
          desiredEmployeeId && input.requireAiAssistant !== false
            ? {
                ...(input.employeeConversationMetadata ?? {}),
                aiEmployeeInboundSession: true,
              }
            : input.employeeConversationMetadata,
      });
    }

    return this.sessionRepository.createSession({
      ...input,
      conversationId,
    });
  }

  /**
   * Closed is terminal for message writes. Sticky channel sessions that still
   * point at a closed conversation must rotate so inbound can ingest again.
   */
  private async maybeRotateForClosedConversation(
    ctx: ServiceContext,
    input: ResolveSessionInput,
    existing: ChannelSessionRecord,
  ): Promise<ChannelSessionRecord | null> {
    if (!this.ports.conversation.getConversationState) return null;
    const state = await this.ports.conversation.getConversationState(existing.conversation_id);
    if (state !== "closed") return null;

    const desiredEmployeeId = readAiEmployeeId(input.employeeConversationMetadata);
    const conversationId = await this.createConversationForSession({
      ...input,
      employeeConversationMetadata:
        desiredEmployeeId && input.requireAiAssistant !== false
          ? {
              ...(input.employeeConversationMetadata ?? {}),
              aiEmployeeInboundSession: true,
            }
          : input.employeeConversationMetadata,
    });
    return this.sessionRepository.reattachConversation(existing.id, conversationId);
  }

  /**
   * When AI Employee takes over an existing WhatsApp/Messenger thread, keep the
   * canonical inbox conversation and stamp the AI session marker onto it.
   * Creating a second conversation for the same external thread duplicates inbox rows.
   */
  private async maybeRotateForAiEmployee(
    _ctx: ServiceContext,
    input: ResolveSessionInput,
    existing: ChannelSessionRecord,
  ): Promise<ChannelSessionRecord | null> {
    const preferAi = input.requireAiAssistant !== false;
    const desiredEmployeeId = readAiEmployeeId(input.employeeConversationMetadata);
    if (!preferAi || !desiredEmployeeId) return null;
    if (!this.ports.conversation.getConversationMetadata) return null;

    const currentMeta = await this.ports.conversation.getConversationMetadata(
      existing.conversation_id,
    );
    const currentEmployeeId = readAiEmployeeId(currentMeta);
    const cleanAiSession = currentMeta?.aiEmployeeInboundSession === true;
    if (currentEmployeeId === desiredEmployeeId && cleanAiSession) return null;

    if (this.ports.conversation.updateConversationMetadata) {
      await this.ports.conversation.updateConversationMetadata({
        conversationId: existing.conversation_id,
        metadata: {
          ...(currentMeta ?? {}),
          ...(input.employeeConversationMetadata ?? {}),
          aiEmployeeId: desiredEmployeeId,
          aiEmployeeInboundSession: true,
        },
      });
    }
    return existing;
  }

  private async createConversationForSession(input: ResolveSessionInput): Promise<string> {
    const requireAiAssistant = input.requireAiAssistant !== false;
    let aiAssistantId = input.aiAssistantId?.trim() || null;

    if (!aiAssistantId && !requireAiAssistant) {
      aiAssistantId =
        (await this.ports.conversation.resolveCompanyAssistantId?.(input.companyId)) ?? null;
    }

    if (!aiAssistantId && requireAiAssistant) {
      throw new ValidationError("aiAssistantId is required when creating a new channel session.");
    }

    if (!aiAssistantId) {
      throw new ValidationError(
        "A company AI assistant record is required when creating a new workflow channel session.",
      );
    }

    const created = await this.ports.conversation.createConversation({
      companyId: input.companyId,
      aiAssistantId,
      companyChannelId: input.companyChannelId,
      channelType: input.channelKey,
      departmentId: input.departmentId ?? null,
      metadata: {
        externalThreadId: input.externalThreadId,
        senderExternalId: input.senderExternalId ?? null,
        // Defer ConversationStarted until trusted CRM identity is stamped (inbound pipeline).
        deferConversationStarted: true,
        ...(input.employeeConversationMetadata ?? {}),
        ...(input.metadata ?? {}),
      },
    });
    return created.id;
  }
}
