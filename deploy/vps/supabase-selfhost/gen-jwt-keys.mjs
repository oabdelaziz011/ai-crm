#!/usr/bin/env node
/**
 * Generate JWT_SECRET + anon/service_role keys compatible with self-hosted Supabase (GoTrue/Kong).
 * Usage: node deploy/vps/supabase-selfhost/gen-jwt-keys.mjs
 */
import { createHmac, randomBytes } from "node:crypto";

function b64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function signJwt(payload, secret) {
  const header = { alg: "HS256", typ: "JWT" };
  const body = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

const jwtSecret = randomBytes(32).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const tenYears = 60 * 60 * 24 * 365 * 10;

const anon = signJwt(
  {
    role: "anon",
    iss: "supabase",
    iat: now,
    exp: now + tenYears,
  },
  jwtSecret,
);
const service = signJwt(
  {
    role: "service_role",
    iss: "supabase",
    iat: now,
    exp: now + tenYears,
  },
  jwtSecret,
);

process.stdout.write(
  [
    `JWT_SECRET=${jwtSecret}`,
    `ANON_KEY=${anon}`,
    `SERVICE_ROLE_KEY=${service}`,
    `POSTGRES_PASSWORD=${randomBytes(24).toString("base64url")}`,
    `DASHBOARD_PASSWORD=${randomBytes(18).toString("base64url")}`,
    "",
  ].join("\n"),
);
