import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { execFileSync } from "node:child_process";

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "supabase_db_project", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", query],
    { encoding: "utf8" },
  ).trim();
}

describe("WhatsApp restaurant payment link database rules", () => {
  it("lets Stripe settle restaurant payment webhooks", () => {
    const allowed = sql(`
      select position('stripe' in pg_get_functiondef('public.restaurant_payment_apply_webhook_core'::regproc)) > 0
    `);
    assert.equal(allowed, "t");
  });

  it("matches social online payment availability to the restaurant confirm gate", () => {
    const gated = sql(`
      select position('company_payment_module_enabled' in pg_get_functiondef('public.restaurant_social_payment_configuration'::regproc)) > 0
    `);
    assert.equal(gated, "t");
  });

  it("catalogues payment-link templates without marking any company template approved", () => {
    const catalogued = sql(`
      select count(*) from public.whatsapp_master_templates
      where purpose_key = 'restaurant_customer_payment_link'
    `);
    assert.equal(catalogued, "3");
    const approved = sql(`
      select count(*) from public.company_whatsapp_templates
      where purpose_key = 'restaurant_customer_payment_link' and meta_status = 'APPROVED'
    `);
    assert.equal(approved, "0");
  });

  it("keeps the local Paymob credentials fingerprint unchanged", () => {
    const fingerprint = sql(`
      select md5(credentials_encrypted) || ',' || length(credentials_encrypted) || ',' || connection_status
      from public.company_payment_accounts
      where id = 'ee60537d-f093-4482-a336-ee1a46558192'
    `);
    assert.equal(fingerprint, "b16d6aa65dfcb87e841c4418fad7cac0,406,verified");
  });
});
