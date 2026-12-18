#!/usr/bin/env node
/**
 * Loopback-only shadow gateway. Requires SHADOW_ACCESS_TOKEN.
 * Proxies to the isolated first-party API. Does not route public Production traffic.
 */
import http from "node:http";

const host = "127.0.0.1";
const port = Number(process.env.SHADOW_GATEWAY_PORT || "3031");
const upstreamHost = "127.0.0.1";
const upstreamPort = Number(process.env.SHADOW_API_PORT || "3032");
const token = String(process.env.SHADOW_ACCESS_TOKEN || "").trim();

if (!token || token.length < 16) {
  console.error("SHADOW_ACCESS_TOKEN must be set to a non-placeholder value.");
  process.exit(1);
}
if (port === 3001 || port === 3011 || upstreamPort === 3001 || upstreamPort === 3011) {
  console.error("Shadow gateway refused a Production port.");
  process.exit(1);
}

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
    res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "shadow_auth_required" }));
    return;
  }
  const headers = { ...req.headers, host: `${upstreamHost}:${upstreamPort}` };
  delete headers["x-shadow-token"];
  const proxy = http.request(
    {
      host: upstreamHost,
      port: upstreamPort,
      method: req.method,
      path: req.url,
      headers,
    },
    (upstream) => {
      const hopByHop = new Set([
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
      ]);
      const headers = {};
      for (const [key, value] of Object.entries(upstream.headers)) {
        if (!hopByHop.has(key.toLowerCase())) headers[key] = value;
      }
      res.writeHead(upstream.statusCode || 502, headers);
      res.flushHeaders();
      upstream.pipe(res);
    },
  );
  proxy.on("error", () => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "shadow_upstream_unavailable" }));
  });
  req.pipe(proxy);
});

server.listen(port, host, () => {
  console.log(JSON.stringify({ shadow: "gateway", host, port, upstreamPort }));
});
