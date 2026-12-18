#!/usr/bin/env node
/**
 * Loopback-only shadow frontend. Requires the same shadow access token.
 */
import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const host = "127.0.0.1";
const port = Number(process.env.SHADOW_FRONTEND_PORT || "5190");
const root = resolve(process.env.SHADOW_FRONTEND_ROOT || "");
const token = String(process.env.SHADOW_ACCESS_TOKEN || "").trim();

if (!token || token.length < 16) {
  console.error("SHADOW_ACCESS_TOKEN must be set to a non-placeholder value.");
  process.exit(1);
}
if (!root || !existsSync(join(root, "index.html"))) {
  console.error("SHADOW_FRONTEND_ROOT must contain index.html.");
  process.exit(1);
}
if (port === 80 || port === 443) {
  console.error("Shadow frontend refused a public port.");
  process.exit(1);
}

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function authorized(req) {
  const shadowHeader = String(req.headers["x-shadow-token"] || "");
  if (shadowHeader === token) return true;
  const header = String(req.headers.authorization || "");
  if (header.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const password = decoded.includes(":") ? decoded.slice(decoded.indexOf(":") + 1) : "";
    return password === token;
  }
  return false;
}

const server = http.createServer((req, res) => {
  if (!authorized(req)) {
    res.writeHead(401, { "content-type": "text/plain", "cache-control": "no-store" });
    res.end("shadow_auth_required");
    return;
  }
  const url = new URL(req.url || "/", `http://${host}`);
  const requested = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  let file = join(root, requested);
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(root, "index.html");
  }
  res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  createReadStream(file).pipe(res);
});

server.listen(port, host, () => {
  console.log(JSON.stringify({ shadow: "frontend", host, port }));
});
