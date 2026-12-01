import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const routePath = join(here, "whatsapp.ts");
const servicePath = join(here, "..", "services", "whatsapp-business-profile.ts");
const bodyLimitsPath = join(here, "..", "http", "body-limits.ts");
const clientPath = join(
  here,
  "..",
  "..",
  "..",
  "login-app",
  "src",
  "lib",
  "channels",
  "whatsapp-business-profile-client.ts",
);

describe("whatsapp business profile routes (security contracts)", () => {
  const route = readFileSync(routePath, "utf8");
  const service = readFileSync(servicePath, "utf8");
  const bodyLimits = readFileSync(bodyLimitsPath, "utf8");
  const client = readFileSync(clientPath, "utf8");

  it("requires auth, company scope, commercial feature, and settings.edit", () => {
    assert.match(route, /requireSupabaseAuth/);
    assert.match(route, /requireCompanyScope\("companyId"\)/);
    assert.match(route, /assertRouteCommercialFeature\(companyId, "whatsapp_channel"\)/);
    assert.match(route, /settings\.edit/);
    assert.match(route, /assertWhatsAppBusinessProfileAccess/);
  });

  it("exposes get/sync/update/picture endpoints under /whatsapp/business-profile", () => {
    for (const path of [
      "/whatsapp/business-profile/get",
      "/whatsapp/business-profile/sync",
      "/whatsapp/business-profile/update",
      "/whatsapp/business-profile/picture",
    ]) {
      assert.match(route, new RegExp(path.replace(/\//g, "\\/")));
    }
  });

  it("rejects client-supplied phoneNumberId on mutating endpoints", () => {
    assert.match(route, /BP_PHONE_NUMBER_ID_FORBIDDEN/);
    const updateIdx = route.indexOf("/whatsapp/business-profile/update");
    const pictureIdx = route.indexOf("/whatsapp/business-profile/picture");
    assert.ok(updateIdx >= 0 && pictureIdx > updateIdx);
    assert.match(
      route.slice(updateIdx, updateIdx + 1200),
      /phoneNumberId cannot be supplied by the client/,
    );
    assert.match(
      route.slice(pictureIdx, pictureIdx + 1200),
      /phoneNumberId cannot be supplied by the client/,
    );
  });

  it("resolves phone number id from tenant credentials only in the service", () => {
    assert.match(service, /loadByCompanyId/);
    assert.match(service, /BP_NOT_CONNECTED/);
    assert.match(service, /BP_PHONE_NUMBER_ID_MISSING/);
    assert.match(service, /profile_picture_handle/);
    assert.doesNotMatch(service, /media_id/);
  });

  it("uses Meta resumable upload + profile_picture_handle, never WhatsApp message media id", () => {
    assert.match(service, /\/uploads\?/);
    assert.match(service, /profile_picture_handle/);
    assert.match(service, /OAuth /);
    assert.match(service, /file_offset/);
    assert.doesNotMatch(service, /messaging_product[\s\S]{0,80}media_id/);
  });

  it("redacts access tokens from Meta error messages", () => {
    assert.match(service, /REDACTED/);
    assert.match(service, /access_token=\[REDACTED\]/);
    assert.match(service, /Bearer \[REDACTED\]/);
  });

  it("keeps picture JSON body limit elevated without raising the global API limit", () => {
    assert.match(bodyLimits, /WHATSAPP_PROFILE_PICTURE_JSON_LIMIT/);
    assert.match(bodyLimits, /\/api\/whatsapp\/business-profile\/picture/);
    assert.match(bodyLimits, /API_JSON_LIMIT = "1mb"/);
  });

  it("frontend client never embeds access tokens or app secrets", () => {
    assert.doesNotMatch(client, /ACCESS_TOKEN|APP_SECRET|EAA[A-Za-z0-9]/);
    assert.doesNotMatch(client, /VITE_META_|META_APP_SECRET|SUPABASE_SERVICE_ROLE/);
    assert.match(client, /\/whatsapp\/business-profile\/get/);
    assert.match(client, /\/whatsapp\/business-profile\/picture/);
  });

  it("auth + company scope run before business profile handlers", () => {
    const authIdx = route.indexOf("requireSupabaseAuth");
    const scopeIdx = route.indexOf('requireCompanyScope("companyId")');
    const getIdx = route.indexOf("/whatsapp/business-profile/get");
    assert.ok(authIdx >= 0 && scopeIdx > authIdx && getIdx > scopeIdx);
  });
});
