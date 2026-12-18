import {
  createSupabaseWhatsAppCredentialsLoader,
  whatsAppGraphBaseUrl,
} from "@workspace/channel-platform";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isWhatsAppCoexistenceEnabled } from "./whatsapp-embedded-signup-flags.js";

export type WhatsAppCoexistenceEligibility = {
  connected: boolean;
  phoneNumberId: string | null;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  platformType: string | null;
  isOnBizApp: boolean | null;
  accountMode: string | null;
  qualityRating: string | null;
  status: string | null;
  eligible: boolean;
  coexistenceFlagEnabled: boolean;
  reason: string;
  reasonCode:
    | "no_meta_connection"
    | "lookup_failed"
    | "eligible"
    | "eligible_disabled"
    | "cloud_api_not_on_biz_app"
    | "biz_app_unconfirmed";
  requiredFlow: "meta_embedded_signup";
};

export async function getWhatsAppCoexistenceEligibility(
  client: SupabaseClient,
  companyId: string,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<WhatsAppCoexistenceEligibility> {
  const coexistenceFlagEnabled = isWhatsAppCoexistenceEnabled();
  const credentials = await createSupabaseWhatsAppCredentialsLoader(client).loadByCompanyId(companyId);
  if (!credentials?.phoneNumberId || !credentials.accessToken) {
    return {
      connected: false,
      phoneNumberId: null,
      displayPhoneNumber: null,
      verifiedName: null,
      platformType: null,
      isOnBizApp: null,
      accountMode: null,
      qualityRating: null,
      status: null,
      eligible: false,
      coexistenceFlagEnabled,
      reason: "No Meta WhatsApp Cloud API connection is stored for this company.",
      reasonCode: "no_meta_connection",
      requiredFlow: "meta_embedded_signup",
    };
  }

  const version = credentials.apiVersion?.trim() || "v21.0";
  const fields =
    "display_phone_number,verified_name,quality_rating,status,platform_type,is_on_biz_app,account_mode,code_verification_status";
  const url = `${whatsAppGraphBaseUrl(version)}/${credentials.phoneNumberId}?fields=${fields}`;
  const response = await fetchFn(url, {
    headers: { Authorization: `Bearer ${credentials.accessToken}` },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const err = (body.error ?? {}) as Record<string, unknown>;
    return {
      connected: true,
      phoneNumberId: credentials.phoneNumberId,
      displayPhoneNumber: null,
      verifiedName: null,
      platformType: null,
      isOnBizApp: null,
      accountMode: null,
      qualityRating: null,
      status: null,
      eligible: false,
      coexistenceFlagEnabled,
      reason: `Meta eligibility lookup failed (${response.status}${typeof err.code === "number" ? `, code ${err.code}` : ""}).`,
      reasonCode: "lookup_failed",
      requiredFlow: "meta_embedded_signup",
    };
  }

  const platformType = typeof body.platform_type === "string" ? body.platform_type : null;
  const isOnBizApp = typeof body.is_on_biz_app === "boolean" ? body.is_on_biz_app : null;
  const eligible = isOnBizApp === true;
  let reason: string;
  let reasonCode: WhatsAppCoexistenceEligibility["reasonCode"];
  if (eligible) {
    reasonCode = coexistenceFlagEnabled ? "eligible" : "eligible_disabled";
    reason = coexistenceFlagEnabled
      ? "This number is on the WhatsApp Business app and can start Meta Embedded Signup Coexistence."
      : "This number is eligible, but Coexistence onboarding is disabled in this environment.";
  } else if (isOnBizApp === false && platformType === "CLOUD_API") {
    reasonCode = "cloud_api_not_on_biz_app";
    reason =
      "This number is already a Cloud API number and is not registered on the WhatsApp Business app (is_on_biz_app=false). Meta Coexistence onboards an existing Business app number. Do not start a second onboarding flow against the current connection.";
  } else {
    reasonCode = "biz_app_unconfirmed";
    reason = "Meta did not confirm WhatsApp Business app registration for this number.";
  }

  return {
    connected: true,
    phoneNumberId: credentials.phoneNumberId,
    displayPhoneNumber: typeof body.display_phone_number === "string" ? body.display_phone_number : null,
    verifiedName: typeof body.verified_name === "string" ? body.verified_name : null,
    platformType,
    isOnBizApp,
    accountMode: typeof body.account_mode === "string" ? body.account_mode : null,
    qualityRating: typeof body.quality_rating === "string" ? body.quality_rating : null,
    status: typeof body.status === "string" ? body.status : null,
    eligible,
    coexistenceFlagEnabled,
    reason,
    reasonCode,
    requiredFlow: "meta_embedded_signup",
  };
}
