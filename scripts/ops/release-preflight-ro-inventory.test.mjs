import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALLOWED_VERSIONS,
  BASELINE_VERSIONS,
  EXPECTED_VERSIONS,
  analyzeMigrationInventory,
  formatInventoryReport,
  redactBackupListing,
  secretPresence,
} from "./release-preflight-ro-inventory.mjs";

function rowsFor(versions, namePrefix = "mig") {
  return versions.map((version) => ({ version, name: `${namePrefix}_${version}` }));
}

describe("release preflight RO inventory", () => {
  it("covers 533-557, 558-588, and 589-595", () => {
    for (const version of ["533", "557", "558", "588", "589", "590", "591", "592", "595"]) {
      assert.equal(EXPECTED_VERSIONS.includes(version), true, version);
    }
    assert.equal(EXPECTED_VERSIONS.includes("501"), false);
    assert.equal(BASELINE_VERSIONS.includes("501"), true);
    assert.equal(ALLOWED_VERSIONS.includes("531"), true);
  });

  it("reports missing expected migrations without claiming success", () => {
    const applied = EXPECTED_VERSIONS.filter((version) => version !== "570" && version !== "591");
    const analysis = analyzeMigrationInventory({ appliedRows: rowsFor(applied) });
    assert.deepEqual(analysis.missing, ["570", "591"]);
    assert.equal(analysis.evidence, "verified");
    assert.match(formatInventoryReport(analysis), /inventory_verification=failed/);
    assert.match(formatInventoryReport(analysis), /inventory_missing=570,591/);
  });

  it("reports unexpected versions inside the release window", () => {
    const analysis = analyzeMigrationInventory({
      appliedRows: [
        ...rowsFor(EXPECTED_VERSIONS),
        { version: "5601", name: "nope" },
        { version: "545a", name: "bad" },
        { version: "20260728222949", name: "timestamp_history" },
      ],
    });
    assert.deepEqual(analysis.unexpected, ["5601"]);
    const withBaseline = analyzeMigrationInventory({
      appliedRows: [...rowsFor(EXPECTED_VERSIONS), { version: "503", name: "historical" }],
    });
    assert.deepEqual(withBaseline.unexpected, []);
    const withUnexpected = analyzeMigrationInventory({
      appliedRows: [...rowsFor(EXPECTED_VERSIONS), { version: "596", name: "future" }],
    });
    assert.deepEqual(withUnexpected.unexpected, ["596"]);
  });

  it("detects duplicate and inconsistent migration records", () => {
    const analysis = analyzeMigrationInventory({
      appliedRows: [
        ...rowsFor(EXPECTED_VERSIONS),
        { version: "588", name: "restaurant_whatsapp_template_jobs" },
        { version: "588", name: "other_name" },
      ],
    });
    assert.deepEqual(analysis.duplicates, [{ version: "588", count: 3 }]);
    assert.equal(analysis.inconsistent[0]?.version, "588");
    assert.match(formatInventoryReport(analysis), /inventory_verification=failed/);
  });

  it("detects out-of-order history when a later version is present and an earlier one is missing", () => {
    const applied = EXPECTED_VERSIONS.filter((version) => Number(version) < 558 || Number(version) >= 589);
    const analysis = analyzeMigrationInventory({ appliedRows: rowsFor(applied) });
    assert.equal(analysis.missing.includes("558"), true);
    assert.equal(analysis.missing.includes("588"), true);
    assert.equal(analysis.outOfOrder.includes("558"), true);
    assert.equal(analysis.outOfOrder.includes("588"), true);
  });

  it("distinguishes inaccessible database evidence from successful verification", () => {
    const analysis = analyzeMigrationInventory({
      accessible: false,
      reason: "psql_failed",
      appliedRows: rowsFor(EXPECTED_VERSIONS),
    });
    assert.equal(analysis.evidence, "unavailable");
    assert.equal(analysis.accessible, false);
    const report = formatInventoryReport(analysis);
    assert.match(report, /inventory_evidence=unavailable/);
    assert.match(report, /inventory_verification=unavailable/);
    assert.doesNotMatch(report, /inventory_verification=passed/);
  });

  it("redacts backup listings and reports secret presence without values", () => {
    const listing = redactBackupListing("nightly.dump\nDATABASE_URL=postgres://secret\nsize=12");
    assert.match(listing, /DATABASE_URL=\[redacted\]/);
    assert.doesNotMatch(listing, /postgres:\/\/secret/);
    assert.deepEqual(secretPresence(undefined), { state: "missing", length: 0 });
    assert.deepEqual(secretPresence(""), { state: "empty", length: 0 });
    assert.deepEqual(secretPresence("abcd"), { state: "set", length: 4 });
  });
});
