export const VERIFY_EMAIL_RESEND_COOLDOWN_SECONDS = 60;

const DELIVERY_KEY = "valueor.verify-email.delivery";
const COOLDOWN_PREFIX = "valueor.verify-email.resend-until:";

function cooldownKey(email: string): string {
  return `${COOLDOWN_PREFIX}${email.trim().toLowerCase()}`;
}

export function rememberVerificationDelivery(email: string, delivery: string | null | undefined): void {
  try {
    sessionStorage.setItem(DELIVERY_KEY, JSON.stringify({ email: email.trim().toLowerCase(), delivery: delivery ?? "" }));
  } catch {
    /* ignore quota / private mode */
  }
}

export function readRememberedVerificationDelivery(email: string): string | null {
  try {
    const raw = sessionStorage.getItem(DELIVERY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { email?: string; delivery?: string };
    if (parsed.email !== email.trim().toLowerCase()) return null;
    return parsed.delivery || null;
  } catch {
    return null;
  }
}

export function startVerificationResendCooldown(
  email: string,
  seconds = VERIFY_EMAIL_RESEND_COOLDOWN_SECONDS,
): number {
  const until = Date.now() + Math.max(1, seconds) * 1000;
  try {
    sessionStorage.setItem(cooldownKey(email), String(until));
  } catch {
    /* ignore */
  }
  return until;
}

export function remainingVerificationResendSeconds(email: string): number {
  try {
    const raw = sessionStorage.getItem(cooldownKey(email));
    const until = raw ? Number(raw) : 0;
    if (!Number.isFinite(until) || until <= 0) return 0;
    return Math.max(0, Math.ceil((until - Date.now()) / 1000));
  } catch {
    return 0;
  }
}

export function verificationDeliverySucceeded(delivery: string | null | undefined): boolean {
  return delivery === "sent" || delivery === "accepted" || delivery === "not_attempted";
}
