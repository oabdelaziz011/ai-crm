const WELCOME_MARKER = "Configured welcome message:";

export function looksLikeRestaurantIdentityQuestion(text: string): boolean {
  const trimmed = text.trim().replace(/[!.,،?؟…]+$/gu, "").trim();
  if (!trimmed || trimmed.length > 48) return false;
  return /^(?:مطعم|مطاعم|المطعم|المطاعم)\s*(?:ايه|إيه|مين|اسمه|اسمها)?$|^(?:اسم|مين)\s*(?:المطعم|المطاعم|مطعمكم)$|^(?:which|what)\s+restaurant(?:\s+is\s+this)?$|^who are you$/iu.test(
    trimmed,
  );
}

export function configuredWelcomeFromBriefing(briefing: string | null | undefined): string | null {
  const text = briefing ?? "";
  const index = text.indexOf(WELCOME_MARKER);
  if (index < 0) return null;
  const lines = text
    .slice(index + WELCOME_MARKER.length)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines[0] || null;
}

export function restaurantWelcomeIdentityReply(
  briefing: string | null | undefined,
  latestCustomerText: string,
): string | null {
  if (!looksLikeRestaurantIdentityQuestion(latestCustomerText)) return null;
  return configuredWelcomeFromBriefing(briefing);
}
