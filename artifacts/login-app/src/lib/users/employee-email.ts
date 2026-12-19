const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmployeeEmail(value: string | null | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

export function validateEmployeeEmail(value: string | null | undefined): "ok" | "email_required" | "invalid_email" {
  const email = normalizeEmployeeEmail(value);
  if (!email) return "email_required";
  if (!EMAIL_PATTERN.test(email)) return "invalid_email";
  return "ok";
}
