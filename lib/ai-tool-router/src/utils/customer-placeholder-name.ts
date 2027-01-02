/**
 * Auto-created or phone-derived CRM labels that are not a person name.
 * Safe to replace once a real customer name is known.
 */
export function isMetaChannelPlaceholderCustomerName(value: string | null | undefined): boolean {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return true;
  if (/^(messenger|instagram|facebook)\s+\d{8,}$/i.test(trimmed)) return true;
  // Diagnostic Graph probes stored the sender token as the display name.
  if (/^(messenger|instagram|facebook)\s+diag\.sender\.\S+$/i.test(trimmed)) return true;
  // Inbound drafts fall back to "WhatsApp +2010…" / "SMS +2010…" when no real name exists.
  if (/^(whatsapp|sms)\s+\+?\d{6,20}$/i.test(trimmed)) return true;
  const digits = trimmed.replace(/[\s+\-()]/g, "");
  // Phone fragments and full numbers are not a person name. "0101" must never be used as a greeting name.
  if (/^\d{1,20}$/.test(digits)) return true;
  return false;
}
