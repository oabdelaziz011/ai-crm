/**
 * Phase 1 restaurant settings wiring.
 * Run: pnpm exec tsx --test scripts/restaurant-settings-foundation.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DASHBOARD_ROUTE_REGISTRY, DASHBOARD_SIDEBAR_GROUPS, getDashboardRouteById, isDashboardRoutePermitted } from "../src/config/dashboard-route-registry.ts";
import { BILLING_FEATURE_CODES } from "../src/lib/billing/feature-code-map.ts";
import { resolvePermissionFamilyId } from "../src/lib/rbac/permission-module-taxonomy.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

function read(rel: string) {
  return readFileSync(resolve(root, rel), "utf8");
}

describe("restaurant settings phase 1 wiring", () => {
  it("gates the restaurant route by permission and the restaurants feature", () => {
    const route = getDashboardRouteById("restaurant");
    assert.equal(route.path, "/dashboard/restaurant");
    assert.equal(route.permission, "restaurant.settings.view");
    assert.equal(route.commercialFeatureCode, "restaurants");
    assert.ok((BILLING_FEATURE_CODES as readonly string[]).includes("restaurants"));
    assert.equal(
      isDashboardRoutePermitted(route, false, (code) => code === "restaurant.settings.view", () => true, (code) => code === "restaurants"),
      true,
    );
    assert.equal(
      isDashboardRoutePermitted(route, false, (code) => code === "restaurant.settings.view", () => true, () => false),
      false,
    );
    const bookings = getDashboardRouteById("bookings");
    assert.equal(bookings.permission, "bookings.view");
    assert.equal(bookings.commercialFeatureCode, "bookings");
  });

  it("keeps existing company hub routes and the restaurant settings route", () => {
    const ids = DASHBOARD_ROUTE_REGISTRY.map((route) => route.id);
    assert.ok(ids.includes("website"));
    assert.ok(ids.includes("organization"));
    assert.ok(ids.includes("bookings"));
    assert.ok(ids.includes("restaurant"));
    const hub = DASHBOARD_SIDEBAR_GROUPS.find((group) => group.id === "company-hub");
    assert.deepEqual([...(hub?.childIds ?? [])], ["company", "website", "organization"]);
    const restaurants = DASHBOARD_SIDEBAR_GROUPS.find((group) => group.id === "restaurants");
    assert.ok(restaurants?.childIds.includes("restaurant-menu"));
    assert.equal(restaurants?.childIds.includes("restaurant"), false);
  });

  it("labels restaurant settings and permissions in en, ar, and de", () => {
    for (const locale of ["en", "ar", "de"] as const) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        navigation: { restaurant: string };
        restaurantSettings: { title: string; languages: Record<string, string> };
        companies?: unknown;
      };
      const catalog = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/permission-catalog.json`)) as {
        groups: Record<string, { label: string }>;
        codes: Record<string, { group: string }>;
      };
      assert.ok(common.navigation.restaurant, locale);
      assert.ok(common.restaurantSettings.title, locale);
      assert.deepEqual(Object.keys(common.restaurantSettings.languages).sort(), ["ar", "de", "en"]);
      assert.equal(catalog.codes["restaurant.settings.view"]?.group, "restaurants", locale);
      assert.equal(catalog.codes["restaurant.settings.manage"]?.group, "restaurants", locale);
      assert.ok(catalog.groups.restaurants?.label, locale);
    }
    assert.equal(resolvePermissionFamilyId("restaurants"), "company");
  });

  it("keeps restaurant notifications as a first-class restaurant settings tab", () => {
    const business = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-settings-page.tsx");
    const page = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-notifications-page.tsx");
    const registry = read("artifacts/login-app/src/config/settings-route-registry.ts");
    const nested = read("artifacts/login-app/src/pages/dashboard/settings/restaurant-notifications-page.tsx");
    assert.doesNotMatch(business, /restaurant_settings_save_notification_config/);
    assert.doesNotMatch(business, /restaurant-notifications-moved/);
    assert.match(business, /value="notifications"/);
    assert.match(business, /restaurantSettings.tabs.notifications/);
    assert.match(business, /RestaurantNotificationsPage embedded/);
    assert.match(page, /restaurant_settings_save_notification_config/);
    assert.match(page, /queryKey: \[SETTINGS_KEY, companyId, "notifications"\]/);
    assert.doesNotMatch(page, /queryKey: \[SETTINGS_KEY, companyId\]/);
    assert.match(page, /restaurant-customer-notifications-section/);
    assert.match(page, /restaurant-driver-notifications-section/);
    assert.match(page, /restaurant-notification-overview/);
    assert.match(page, /restaurant-template-library/);
    assert.match(page, /searchTemplates/);
    assert.match(page, /categoryFilter/);
    assert.match(page, /reconcileRestaurantNotificationTemplates/);
    assert.match(page, /automaticSubmissionHint/);
    assert.match(page, /validateConnection/);
    assert.match(page, /requiredTemplates/);
    assert.match(page, /whatsappAdminRequired/);
    assert.match(page, /isSettingsRoutePermitted/);
    assert.doesNotMatch(page, /templateNotActivatable/);
    assert.doesNotMatch(page, /submitSelected/);
    assert.match(registry, /\/restaurant\/notifications/);
    assert.match(registry, /hiddenFromNav: true/);
    assert.match(nested, /RestaurantSettingsPage/);
    for (const locale of ["en", "ar", "de"] as const) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        restaurantSettings: { customerNotifications: string; customerNotificationsHint: string; tabs: { notifications: string } };
        restaurantNotifications: { title: string; libraryTitle: string; automaticSubmissionHint: string; whatsappAdminRequired: string; requiredTemplates: string; groups: { readyForPickup: string } };
      };
      assert.ok(common.restaurantSettings.customerNotifications, locale);
      assert.ok(common.restaurantSettings.customerNotificationsHint, locale);
      assert.ok(common.restaurantSettings.tabs.notifications, locale);
      assert.ok(common.restaurantNotifications.title, locale);
      assert.ok(common.restaurantNotifications.libraryTitle, locale);
      assert.ok(common.restaurantNotifications.groups.readyForPickup, locale);
      assert.ok(common.restaurantNotifications.automaticSubmissionHint, locale);
      assert.ok(common.restaurantNotifications.whatsappAdminRequired, locale);
      assert.ok(common.restaurantNotifications.requiredTemplates, locale);
    }
  });

  it("reads a single accessible branch even when the RPC returns one row object", () => {
    const page = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-settings-page.tsx");
    assert.match(page, /restaurantRpcRows<BranchRow>\(/);
    assert.doesNotMatch(page, /\(data \?\? \[\]\) as BranchRow\[\]/);
  });

  it("lets restaurant admins view and edit delivery coverage priority", () => {
    const settings = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-settings-page.tsx");
    const details = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-delivery-details.tsx");
    const workspace = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-branch-workspace.tsx");
    assert.match(settings, /p_coverage_priority: coveragePriority/);
    assert.match(details, /p_coverage_priority: coveragePriority/);
    assert.match(workspace, /p_coverage_priority: coveragePriority/);
    assert.match(settings, /zonePriorityHint/);
    assert.match(details, /zonePriorityHint/);
    assert.match(workspace, /zonePriorityHint/);
    for (const locale of ["en", "ar", "de"] as const) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        restaurantOrders: { zonePriorityHint: string };
        restaurantDeliveryDetails: { zonePriorityHint: string };
      };
      assert.match(common.restaurantOrders.zonePriorityHint, /lower|أصغر|kleiner/i, locale);
      assert.ok(common.restaurantDeliveryDetails.zonePriorityHint, locale);
    }
  });
});
