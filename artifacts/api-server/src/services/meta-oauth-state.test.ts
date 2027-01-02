import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveCompanyLoginAppBaseUrl, resolveLoginAppBaseUrl } from "./meta-oauth-state.js";

const DEMO = "d0000010-0001-4001-8001-000000000002";

function clientWithSubdomain(subdomain: string | null) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: subdomain ? { subdomain } : null,
            error: null,
          }),
        }),
      }),
    }),
  };
}

describe("resolveCompanyLoginAppBaseUrl", () => {
  it("returns the company subdomain on production platform origins", async () => {
    const prev = {
      login: process.env.LOGIN_APP_URL,
      vite: process.env.VITE_APP_ORIGIN,
      frontend: process.env.FRONTEND_ORIGIN,
    };
    process.env.LOGIN_APP_URL = "";
    process.env.VITE_APP_ORIGIN = "https://valueor.org";
    process.env.FRONTEND_ORIGIN = "https://valueor.org";
    try {
      const url = await resolveCompanyLoginAppBaseUrl(
        clientWithSubdomain("demo-beta-active-professional"),
        DEMO,
      );
      assert.equal(url, "https://demo-beta-active-professional.valueor.org");
    } finally {
      process.env.LOGIN_APP_URL = prev.login;
      process.env.VITE_APP_ORIGIN = prev.vite;
      process.env.FRONTEND_ORIGIN = prev.frontend;
    }
  });

  it("returns a company localhost host for local login origins", async () => {
    const prev = process.env.LOGIN_APP_URL;
    process.env.LOGIN_APP_URL = "http://localhost:5180";
    try {
      const url = await resolveCompanyLoginAppBaseUrl(
        clientWithSubdomain("demo-beta-active-professional"),
        DEMO,
      );
      assert.equal(url, "http://demo-beta-active-professional.localhost:5180");
    } finally {
      process.env.LOGIN_APP_URL = prev;
    }
  });

  it("falls back when the company subdomain is missing", async () => {
    const prev = process.env.LOGIN_APP_URL;
    process.env.LOGIN_APP_URL = "https://valueor.org";
    try {
      const url = await resolveCompanyLoginAppBaseUrl(clientWithSubdomain(null), DEMO);
      assert.equal(url, resolveLoginAppBaseUrl());
    } finally {
      process.env.LOGIN_APP_URL = prev;
    }
  });
});
