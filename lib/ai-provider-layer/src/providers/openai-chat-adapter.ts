import {
  DEFAULT_PROVIDER_MAX_RETRIES,
  DEFAULT_REQUEST_TIMEOUT_MS,
} from "../constants.js";
import { AIProviderConfigurationError } from "../errors.js";
import type {
  ClassifyInput,
  ClassifyResult,
  ConfigurationValidationResult,
  EmbedInput,
  EmbedResult,
  GenerateInput,
  GenerateMetadata,
  GenerateResult,
  HealthResult,
  ModelsResult,
  ProviderTokenUsage,
} from "../types.js";
import { validateAgainstSchema } from "../utils/validate-configuration.js";
import type { AIProvider } from "./provider-contract.js";
import { fetchWithRetry } from "./http/retry-client.js";
import { createAIProviderLogEvent, logAIProviderEvent } from "../utils/ai-provider-logger.js";
import { resolveProviderApiKey } from "../utils/resolve-api-key.js";
import { logOpenAI, logOpenAIError } from "../debug/openai-pipeline-log.js";
import { waPerfMeasure } from "../debug/whatsapp-pipeline-perf.js";

const OPENAI_CONFIGURATION_SCHEMA = {
  type: "object",
  properties: {
    model: { type: "string" },
    baseUrl: { type: "string" },
    apiKey: { type: "string" },
    organizationId: { type: "string" },
    timeoutMs: { type: "number" },
    maxRetries: { type: "number" },
  },
  required: ["model"],
} as const;

type ResolvedOpenAIConfig = {
  model: string;
  baseUrl: string;
  apiKey: string;
  organizationId: string | null;
  timeoutMs: number;
  maxRetries: number;
};

type OpenAIChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } };

type OpenAIChatMessage = {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content: string | OpenAIChatContentPart[] | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
};

type OpenAIChatCompletionResponse = {
  id: string;
  model: string;
  choices: Array<{
    index: number;
    message?: {
      role: string;
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    };
    delta?: { content?: string };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
};

export type OpenAIChatAdapterOptions = {
  fetchFn?: typeof fetch;
  apiKeyEnvVar?: string;
  /** Allows OpenAI-compatible providers (e.g. Mistral) to reuse this adapter. */
  providerKey?: string;
  defaultBaseUrl?: string;
  defaultModel?: string;
};

export function createOpenAIChatAdapter(
  configuration: Record<string, unknown>,
  options?: OpenAIChatAdapterOptions,
): AIProvider {
  return new OpenAIChatAdapter(configuration, options);
}

export class OpenAIChatAdapter implements AIProvider {
  readonly key: string;

  constructor(
    private readonly configuration: Record<string, unknown>,
    private readonly options?: OpenAIChatAdapterOptions,
  ) {
    this.key = options?.providerKey?.trim() || "openai";
  }

  validateConfiguration(configuration: Record<string, unknown>): ConfigurationValidationResult {
    return validateAgainstSchema(OPENAI_CONFIGURATION_SCHEMA, configuration);
  }

  private resolveConfig(inputModel?: string): ResolvedOpenAIConfig {
    const validation = this.validateConfiguration(this.configuration);
    if (!validation.valid) {
      throw new AIProviderConfigurationError(validation.errors.join("; "));
    }

    const configuredModel = this.configuration.model;
    const defaultModel = this.options?.defaultModel?.trim() || "gpt-4o-mini";
    // Prefer explicit request model (employee attribution) over connection default.
    const model =
      (typeof inputModel === "string" && inputModel.trim() ? inputModel.trim() : null) ||
      (typeof configuredModel === "string" && configuredModel.trim() ? configuredModel.trim() : null) ||
      defaultModel;

    const baseUrl =
      typeof this.configuration.baseUrl === "string" && this.configuration.baseUrl.trim()
        ? this.configuration.baseUrl.replace(/\/$/, "")
        : this.options?.defaultBaseUrl?.replace(/\/$/, "") || "https://api.openai.com/v1";

    const apiKey = resolveProviderApiKey(this.configuration);

    if (!apiKey) {
      throw new AIProviderConfigurationError(
        "AI provider is not configured by the platform administrator.",
      );
    }

    const organizationId =
      typeof this.configuration.organizationId === "string" && this.configuration.organizationId.trim()
        ? this.configuration.organizationId
        : null;

    const timeoutMs =
      typeof this.configuration.timeoutMs === "number" && this.configuration.timeoutMs > 0
        ? this.configuration.timeoutMs
        : DEFAULT_REQUEST_TIMEOUT_MS;

    const maxRetries =
      typeof this.configuration.maxRetries === "number" && this.configuration.maxRetries >= 0
        ? this.configuration.maxRetries
        : DEFAULT_PROVIDER_MAX_RETRIES;

    return { model, baseUrl, apiKey, organizationId, timeoutMs, maxRetries };
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const config = this.resolveConfig(input.model);
    const metadata = input.metadata ?? {};
    const messages = resolveChatMessages(input.prompt, metadata);
    const streaming = Boolean(metadata.streaming) && !metadata.tools?.length;
    const started = Date.now();
    const correlationId =
      typeof metadata.correlationId === "string" ? metadata.correlationId : undefined;
    const companyId = typeof metadata.companyId === "string" ? metadata.companyId : undefined;
    const conversationId =
      typeof metadata.conversationId === "string" ? metadata.conversationId : undefined;
    const executionId =
      typeof metadata.executionId === "string" ? metadata.executionId : undefined;

    logAIProviderEvent(
      createAIProviderLogEvent("ai_request_started", {
        correlationId,
        companyId,
        conversationId,
        executionId,
        providerKey: this.key,
        model: config.model,
        promptLength: input.prompt.length,
        streaming,
        mock: false,
      }),
    );

    logOpenAI("Request started", {
      companyId: companyId ?? null,
      conversationId: conversationId ?? null,
      executionId: executionId ?? null,
      model: config.model,
      providerKey: this.key,
      promptLength: input.prompt.length,
      messageCount: messages.length,
      streaming,
    });

    const body = buildChatCompletionBody(config.model, messages, metadata, streaming);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    };
    if (config.organizationId) {
      headers["OpenAI-Organization"] = config.organizationId;
    }

    try {
      return await waPerfMeasure(
        "OpenAI request",
        async () => {
          const response = await fetchWithRetry(
            `${config.baseUrl}/chat/completions`,
            {
              method: "POST",
              headers,
              body: JSON.stringify(body),
            },
            {
              timeoutMs: config.timeoutMs,
              maxRetries: config.maxRetries,
              fetchFn: this.options?.fetchFn,
              label: "OpenAI chat completion",
            },
          );

          if (streaming) {
            const result = await this.consumeStream(response, config.model, metadata);
            logAIProviderEvent(
              createAIProviderLogEvent("ai_response_completed", {
                correlationId,
                companyId,
                conversationId,
                executionId,
                providerKey: this.key,
                model: result.model,
                inputTokens: result.tokenUsage?.prompt_tokens,
                outputTokens: result.tokenUsage?.completion_tokens,
                totalTokens: result.tokenUsage?.total_tokens,
                latencyMs: Date.now() - started,
                streaming: true,
                mock: false,
              }),
            );
            logOpenAI("Response received", {
              companyId: companyId ?? null,
              conversationId: conversationId ?? null,
              executionId: executionId ?? null,
              model: result.model,
              streaming: true,
              executionTimeMs: Date.now() - started,
              responsePreview: String(result.text ?? "").slice(0, 200),
            });
            return result;
          }

          const payload = (await response.json()) as OpenAIChatCompletionResponse;
          const message = payload.choices?.[0]?.message;
          const text = message?.content ?? "";
          const finishReason = payload.choices?.[0]?.finish_reason ?? "stop";
          const tokenUsage = normalizeUsage(payload.usage);
          const toolCalls = parseToolCalls(message?.tool_calls);

          logAIProviderEvent(
            createAIProviderLogEvent("ai_response_completed", {
              correlationId,
              companyId,
              conversationId,
              executionId,
              providerKey: this.key,
              model: payload.model ?? config.model,
              inputTokens: tokenUsage?.prompt_tokens,
              outputTokens: tokenUsage?.completion_tokens,
              totalTokens: tokenUsage?.total_tokens,
              latencyMs: Date.now() - started,
              streaming: false,
              mock: false,
            }),
          );

          logOpenAI("Response received", {
            companyId: companyId ?? null,
            conversationId: conversationId ?? null,
            executionId: executionId ?? null,
            model: payload.model ?? config.model,
            streaming: false,
            finishReason,
            executionTimeMs: Date.now() - started,
            responsePreview: String(text).slice(0, 200),
            totalTokens: tokenUsage?.total_tokens ?? null,
          });

          return {
            text,
            model: payload.model ?? config.model,
            providerKey: this.key,
            mock: false,
            tokenUsage,
            finishReason,
            toolCalls,
            rawAssistantMessage: message ? { ...message } : undefined,
          };
        },
        { model: config.model, streaming },
      );
    } catch (error) {
      logOpenAI("Error", {
        companyId: companyId ?? null,
        conversationId: conversationId ?? null,
        executionId: executionId ?? null,
        model: config.model,
        executionTimeMs: Date.now() - started,
      });
      logOpenAIError("OpenAI chat completion failed", error, {
        companyId: companyId ?? null,
        conversationId: conversationId ?? null,
        executionId: executionId ?? null,
        model: config.model,
        executionTimeMs: Date.now() - started,
      });
      logAIProviderEvent(
        createAIProviderLogEvent("ai_request_failed", {
          correlationId,
          companyId,
          conversationId,
          executionId,
          providerKey: this.key,
          model: config.model,
          latencyMs: Date.now() - started,
          streaming,
          mock: false,
          errorMessage: error instanceof Error ? error.message : "OpenAI request failed.",
        }),
      );
      throw error;
    }
  }

  private async consumeStream(
    response: Response,
    model: string,
    metadata: GenerateMetadata,
  ): Promise<GenerateResult> {
    const reader = response.body?.getReader();
    if (!reader) {
      throw new AIProviderConfigurationError("OpenAI streaming response did not include a body.");
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let finishReason = "stop";
    let tokenUsage: ProviderTokenUsage | undefined;
    let resolvedModel = model;

    const consumeSseLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;

      const payloadText = trimmed.slice(5).trim();
      if (!payloadText || payloadText === "[DONE]") return;

      const payload = JSON.parse(payloadText) as OpenAIChatCompletionResponse;
      resolvedModel = payload.model ?? resolvedModel;
      const delta = payload.choices?.[0]?.delta?.content ?? "";
      if (delta) {
        text += delta;
        metadata.onChunk?.(delta);
      }
      if (payload.choices?.[0]?.finish_reason) {
        finishReason = payload.choices[0].finish_reason ?? finishReason;
      }
      if (payload.usage) {
        tokenUsage = normalizeUsage(payload.usage);
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        consumeSseLine(line);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      try {
        consumeSseLine(buffer);
      } catch {
        // Incomplete trailing SSE buffer after stream close.
      }
    }

    return {
      text,
      model: resolvedModel,
      providerKey: this.key,
      mock: false,
      tokenUsage,
      finishReason,
    };
  }

  async classify(input: ClassifyInput): Promise<ClassifyResult> {
    const labels = input.labels?.length ? input.labels.join(", ") : "general, billing, support";
    const result = await this.generate({
      prompt: `Classify the following text into one of these labels: ${labels}.\nRespond with only the label.\n\nText:\n${input.text}`,
      metadata: { temperature: 0, max_tokens: 32, response_format: "text" },
    });
    const label = result.text.trim().split(/\s+/)[0]?.replace(/[^\w-]/g, "") ?? "general";
    return {
      label: input.labels?.includes(label) ? label : input.labels?.[0] ?? label,
      confidence: 0.82,
      providerKey: this.key,
      mock: false,
    };
  }

  async embed(input: EmbedInput): Promise<EmbedResult> {
    const config = this.resolveConfig(input.model);
    const response = await fetchWithRetry(
      `${config.baseUrl}/embeddings`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          input: input.text,
          model: config.model.includes("embedding") ? config.model : "text-embedding-3-small",
        }),
      },
      {
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        fetchFn: this.options?.fetchFn,
        label: "OpenAI embeddings",
      },
    );

    const payload = (await response.json()) as {
      data?: Array<{ embedding: number[] }>;
      model?: string;
    };

    const vector = payload.data?.[0]?.embedding ?? [];
    return {
      vector,
      dimensions: vector.length,
      model: payload.model ?? "text-embedding-3-small",
      providerKey: this.key,
      mock: false,
    };
  }

  async health(): Promise<HealthResult> {
    try {
      this.resolveConfig();
      return {
        status: "connected",
        providerKey: this.key,
        message: "OpenAI chat adapter is configured.",
        checkedAt: new Date().toISOString(),
        mock: false,
      };
    } catch (error) {
      return {
        status: "warning",
        providerKey: this.key,
        message: error instanceof Error ? error.message : "OpenAI configuration invalid.",
        checkedAt: new Date().toISOString(),
        mock: false,
      };
    }
  }

  async models(): Promise<ModelsResult> {
    const config = this.resolveConfig();
    return {
      models: [
        {
          id: config.model,
          displayName: config.model,
          supportsGenerate: true,
          supportsClassify: true,
          supportsEmbed: false,
        },
      ],
      providerKey: this.key,
      mock: false,
    };
  }
}

function isGpt5FamilyModel(model: string): boolean {
  return model.trim().toLowerCase().startsWith("gpt-5");
}

function buildChatCompletionBody(
  model: string,
  messages: OpenAIChatMessage[],
  metadata: GenerateMetadata,
  streaming: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages,
    stream: streaming,
  };

  if (streaming) {
    body.stream_options = { include_usage: true };
  }

  const completionLimit =
    typeof metadata.max_completion_tokens === "number"
      ? metadata.max_completion_tokens
      : metadata.max_tokens ?? 1024;

  if (isGpt5FamilyModel(model)) {
    body.max_completion_tokens = completionLimit;
    if (metadata.temperature === 1) {
      body.temperature = 1;
    }
    if (metadata.top_p !== undefined) body.top_p = metadata.top_p;
    if (metadata.presence_penalty !== undefined) body.presence_penalty = metadata.presence_penalty;
    if (metadata.frequency_penalty !== undefined) body.frequency_penalty = metadata.frequency_penalty;
  } else {
    body.temperature = metadata.temperature ?? 0.7;
    body.top_p = metadata.top_p ?? 1;
    body.presence_penalty = metadata.presence_penalty ?? 0;
    body.frequency_penalty = metadata.frequency_penalty ?? 0;
    body.max_tokens = completionLimit;
  }

  if (metadata.response_format === "json") {
    body.response_format = { type: "json_object" };
  }

  if (Array.isArray(metadata.tools) && metadata.tools.length > 0) {
    body.tools = metadata.tools;
    body.tool_choice = metadata.toolChoice ?? "auto";
  }

  return body;
}

function resolveChatMessages(
  prompt: string,
  metadata: GenerateMetadata,
): OpenAIChatMessage[] {
  if (Array.isArray(metadata.chatMessages) && metadata.chatMessages.length > 0) {
    return metadata.chatMessages.map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
      ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
    }));
  }
  return parsePromptToMessages(prompt);
}

function parseToolCalls(
  toolCalls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>,
) {
  if (!toolCalls?.length) return undefined;
  return toolCalls.map((call) => ({
    id: call.id,
    name: call.function.name,
    arguments: parseToolArguments(call.function.arguments),
  }));
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function parsePromptToMessages(prompt: string): OpenAIChatMessage[] {
  const systemMatch = prompt.match(/^System:\s*([\s\S]*?)(?:\nUser:|$)/i);
  const userMatch = prompt.match(/\nUser:\s*([\s\S]*)$/i);

  if (systemMatch && userMatch) {
    return [
      { role: "system", content: systemMatch[1].trim() },
      { role: "user", content: userMatch[1].trim() },
    ];
  }

  return [{ role: "user", content: prompt.trim() }];
}

function normalizeUsage(usage?: {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}): ProviderTokenUsage | undefined {
  if (!usage) return undefined;
  const promptTokens = usage.prompt_tokens ?? 0;
  const completionTokens = usage.completion_tokens ?? 0;
  const totalTokens = usage.total_tokens ?? promptTokens + completionTokens;
  if (totalTokens <= 0) return undefined;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    source: "provider",
  };
}
