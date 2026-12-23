export type ChatMessageRole = "system" | "developer" | "user" | "assistant" | "tool";

export type ChatToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

/** OpenAI-compatible multimodal parts. Text-only callers keep using a string content. */
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } };

export type ChatMessageContent = string | ChatContentPart[];

export type ChatMessage = {
  role: ChatMessageRole;
  content: ChatMessageContent;
  toolCallId?: string;
  toolCalls?: ChatToolCall[];
};

export function chatMessageContentLength(content: ChatMessageContent): number {
  if (typeof content === "string") return content.length;
  return content.reduce((sum, part) => {
    if (part.type === "text") return sum + part.text.length;
    return sum + 16;
  }, 0);
}

export function chatMessageContentToPromptText(content: ChatMessageContent): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => (part.type === "text" ? part.text : "[image]"))
    .join("\n");
}

export type ChatCompletionRequest = {
  messages: ChatMessage[];
  systemPrompt?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  metadata?: Record<string, unknown>;
  tools?: unknown[];
};

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  source?: "provider";
};

export type ChatCompletionResponse = {
  text: string;
  model: string;
  providerKey: string;
  finishReason: string;
  usage: TokenUsage;
  latencyMs: number;
  estimatedCostUsd?: number;
  providerMetadata?: Record<string, unknown>;
  toolCalls?: ChatToolCall[];
  assistantMessage?: ChatMessage;
};

export type TextGenerationRequest = {
  prompt: string;
  systemPrompt?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  metadata?: Record<string, unknown>;
};

export type TextGenerationResponse = ChatCompletionResponse;

export type EmbeddingRequest = {
  input: string | string[];
  model?: string;
  metadata?: Record<string, unknown>;
};

export type EmbeddingResponse = {
  vectors: number[][];
  model: string;
  providerKey: string;
  dimensions: number;
  usage: TokenUsage;
  latencyMs: number;
  estimatedCostUsd?: number;
};

export type GatewayRequestContext = {
  companyId: string;
  tenantId?: string;
  workflowId?: string;
  executionId?: string;
  conversationId?: string;
  userId?: string | null;
};

export type GatewayChatRequest = ChatCompletionRequest & {
  providerKey?: string;
  context: GatewayRequestContext;
};

export type GatewayEmbeddingRequest = EmbeddingRequest & {
  providerKey?: string;
  context: GatewayRequestContext;
};
