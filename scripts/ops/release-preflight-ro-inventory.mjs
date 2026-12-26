/**
 * Read-only migration inventory analysis for ops/release-preflight-ro.
 * Never connects with write privileges, never applies migrations, never prints secrets.
 */

export const EXPECTED_VERSIONS = [
  "500",
  "502",
  "532",
  ...Array.from({ length: 595 - 533 + 1 }, (_, index) => String(533 + index)),
];

/** Historical versions that may already be applied and are not release-window gaps. */
export const BASELINE_VERSIONS = [
  "501",
  ...Array.from({ length: 531 - 503 + 1 }, (_, index) => String(503 + index)),
];

export const ALLOWED_VERSIONS = [...EXPECTED_VERSIONS, ...BASELINE_VERSIONS];

const SECRET_KEY_PATTERN = /(secret|password|token|key|authorization|database_url|connection)/i;

export function analyzeMigrationInventory(input) {
  const expected = [...(input.expectedVersions ?? EXPECTED_VERSIONS)];
  const allowed = new Set(input.allowedVersions ?? ALLOWED_VERSIONS);
  const expectedSet = new Set(expected);
  const rows = Array.isArray(input.appliedRows) ? input.appliedRows : [];
  const inaccessible = input.accessible === false;

  if (inaccessible) {
    return {
      evidence: "unavailable",
      accessible: false,
      reason: input.reason || "database_inaccessible",
      missing: [],
      unexpected: [],
      duplicates: [],
      outOfOrder: [],
      inconsistent: [],
      appliedExpected: [],
    };
  }

  const counts = new Map();
  const namesByVersion = new Map();
  for (const row of rows) {
    const version = String(row?.version ?? "").trim();
    if (!version) continue;
    counts.set(version, (counts.get(version) ?? 0) + 1);
    const name = row?.name == null ? "" : String(row.name);
    const names = namesByVersion.get(version) ?? [];
    names.push(name);
    namesByVersion.set(version, names);
  }

  const duplicates = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([version, count]) => ({ version, count }))
    .sort((left, right) => left.version.localeCompare(right.version, undefined, { numeric: true }));

  const appliedExpected = expected.filter((version) => counts.has(version));
  const missing = expected.filter((version) => !counts.has(version));

  const unexpected = [...counts.keys()]
    .filter((version) => {
      if (allowed.has(version) || expectedSet.has(version)) return false;
      if (!/^\d+$/.test(version)) return false;
      if (version.length > 4) return false;
      const numeric = Number(version);
      return numeric >= 500;
    })
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));

  const outOfOrder = [];
  for (let index = 0; index < expected.length; index += 1) {
    const version = expected[index];
    if (counts.has(version)) continue;
    const laterPresent = expected.slice(index + 1).some((later) => counts.has(later));
    if (laterPresent) outOfOrder.push(version);
  }

  const inconsistent = [];
  for (const [version, names] of namesByVersion.entries()) {
    const distinct = [...new Set(names.filter((name) => name !== ""))];
    if (distinct.length > 1) inconsistent.push({ version, names: distinct });
  }

  return {
    evidence: "verified",
    accessible: true,
    missing,
    unexpected,
    duplicates,
    outOfOrder,
    inconsistent,
    appliedExpected,
  };
}

export function formatInventoryReport(analysis) {
  const lines = [];
  lines.push(`inventory_evidence=${analysis.evidence}`);
  lines.push(`inventory_accessible=${analysis.accessible ? "yes" : "no"}`);
  if (!analysis.accessible) {
    lines.push(`inventory_unavailable_reason=${analysis.reason}`);
    lines.push("inventory_verification=unavailable");
    return lines.join("\n");
  }
  lines.push(`inventory_missing=${analysis.missing.join(",") || "none"}`);
  lines.push(`inventory_unexpected=${analysis.unexpected.join(",") || "none"}`);
  lines.push(
    `inventory_duplicates=${
      analysis.duplicates.map((item) => `${item.version}x${item.count}`).join(",") || "none"
    }`,
  );
  lines.push(`inventory_out_of_order=${analysis.outOfOrder.join(",") || "none"}`);
  lines.push(
    `inventory_inconsistent=${
      analysis.inconsistent.map((item) => item.version).join(",") || "none"
    }`,
  );
  lines.push(
    analysis.missing.length || analysis.unexpected.length || analysis.duplicates.length || analysis.outOfOrder.length || analysis.inconsistent.length
      ? "inventory_verification=failed"
      : "inventory_verification=passed",
  );
  return lines.join("\n");
}

export function redactBackupListing(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => {
      if (SECRET_KEY_PATTERN.test(line) && /=/.test(line)) {
        return line.replace(/=.*/, "=[redacted]");
      }
      return line;
    })
    .join("\n");
}

export function secretPresence(value) {
  if (value == null) return { state: "missing", length: 0 };
  if (value === "") return { state: "empty", length: 0 };
  return { state: "set", length: String(value).length };
}
