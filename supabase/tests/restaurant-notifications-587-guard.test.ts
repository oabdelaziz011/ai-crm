import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/587_restaurant_notifications_template_library.sql"), "utf8");
const previous = readFileSync(resolve(here, "../migrations/586_restaurant_driver_whatsapp_notifications.sql"), "utf8");

describe("migration 587 restaurant notifications template library", () => {
  it("defaults new customer event configs off without rewriting existing settings", () => {
    assert.match(sql, /alter column customer_notification_config set default/);
    assert.match(sql, /"order_confirmed": false/);
    assert.equal((sql.match(/update public\.restaurant_settings/g) ?? []).length, 1);
    assert.doesNotMatch(sql, /update public\.restaurant_orders/);
  });

  it("keeps company approval on company_whatsapp_templates and expands driver completion", () => {
    assert.match(sql, /whatsapp_master_templates/);
    assert.match(sql, /delivery_completed/);
    assert.match(sql, /restaurant_driver_delivery_completed/);
    assert.match(previous, /customer_notification_config jsonb not null default '\{\}'::jsonb/);
    assert.doesNotMatch(sql, /create table if not exists public\.company_whatsapp_templates/);
  });

  it("keeps missing customer event keys enabled and new-row defaults explicit", () => {
    assert.match(previous, /if v_value is null then\s+return true;/);
    assert.match(previous, /Missing event keys keep the previous all-events behavior/);
    assert.match(sql, /"order_ready": false/);
    assert.match(sql, /"delivery_failed": false/);
    assert.doesNotMatch(sql, /customer_order_notifications_enabled\s*=\s*true/);
  });
});
