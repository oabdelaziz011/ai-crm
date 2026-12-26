import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const sql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "migrations", "591_first_party_email_verification_runtime.sql"),
  "utf8",
);

describe("migration 591 first-party email verification runtime", () => {
  it("follows the current main schema and stays unique", () => {
    const files = readdirSync(join(dirname(fileURLToPath(import.meta.url)), "..", "migrations")).filter((name) =>
      /^\d{3}_/.test(name),
    );
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.equal(numbers.filter((value) => value === 591).length, 1);
    assert.equal(files.includes("557_restaurant_pos_board_item_prices.sql"), true);
    assert.equal(files.includes("591_first_party_email_verification_runtime.sql"), true);
  });

  it("creates the exemption and policy tables without rewriting users", () => {
    assert.match(sql, /create table if not exists app_runtime\.email_verification_exemptions/);
    assert.match(sql, /create table if not exists app_runtime\.email_verification_policy/);
    assert.match(sql, /add column if not exists company_id uuid/);
    assert.doesNotMatch(sql, /drop table|truncate|update auth\.users|delete from auth\.users/i);
  });

  it("keeps the runtime tables off anon and authenticated roles", () => {
    assert.match(sql, /revoke all on table app_runtime\.email_verification_exemptions from public, anon, authenticated/);
    assert.match(sql, /revoke all on table app_runtime\.email_verification_policy from public, anon, authenticated/);
  });
});
