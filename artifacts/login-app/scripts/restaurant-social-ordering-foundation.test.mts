/**
 * Phase 6 social channel ordering wiring.
 * Run: pnpm exec tsx --test scripts/restaurant-social-ordering-foundation.test.mts
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  RESTAURANT_BRANCH_MODES,
  RESTAURANT_CHANNEL_ORDERING_ERRORS,
  RESTAURANT_SOCIAL_CHANNEL_KEYS,
} from "../src/lib/restaurants/restaurant-social-ordering.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

function read(rel: string) {
  return readFileSync(resolve(root, rel), "utf8");
}

function keyPaths(value: unknown, prefix = ""): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keyPaths(child, prefix ? `${prefix}.${key}` : key)).sort();
}

const PAGE = "artifacts/login-app/src/pages/dashboard/restaurants/restaurant-settings-page.tsx";
const HELPERS = "artifacts/login-app/src/lib/restaurants/restaurant-social-ordering.ts";
const TOOL_DEFINITIONS = "lib/ai-tool-router/src/tools/restaurant-order-tool-definitions.ts";
const PURPOSES = "artifacts/login-app/src/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.ts";

const page = read(PAGE);
const socialSql = read("supabase/migrations/538_restaurant_social_ordering.sql");

const TOOL_KEYS = [
  "restaurant_get_ordering_context",
  "restaurant_list_branches",
  "restaurant_select_branch",
  "restaurant_browse_menu",
  "restaurant_get_menu_item",
  "restaurant_cart_add_item",
  "restaurant_cart_update_item",
  "restaurant_cart_remove_item",
  "restaurant_cart_summary",
  "restaurant_set_fulfillment",
  "restaurant_set_guest_contact",
  "restaurant_set_language",
  "restaurant_confirm_order",
  "restaurant_check_delivery_coverage",
  "restaurant_get_order_status",
  "restaurant_find_customer_orders",
  "restaurant_cancel_order",
  "restaurant_search_menu",
  "restaurant_check_item_availability",
  "restaurant_collect_location",
  "restaurant_read_customer_profile",
  "restaurant_resolve_fulfillment_branch",
  "restaurant_present_order_summary",
  "restaurant_read_payment_configuration",
  "restaurant_create_payment_link",
  "restaurant_send_payment_link",
  "restaurant_read_payment_status",
];

describe("restaurant social ordering phase 6 wiring", () => {
  it("ships migration 538 after 537", () => {
    const files = readdirSync(resolve(root, "supabase/migrations")).sort();
    const website = files.indexOf("537_restaurant_website_ordering.sql");
    const social = files.indexOf("538_restaurant_social_ordering.sql");
    assert.notEqual(website, -1);
    assert.ok(social > website);
  });

  it("lists and saves channel ordering through the 538 RPCs only", () => {
    for (const name of ["restaurant_channel_ordering_list", "restaurant_channel_ordering_save"]) {
      assert.match(page, new RegExp(`"${name}"`), name);
      assert.match(socialSql, new RegExp(`create or replace function public\\.${name}\\(`), name);
    }
    assert.match(page, /"restaurant_accessible_branches"/);
    assert.match(page, /RESTAURANT_SETTINGS_MANAGE/);
    assert.doesNotMatch(page, /from\("restaurant_channel_ordering"\)/);
    assert.doesNotMatch(page, /from\("company_channels"\)/);
    const saveArgs = read(HELPERS);
    for (const arg of ["p_company_channel_id", "p_enabled", "p_branch_mode", "p_dedicated_branch_id"]) {
      assert.match(saveArgs, new RegExp(`\\b${arg}\\b`), arg);
      assert.match(socialSql, new RegExp(`\\b${arg}\\b`), arg);
    }
    const executor = read("lib/contabo-runtime/src/data-executor.ts");
    const publicRpcs = executor.slice(executor.indexOf("const PUBLIC_RPCS"), executor.indexOf("export function isPublicRpc"));
    assert.doesNotMatch(publicRpcs, /restaurant_channel_ordering|restaurant_social/);
  });

  it("does not handle channel credentials", () => {
    assert.doesNotMatch(`${page}\n${read(HELPERS)}`, /access_token|app_secret|verify_token|api_key|credential|secret/i);
  });

  it("keeps social ordering copy aligned in en, ar, and de", () => {
    const paths: Record<string, string[]> = {};
    for (const locale of ["en", "ar", "de"]) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        restaurantSettings: { socialOrdering: Record<string, unknown> };
      };
      paths[locale] = keyPaths(common.restaurantSettings.socialOrdering);
    }
    assert.deepEqual(paths.ar, paths.en);
    assert.deepEqual(paths.de, paths.en);

    const used = [...page.matchAll(/"restaurantSettings\.socialOrdering\.([A-Za-z0-9_.]+)"/g)].map((match) => match[1] ?? "");
    assert.ok(used.length > 0);
    const dynamic = [
      ...RESTAURANT_BRANCH_MODES.flatMap((mode) => [mode, `${mode}Hint`]),
      ...RESTAURANT_SOCIAL_CHANNEL_KEYS.map((key) => `channels.${key}`),
      ...RESTAURANT_CHANNEL_ORDERING_ERRORS.map((code) => `errors.${code}`),
    ];
    assert.deepEqual([...used, ...dynamic].filter((key) => !paths.en?.includes(key)), []);
  });

  it("does not write sales orders or add Phase 7 reporting tables", () => {
    const statements = socialSql.replace(/^\s*--.*$/gm, "");
    assert.doesNotMatch(statements, /sales_order/);
    assert.doesNotMatch(`${page}\n${read(HELPERS)}`, /sales_order/);
    const tables = [...statements.matchAll(/create table if not exists public\.(\w+)/g)].map((match) => match[1] ?? "");
    assert.deepEqual(tables.sort(), ["restaurant_channel_ordering", "restaurant_social_order_contexts"]);
    assert.doesNotMatch(statements, /create (or replace )?(materialized )?view/);
  });

  it("registers the restaurant ordering tool keys", { skip: !existsSync(resolve(root, TOOL_DEFINITIONS)) }, () => {
    const definitions = read(TOOL_DEFINITIONS);
    const catalog = read("lib/ai-tool-router/src/llm-tool-catalog.ts");
    for (const key of TOOL_KEYS) assert.match(definitions, new RegExp(`\\b${key}\\b`), key);
    assert.match(catalog, /restaurant_order_agent/);
    assert.doesNotMatch(definitions, /sales_order/);
  });

  it(
    "defines the restaurant_order_confirmation WhatsApp purpose in en, ar, and de",
    { skip: !read(PURPOSES).includes("restaurant_order_confirmation") },
    async () => {
      const templates = await import("../src/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.ts");
      const purpose = "restaurant_order_confirmation" as Parameters<typeof templates.purposeTemplateBody>[0];
      assert.ok(templates.isWhatsAppMessagePurpose(purpose));
      const bodies = ["en_US", "ar", "de"].map((language) => templates.purposeTemplateBody(purpose, language));
      assert.equal(new Set(bodies).size, 3);
    },
  );
});
