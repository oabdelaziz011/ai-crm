import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "538_restaurant_social_ordering.sql"), "utf8");
const statements = sql.replace(/^\s*--.*$/gm, "");
const publicRpcs = readFileSync(resolve(here, "../../lib/contabo-runtime/src/data-executor.ts"), "utf8");

const TABLES = ["restaurant_channel_ordering", "restaurant_social_order_contexts"];

const AUTHENTICATED_RPCS = [
  "restaurant_channel_ordering_list",
  "restaurant_channel_ordering_save",
  "restaurant_social_menu",
];

const SERVICE_ROLE_RPCS = ["restaurant_social_context_get", "restaurant_social_context_upsert"];

function functionBody(name: string): string {
  const marker = name.startsWith("internal.")
    ? `create or replace function ${name}(`
    : `create or replace function public.${name}(`;
  const start = sql.indexOf(marker);
  assert.notEqual(start, -1, name);
  return sql.slice(start, sql.indexOf("\n$$;", start));
}

describe("migration 538 restaurant social ordering", () => {
  it("follows migration 537 and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.equal(numbers.filter((value) => value === 538).length, 1);
    const ordered = [...files].sort();
    assert.ok(ordered.includes("537_restaurant_website_ordering.sql"));
    assert.ok(ordered.indexOf("537_restaurant_website_ordering.sql") < ordered.indexOf("538_restaurant_social_ordering.sql"));
  });

  it("creates only the channel configuration and context tables, with the listed RPCs", () => {
    const created = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((match) => match[1] ?? "");
    assert.deepEqual(created.sort(), [...TABLES].sort());
    const functions = [...sql.matchAll(/create or replace function public\.(\w+)\(/g)].map((match) => match[1] ?? "");
    assert.deepEqual(functions.sort(), [...AUTHENTICATED_RPCS, ...SERVICE_ROLE_RPCS].sort());
    for (const table of TABLES) {
      assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`), table);
      assert.match(sql, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated`), table);
    }
    assert.match(sql, /company_channel_id uuid primary key references public\.company_channels\(id\) on delete cascade/);
    assert.match(sql, /conversation_id uuid primary key references public\.conversations\(id\) on delete cascade/);
  });

  it("limits channels and source_channel to whatsapp, messenger, and instagram", () => {
    assert.match(sql, /check \(source_channel in \('whatsapp', 'messenger', 'instagram'\)\)/);
    assert.match(sql, /check \(branch_mode in \('dedicated', 'shared'\)\)/);
    assert.match(sql, /constraint restaurant_channel_ordering_branch_mode_shape/);
    for (const name of ["restaurant_channel_ordering_list", "restaurant_channel_ordering_save", "internal.restaurant_channel_ordering_guard"]) {
      assert.match(functionBody(name), /ch\.key in \('whatsapp', 'messenger', 'instagram'\)/, name);
    }
  });

  it("keeps table writes behind the RPCs and contexts service_role only", () => {
    const tableGrants = [...statements.matchAll(/grant ([a-z, ]+) on table public\.(\w+) to ([a-z_, ]+);/g)].map(
      (match) => `${match[2]}:${match[3]}:${match[1]}`,
    );
    assert.deepEqual(tableGrants.sort(), [
      "restaurant_channel_ordering:authenticated:select",
      "restaurant_channel_ordering:service_role:select, insert, update",
      "restaurant_social_order_contexts:service_role:select, insert, update, delete",
    ]);
    assert.doesNotMatch(statements, /create policy \w+ on public\.restaurant_social_order_contexts/);
    assert.doesNotMatch(statements, /for (insert|update|delete) to authenticated/);
    assert.match(sql, /538 fail-closed: social order contexts are service_role only/);
  });

  it("gives anon no execute and keeps context RPCs off authenticated", () => {
    assert.doesNotMatch(statements, /grant [^;]*\bto\b[^;]*\banon\b/);
    for (const name of AUTHENTICATED_RPCS) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon;`), name);
      assert.match(sql, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated, service_role;`), name);
    }
    for (const name of SERVICE_ROLE_RPCS) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated;`), name);
      assert.match(sql, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role;`), name);
    }
    assert.match(sql, /538 fail-closed: social ordering RPC grants are too wide/);
    const list = publicRpcs.slice(publicRpcs.indexOf("const PUBLIC_RPCS"), publicRpcs.indexOf("export function isPublicRpc"));
    assert.doesNotMatch(list, /restaurant_channel_ordering|restaurant_social/);
  });

  it("checks permission on channel configuration and on the menu", () => {
    const list = functionBody("restaurant_channel_ordering_list");
    assert.match(list, /restaurant\.settings\.view/);
    assert.match(list, /restaurant_settings_forbidden/);
    assert.doesNotMatch(list, /secret|token|credential|config(uration)?\b\s*,/i);
    const save = functionBody("restaurant_channel_ordering_save");
    assert.match(save, /restaurant\.settings\.manage/);
    assert.doesNotMatch(save, /restaurant\.settings\.view/);
    assert.match(save, /internal\.restaurant_can_access_branch/);
    assert.match(save, /branch_not_accepting/);
    assert.match(save, /internal\.restaurant_audit/);
    const menu = functionBody("restaurant_social_menu");
    assert.match(menu, /auth\.role\(\), ''\) <> 'service_role'/);
    assert.match(menu, /restaurant_orders_forbidden/);
    assert.match(menu, /public\.is_feature_enabled\(p_company_id, 'restaurants'\)/);
    assert.match(menu, /mv\.status = 'published'/);
    assert.match(menu, /ip\.is_published/);
  });

  it("locks the conversation branch unless a change is forced", () => {
    assert.match(sql, /comment on column public\.restaurant_social_order_contexts\.branch_id is/);
    assert.match(sql, /does not switch it without p_force_branch_change/);
    assert.match(sql, /p_force_branch_change boolean default false/);
    const upsert = functionBody("restaurant_social_context_upsert");
    assert.match(upsert, /restaurant_social_branch_locked/);
    assert.match(upsert, /pg_advisory_xact_lock/);
    assert.match(upsert, /for update/);
    assert.match(upsert, /if v_branch_switched then\s+v_cart_id := null;/);
    assert.match(functionBody("internal.restaurant_social_context_guard"), /social_context_identity_immutable/);
  });

  it("seeds the restaurant ordering tools for the webhook AI runtime", () => {
    assert.match(sql, /insert into public\.tool_definitions/);
    for (const key of [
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
    ]) {
      assert.match(sql, new RegExp(`'${key}'`), key);
    }
  });

  it("does not write sales orders, add reporting, or enable payment", () => {
    assert.doesNotMatch(statements, /sales_order/);
    assert.doesNotMatch(statements, /create table if not exists public\.\w*(report|analytics|metric|stat|payment)\w*/);
    assert.doesNotMatch(statements, /create (or replace )?(materialized )?view/);
    assert.doesNotMatch(statements, /online_payment/);
    assert.doesNotMatch(statements, /insert into public\.(plan_features|company_feature_overrides|customers)/);
  });
});
