import {
  ONBOARDING_PHONE_DEFAULT_REGION,
  regionFromStoredPhone,
  validateOnboardingPhoneInput,
} from "@/lib/companies/onboarding/sync-owner-from-account";

export const EMPLOYEE_PHONE_DEFAULT_REGION = ONBOARDING_PHONE_DEFAULT_REGION;

export function employeePhoneRegionFromStored(phone: string | null | undefined): string {
  return regionFromStoredPhone(phone, EMPLOYEE_PHONE_DEFAULT_REGION);
}

/** Optional employee phone. Empty stays empty; a filled number is saved as E.164. */
export function resolveEmployeePhoneForSave(
  phone: string | null | undefined,
  region: string | null | undefined,
): { ok: true; phone: string | null } | { ok: false; code: "phone_region_required" | "invalid_phone" } {
  const validation = validateOnboardingPhoneInput({ phone, region, required: false });
  if (validation.code === "empty") return { ok: true, phone: null };
  if (validation.code === "ok" && validation.preview.phoneE164) {
    return { ok: true, phone: validation.preview.phoneE164 };
  }
  if (validation.code === "phone_region_required") {
    return { ok: false, code: "phone_region_required" };
  }
  return { ok: false, code: "invalid_phone" };
}
