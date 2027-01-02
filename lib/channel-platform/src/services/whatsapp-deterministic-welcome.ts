import type { AiEmployeeEngagementState } from "./ai-employee-engagement-session.js";
import { hasEngagementWelcomeDelivered } from "./ai-employee-engagement-session.js";

/** @deprecated Conversation-scoped welcome marker — not used for WhatsApp welcome gating. */
export const AI_EMPLOYEE_WELCOME_DELIVERED_AT_KEY = "welcomeDeliveredAt";

/** @deprecated Conversation-scoped welcome marker — not used for WhatsApp welcome gating. */
export function readWelcomeDeliveredAt(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  const value = metadata?.[AI_EMPLOYEE_WELCOME_DELIVERED_AT_KEY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** @deprecated Conversation-scoped welcome marker — not used for WhatsApp welcome gating. */
export function buildWelcomeDeliveredMetadataPatch(deliveredAt?: string): Record<string, unknown> {
  return {
    [AI_EMPLOYEE_WELCOME_DELIVERED_AT_KEY]: deliveredAt ?? new Date().toISOString(),
  };
}

export function shouldAttemptWhatsAppDeterministicWelcome(input: {
  engagement: AiEmployeeEngagementState | null;
}): boolean {
  if (!input.engagement) return false;
  return !hasEngagementWelcomeDelivered(input.engagement);
}

/**
 * Pure greetings that are fully covered by the configured deterministic welcome.
 * After welcome is delivered on this turn, skip a second AI greeting reply.
 */
/** Later pure greetings still get a reply. They do not open a booking. */
function stripArabicTashkeel(value: string): string {
  return value.replace(/[\u064B-\u065F\u0670]/gu, "");
}

export function greetingFollowUpReply(text: string): string {
  const trimmed = stripArabicTashkeel(text).trim();
  if (/مساء/u.test(trimmed)) return "مساء الفل، أهلاً بيك. تحب أساعدك في إيه؟";
  if (/صباح/u.test(trimmed)) return "صباح النور، أهلاً بيك. تحب أساعدك في إيه؟";
  return "أهلاً بيك. تحب أساعدك في إيه؟";
}

export function isGreetingOnlyInboundText(text: string | null | undefined): boolean {
  const trimmed =
    typeof text === "string" ? stripArabicTashkeel(text).trim() : "";
  if (!trimmed || trimmed.length > 48) return false;
  // Strip tashkeel/tanween first so WhatsApp "مساءً الخير" is greeting-only.
  // Optional trailing ا covers stripped tanween forms like "صباحًا" → "صباحا".
  return /^(?:(?:مساء|صباح)ا?\s*(?:الخير|النور|الفل|الورد)|السلام\s*عليكم(?:\s*ورحمة\s*الله(?:\s*وبركاته)?)?|سلام|أهلاً?(?:\s*بك)?|اهلا(?:\s*بيك)?|مرحبا(?:ً)?|هاي|hello|hi|hey|ازيك|إزيك|عامل(?:ة)?\s+ايه|كيفك|كيف\s+حالك|اخبارك|أخبارك)[!!.؟?\s]*$/iu.test(
    trimmed,
  );
}
