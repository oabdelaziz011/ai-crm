/**
 * Contract: Quote create / approve-send / CRM sync / accept paths must NOT
 * create CRM Customers or convert Leads. Purchase confirmation is the Sales Order boundary.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../../");

function read(rel: string) {
  return readFileSync(resolve(root, rel), "utf8");
}

describe("quote lifecycle — no premature Customer / convertLead", () => {
  it("draft quote adapter never upserts/creates customers or convertLead", () => {
    const source = read("lib/ai-tool-router/src/adapters/supabase-quote-agent-ports.ts");
    assert.doesNotMatch(source, /\.from\(["']customers["']\)\s*\.insert/);
    assert.doesNotMatch(source, /upsertCustomer|createCustomer\(/);
    assert.doesNotMatch(source, /convertLead/);
  });

  it("quote draft-from-interest never converts leads or creates customers", () => {
    const source = read("lib/ai-tool-router/src/tools/quote-draft-from-interest.ts");
    assert.doesNotMatch(source, /convertLead/);
    assert.doesNotMatch(source, /upsertCustomer|createCustomer\(/);
  });

  it("quote send approval service never converts or creates customers", () => {
    const source = read(
      "artifacts/api-server/src/services/quote-send/quote-send-approval-service.ts",
    );
    assert.doesNotMatch(source, /convertLead/);
    assert.doesNotMatch(source, /upsertCustomer|createCustomer\(/);
  });

  it("quote send CRM sync advances stage only — no conversion", () => {
    const source = read("artifacts/api-server/src/services/quote-send/quote-send-crm-sync.ts");
    assert.doesNotMatch(source, /convertLead/);
    assert.doesNotMatch(source, /upsertCustomer|createCustomer\(/);
    assert.doesNotMatch(source, /\.from\(["']customers["']\)\s*\.insert/);
  });

  it("quote command accept status change does not create customers", () => {
    const source = read("lib/quote-platform/src/services/quote-command-service.ts");
    assert.doesNotMatch(source, /convertLead/);
    assert.doesNotMatch(source, /upsertCustomer|createCustomer\(/);
    assert.match(source, /accepted/);
  });

  it("documents accept ≠ purchase: conversion lives on sales-order purchase approval", () => {
    const purchase = read(
      "artifacts/login-app/src/lib/sales-orders/sales-order-purchase-approval.ts",
    );
    assert.match(purchase, /purchase confirmation boundary/i);
    assert.match(purchase, /convertLead/);
    assert.match(purchase, /upsertCustomerByPhone/);
  });
});
