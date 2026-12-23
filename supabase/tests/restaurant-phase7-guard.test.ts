import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const files = [
  "539_restaurant_merchant_payments.sql",
  "540_restaurant_pos_kitchen.sql",
  "541_restaurant_delivery_assignment.sql",
  "542_restaurant_reporting.sql",
  "543_restaurant_pos_access.sql",
  "544_restaurant_kitchen_served_dine_in.sql",
  "545_restaurant_website_receipt.sql",
  "546_restaurant_ops_permissions.sql",
  "547_restaurant_payment_refund_balance.sql",
];
const sql = files.map((name) => readFileSync(resolve(migrationsDir, name), "utf8")).join("\n");

describe("restaurant phase 7 migrations", () => {
  it("follows migration 538 with unique sequential files", () => {
    const names = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    for (const file of files) assert.equal(names.filter((name) => name === file).length, 1, file);
    const ordered = [...names].sort();
    assert.ok(ordered.indexOf("538_restaurant_social_ordering.sql") < ordered.indexOf(files[0]!));
    assert.ok(ordered.indexOf(files[0]!) < ordered.indexOf(files[4]!));
  });

  it("keeps merchant credentials encrypted and payment RPCs off the public list", () => {
    assert.match(sql, /whatsapp_encrypt_secret|pgp_sym_encrypt/);
    assert.match(sql, /restaurant_payment_credentials_for_provider/);
    assert.match(sql, /restaurant_next_display_number/);
    assert.match(sql, /restaurant_delivery_assign/);
    assert.match(sql, /collected_revenue/);
    assert.match(sql, /order_type is distinct from 'dine_in'/);
    assert.match(sql, /receiptAvailable/);
    assert.match(sql, /restaurant_delivery_queue/);
    assert.match(sql, /restaurant_payment_refund_balance/);
    assert.match(sql, /internal\.restaurant_payment_captured/);
    assert.match(sql, /restaurant.pos.manage/);
    assert.doesNotMatch(
      readFileSync(resolve(migrationsDir, "545_restaurant_website_receipt.sql"), "utf8"),
      /guest_contact/,
    );
    assert.match(sql, /enable row level security/);
    const publicRpcs = readFileSync(resolve(here, "../../lib/contabo-runtime/src/data-executor.ts"), "utf8");
    const list = publicRpcs.slice(publicRpcs.indexOf("const PUBLIC_RPCS"), publicRpcs.indexOf("export function isPublicRpc"));
    assert.doesNotMatch(list, /restaurant_payment_/);
    assert.doesNotMatch(list, /restaurant_pos_/);
  });
});
