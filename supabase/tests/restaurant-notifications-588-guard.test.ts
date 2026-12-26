import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/588_restaurant_whatsapp_template_jobs.sql"), "utf8");

describe("migration 588 restaurant whatsapp template jobs", () => {
  it("creates a company-scoped job queue without rewriting notification settings", () => {
    assert.match(sql, /create table if not exists public\.restaurant_whatsapp_template_jobs/);
    assert.match(sql, /unique \(company_id, purpose_key, language_code\)/);
    assert.match(sql, /restaurant_whatsapp_template_job_claim/);
    assert.match(sql, /for update skip locked/);
    assert.doesNotMatch(sql, /update public\.restaurant_settings/);
    assert.doesNotMatch(sql, /access_token/);
  });
});
