#!/usr/bin/env node
/**
 * Redacted Production env inventory and conservative repair.
 * Never prints secret values, connection strings, or raw env lines.
 *
 *   node scripts/redacted-production-env.mjs inventory --env /opt/valueor/.env
 *   node scripts/redacted-production-env.mjs fill-missing-from-process --env /opt/valueor/.env --pid 123
 */
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnvFile } from "./validate-vps-config.mjs";

const REQUIRED_KEYS = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_URL",
  "VITE_SUPABASE_URL",
];

const ALTERNATE_KEYS = [
  "SUPABASE_ANON_KEY",
  "SUPABASE_SECRET_KEY",
  "ANON_KEY",
  "SERVICE_ROLE_KEY",
  "VALUEOR_TOPOLOGY",
  "FIRST_PARTY_AUTH_SECRET",
  "DATABASE_URL",
];

function schemeOf(value) {
  const text = String(value ?? "").trim();
  if (!text) return "empty";
  if (/^https:\/\//i.test(text)) return "https";
  if (/^http:\/\//i.test(text)) return "http";
  if (/^postgres(ql)?:\/\//i.test(text)) return "postgres";
  return "other";
}

function lineFormat(text, key) {
  const patterns = [
    ["plain", new RegExp(`^${key}=`)],
    ["export", new RegExp(`^export[[:space:]]+${key}=`)],
    ["spaced", new RegExp(`^${key}[[:space:]]*=`)],
  ];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    for (const [name, pattern] of patterns) {
      if (pattern.test(line)) return name;
    }
  }
  return "absent";
}

function readProcessEnv(pid) {
  if (!pid || pid === "0") return {};
  const raw = readFileSync(`/proc/${pid}/environ`);
  const env = {};
  for (const entry of raw.toString("utf8").split("\0")) {
    if (!entry) continue;
    const index = entry.indexOf("=");
    if (index <= 0) continue;
    env[entry.slice(0, index)] = entry.slice(index + 1);
  }
  return env;
}

function describe(source, env, text, key) {
  const value = String(env[key] ?? "");
  return [
    `${source}_${key}_present=${value.trim() ? "yes" : "no"}`,
    `${source}_${key}_len=${value.trim().length}`,
    `${source}_${key}_scheme=${schemeOf(value)}`,
    text ? `${source}_${key}_format=${lineFormat(text, key)}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function inventory(envPath, pid) {
  const text = readFileSync(envPath, "utf8");
  const env = parseEnvFile(text);
  console.log(`env_file=${envPath}`);
  console.log(`env_bytes=${Buffer.byteLength(text)}`);
  console.log(`env_lines=${text.split(/\r?\n/).length}`);
  for (const key of [...REQUIRED_KEYS, ...ALTERNATE_KEYS]) {
    console.log(describe("file", env, text, key));
  }
  if (pid) {
    const processEnv = readProcessEnv(pid);
    console.log(`process_pid=${pid}`);
    for (const key of [...REQUIRED_KEYS, ...ALTERNATE_KEYS]) {
      console.log(describe("process", processEnv, "", key));
    }
  }
}

function fillMissingFromProcess(envPath, pid) {
  const text = readFileSync(envPath, "utf8");
  const env = parseEnvFile(text);
  const processEnv = readProcessEnv(pid);
  const additions = [];
  for (const key of REQUIRED_KEYS) {
    if (String(env[key] ?? "").trim()) continue;
    const value = String(processEnv[key] ?? "");
    if (!value.trim()) {
      console.log(`fill_${key}=skipped_process_missing`);
      continue;
    }
    if (/[\r\n]/.test(value)) {
      console.log(`fill_${key}=refused_multiline`);
      process.exitCode = 2;
      continue;
    }
    additions.push(`${key}=${value}`);
    console.log(`fill_${key}=from_process len=${value.trim().length} scheme=${schemeOf(value)}`);
  }
  if (process.exitCode) return;
  if (!additions.length) {
    console.log("fill_missing=none");
    return;
  }
  const stamp = Date.now();
  const backup = `${envPath}.bak-fill-missing-${stamp}`;
  copyFileSync(envPath, backup);
  const prefix = text.endsWith("\n") || text.length === 0 ? text : `${text}\n`;
  writeFileSync(envPath, `${prefix}${additions.join("\n")}\n`, { mode: 0o600 });
  console.log(`fill_backup=${backup}`);
  console.log(`fill_missing=wrote_${additions.length}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const command = process.argv[2] ?? "";
  const envFlag = process.argv.indexOf("--env");
  const pidFlag = process.argv.indexOf("--pid");
  const envPath = envFlag === -1 ? "" : String(process.argv[envFlag + 1] ?? "");
  const pid = pidFlag === -1 ? "" : String(process.argv[pidFlag + 1] ?? "");
  if (!envPath) {
    console.error("--env is required");
    process.exit(2);
  }
  if (command === "inventory") {
    inventory(envPath, pid);
    process.exit(0);
  }
  if (command === "fill-missing-from-process") {
    if (!pid) {
      console.error("--pid is required");
      process.exit(2);
    }
    fillMissingFromProcess(envPath, pid);
    process.exit(process.exitCode ?? 0);
  }
  console.error("usage: inventory|fill-missing-from-process --env <file> [--pid <pid>]");
  process.exit(2);
}
