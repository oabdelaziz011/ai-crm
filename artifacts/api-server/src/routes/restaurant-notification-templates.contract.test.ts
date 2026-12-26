import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const route = readFileSync(resolve(here, "restaurant-notification-templates.ts"), "utf8");
const page = readFileSync(
  resolve(here, "../../../login-app/src/pages/dashboard/restaurants/restaurant-notifications-page.tsx"),
  "utf8",
);
const onboarding = readFileSync(resolve(here, "../services/whatsapp-templates/whatsapp-onboarding-templates.ts"), "utf8");

describe("restaurant notification template routes", () => {
  it("scopes provider status to the authenticated company and never returns secrets", () => {
    assert.match(route, /companyOf\(req\)/);
    assert.match(route, /restaurant\.settings\.view/);
    assert.match(route, /get_company_whatsapp_settings/);
    assert.doesNotMatch(route, /access_token_encrypted/);
    assert.doesNotMatch(route, /hasAccessToken: credentials/);
    assert.match(route, /hasAccessToken,/);
    assert.match(route, /error: report\.ok \? null : "connection_test_failed"/);
  });

  it("starts automatic restaurant template reconciliation without submitting unrelated purposes", () => {
    assert.match(route, /reconcileRestaurantNotificationTemplates/);
    assert.match(onboarding, /WHATSAPP_MODULE_OPTIONAL_PURPOSES/);
    assert.match(onboarding, /reconcileRestaurantNotificationTemplates/);
    assert.match(page, /reconcileRestaurantNotificationTemplates/);
    assert.doesNotMatch(page, /submitSelected/);
    assert.match(page, /whatsappAdminRequired/);
    assert.match(page, /isSettingsRoutePermitted/);
    assert.match(page, /requiredTemplates/);
  });

  it("requires the WhatsApp channel entitlement before reconcile or retry", () => {
    const reconcile = route.indexOf('"/restaurant/notifications/templates/reconcile"');
    const retry = route.indexOf('"/restaurant/notifications/templates/retry-failed"');
    assert.ok(reconcile > 0 && retry > reconcile);
    assert.match(route.slice(reconcile, retry), /assertRouteCommercialFeature\(companyId, "whatsapp_channel"\)/);
    assert.match(route.slice(retry), /assertRouteCommercialFeature\(companyId, "whatsapp_channel"\)/);
  });
});
