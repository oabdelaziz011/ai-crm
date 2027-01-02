import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { performMessengerOutboundHealthCheck } from "./messenger-outbound-health.js";

describe("performMessengerOutboundHealthCheck", () => {
  const runtimeConfig = {
    pageId: "110187094848401",
    accessToken: "EAApageToken123456",
    verifyToken: "verify",
    apiVersion: "v21.0",
  };

  it("treats a conversations probe as healthy without pages_read_engagement fields", async () => {
    const seen: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push(url);
      if (url.includes("/conversations")) {
        return new Response(JSON.stringify({ data: [{ id: "t_1" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/messages") && init?.method === "POST") {
        return new Response(JSON.stringify({ error: { message: "Invalid recipient", code: 100 } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: { message: `unexpected ${url}` } }), { status: 500 });
    };

    const report = await performMessengerOutboundHealthCheck({
      companyId: "company-1",
      runtimeConfig,
      fetchFn,
    });

    assert.equal(report.ok, true);
    assert.equal(report.accessToken.valid, true);
    assert.equal(report.page.ok, true);
    assert.equal(report.sendProbe.ok, true);
    assert.ok(seen.some((url) => url.includes("/conversations?limit=1")));
    assert.ok(!seen.some((url) => url.includes("fields=id,name")));
  });

  it("fails when the Page conversations probe is rejected", async () => {
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/conversations")) {
        return new Response(
          JSON.stringify({
            error: {
              message: "Error validating access token: Session has expired",
              code: 190,
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: { message: "skip" } }), { status: 400 });
    };

    const report = await performMessengerOutboundHealthCheck({
      companyId: "company-1",
      runtimeConfig,
      fetchFn,
    });

    assert.equal(report.ok, false);
    assert.equal(report.accessToken.valid, false);
    assert.match(String(report.error), /Session has expired/);
  });
});
