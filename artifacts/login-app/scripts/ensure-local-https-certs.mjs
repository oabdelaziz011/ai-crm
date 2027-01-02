/**
 * Generate local mkcert TLS files for Vite HTTPS (never commit the PEMs).
 *
 * Outputs (gitignored):
 *   artifacts/login-app/certs/local/localhost.pem
 *   artifacts/login-app/certs/local/localhost-key.pem
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const loginAppRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const certDir = resolve(loginAppRoot, "certs/local");
const certFile = resolve(certDir, "localhost.pem");
const keyFile = resolve(certDir, "localhost-key.pem");

function findMkcert() {
  const fromEnv = String(process.env.MKCERT_BIN || "").trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const bundledWin = resolve(loginAppRoot, "../../tools/mkcert/mkcert.exe");
  const bundledUnix = resolve(loginAppRoot, "../../tools/mkcert/mkcert");
  if (process.platform === "win32" && existsSync(bundledWin)) return bundledWin;
  if (existsSync(bundledUnix)) return bundledUnix;

  const probe = spawnSync(process.platform === "win32" ? "where.exe" : "which", ["mkcert"], {
    encoding: "utf8",
    shell: false,
  });
  if (probe.status === 0) {
    const first = String(probe.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (first) return first;
  }
  return "mkcert";
}

function run(bin, args, opts = {}) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    shell: process.platform === "win32",
    ...opts,
  });
  return result;
}

mkdirSync(certDir, { recursive: true });

const mkcert = findMkcert();
const version = run(mkcert, ["-version"]);
if (version.status !== 0) {
  console.error("mkcert is not installed or not on PATH.");
  console.error("");
  console.error("Install (Windows / Chocolatey):");
  console.error("  choco install mkcert");
  console.error("  mkcert -install");
  console.error("");
  console.error("Install (macOS / Homebrew):");
  console.error("  brew install mkcert");
  console.error("  mkcert -install");
  console.error("");
  console.error("Then re-run: pnpm --dir artifacts/login-app run certs:https");
  process.exit(1);
}

// Installing the local CA into the OS trust store may require an elevated UAC prompt on Windows
// and can hang non-interactive agents. Generate PEMs either way; browsers trust them only after
// a successful one-time `mkcert -install` in an elevated terminal.
const skipInstall =
  String(process.env.MKCERT_SKIP_INSTALL || "").trim() === "1" ||
  !process.stdin.isTTY ||
  String(process.env.CI || "").trim() === "1";
if (!skipInstall) {
  const install = run(mkcert, ["-install"], { stdio: "inherit" });
  if (install.status !== 0) {
    console.warn(
      "mkcert -install did not complete (often needs Administrator once). Continuing to generate PEMs.",
    );
    console.warn("Later run (elevated): mkcert -install");
  }
} else {
  console.log("Skipping mkcert -install (non-interactive or MKCERT_SKIP_INSTALL=1).");
  console.log("For a trusted browser padlock, run once in an elevated terminal: mkcert -install");
}

const gen = run(
  mkcert,
  ["-cert-file", certFile, "-key-file", keyFile, "localhost", "127.0.0.1", "::1"],
  { stdio: "inherit" },
);
if (gen.status !== 0) {
  console.error("mkcert certificate generation failed.");
  process.exit(gen.status ?? 1);
}

if (!existsSync(certFile) || !existsSync(keyFile)) {
  console.error("Expected cert files were not created:", certFile, keyFile);
  process.exit(1);
}

console.log("Local HTTPS certificates ready:");
console.log(`  cert: ${certFile}`);
console.log(`  key:  ${keyFile}`);
console.log("Start Vite with: pnpm --dir artifacts/login-app run dev:https");
console.log("Open: https://localhost  (port 443; fallback: pnpm run dev:https:5180)");
