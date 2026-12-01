import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const en = JSON.parse(
  fs.readFileSync(path.join(appRoot, "src/locales/en/common.json"), "utf8"),
);
const de = JSON.parse(
  fs.readFileSync(path.join(appRoot, "src/locales/de/common.json"), "utf8"),
);

const priorityNamespaces = [
  "navigation",
  "appShell",
  "auth",
  "common",
  "buttons",
  "forms",
  "dialogs",
  "errors",
  "status",
  "dashboard",
  "notifications",
  "pages",
  "documentTitle",
  "languages",
  "companies",
  "users",
  "roles",
  "permissions",
  "profiles",
  "billing",
  "omnichannel",
  "tickets",
  "leads",
  "opportunities",
  "products",
  "quotes",
  "scheduling",
  "workspace",
  "companyOnboarding",
];

function flatten(node, prefix = [], output = new Map()) {
  for (const [key, value] of Object.entries(node)) {
    const keyPath = [...prefix, key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      flatten(value, keyPath, output);
    } else {
      output.set(keyPath.join("\u0000"), value);
    }
  }
  return output;
}

function placeholders(value) {
  return typeof value === "string" ? (value.match(/\{\{[^{}]+\}\}/g) ?? []).sort() : [];
}

test("German locale keeps full English key and placeholder parity", () => {
  const enTopLevel = Object.keys(en).sort();
  const deTopLevel = Object.keys(de).sort();
  assert.deepEqual(deTopLevel, enTopLevel);

  for (const namespace of priorityNamespaces) {
    const enLeaves = flatten(en[namespace]);
    const deLeaves = flatten(de[namespace]);
    assert.deepEqual(
      [...deLeaves.keys()].sort(),
      [...enLeaves.keys()].sort(),
      `${namespace} leaf keys`,
    );
    for (const [keyPath, enValue] of enLeaves) {
      const deValue = deLeaves.get(keyPath);
      assert.equal(typeof deValue, typeof enValue, `${namespace}.${keyPath} value type`);
      assert.deepEqual(
        placeholders(deValue),
        placeholders(enValue),
        `${namespace}.${keyPath} placeholders`,
      );
    }
  }
});

test("reports remaining English-equal string leaves", () => {
  const count = (namespaces) => {
    let total = 0;
    let equal = 0;
    for (const namespace of namespaces) {
      const enLeaves = flatten(en[namespace]);
      const deLeaves = flatten(de[namespace]);
      for (const [keyPath, enValue] of enLeaves) {
        if (typeof enValue !== "string") continue;
        total += 1;
        if (deLeaves.get(keyPath) === enValue) equal += 1;
      }
    }
    return { total, equal, percent: Number(((equal / total) * 100).toFixed(2)) };
  };

  const priority = count(priorityNamespaces);
  const wholeFile = count(Object.keys(en));
  console.log(
    `English-equal leaves: priority=${priority.equal}/${priority.total} (${priority.percent}%), ` +
      `whole-file=${wholeFile.equal}/${wholeFile.total} (${wholeFile.percent}%)`,
  );
});
