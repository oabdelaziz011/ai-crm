export type ConversationMessage = {
  role: "customer" | "assistant" | "system";
  content: string;
  createdAt?: string | Date;
};

function timestampSortKey(value: string | Date | null | undefined): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
  }
  return "";
}

export type ConversationWindowConfig = {
  maxMessages?: number;
  tokenBudget?: number;
};

export type ConversationWindowResult = {
  messages: ConversationMessage[];
  trimmedCount: number;
  estimatedTokens: number;
};

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export class ConversationWindowManager {
  trim(messages: ConversationMessage[], config: ConversationWindowConfig = {}): ConversationWindowResult {
    const maxMessages = config.maxMessages ?? 20;
    const tokenBudget = config.tokenBudget ?? 4096;

    const chronological = [...messages].sort((a, b) => {
      const left = timestampSortKey(a.createdAt);
      const right = timestampSortKey(b.createdAt);
      if (!left || !right) return 0;
      return left.localeCompare(right);
    });

    let window = chronological.slice(-maxMessages);
    let trimmedCount = Math.max(0, chronological.length - window.length);
    let estimatedTokens = window.reduce((total, message) => total + estimateTokens(message.content), 0);

    while (estimatedTokens > tokenBudget && window.length > 1) {
      window = window.slice(1);
      trimmedCount += 1;
      estimatedTokens = window.reduce((total, message) => total + estimateTokens(message.content), 0);
    }

    return { messages: window, trimmedCount, estimatedTokens };
  }
}
