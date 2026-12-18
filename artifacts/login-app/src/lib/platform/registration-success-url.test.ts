import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  copyRegistrationLoginUrl,
  registrationOpenCompanyUrl,
  registrationSuccessLoginUrl,
} from "./registration-success-url.ts";

const here = dirname(fileURLToPath(import.meta.url));
const persisted = "valueor-subdomain-test";
const persistedUrl = "https://valueor-subdomain-test.valueor.org";

describe("registration success URL", () => {
  it("builds the success URL from the persisted subdomain only", () => {
    assert.equal(registrationSuccessLoginUrl(persisted), persistedUrl);
    assert.equal(registrationSuccessLoginUrl(" ValueOR-Subdomain-Test "), persistedUrl);
    assert.equal(registrationSuccessLoginUrl(""), null);
    assert.equal(registrationSuccessLoginUrl(null), null);
    assert.notEqual(registrationSuccessLoginUrl("ValueOR Subdomain Test"), persistedUrl);
  });

  it("copies and opens the exact persisted URL", async () => {
    const written: string[] = [];
    const copied = await copyRegistrationLoginUrl(persistedUrl, {
      async writeText(value: string) {
        written.push(value);
      },
    });
    assert.equal(copied, persistedUrl);
    assert.deepEqual(written, [persistedUrl]);
    assert.equal(registrationOpenCompanyUrl(persisted), `${persistedUrl}/dashboard`);
    assert.equal(registrationOpenCompanyUrl(""), null);
  });

  it("renders the persisted URL and does not invent a live URL without a subdomain", () => {
    const register = readFileSync(resolve(here, "../../pages/register.tsx"), "utf8");
    const ready = readFileSync(resolve(here, "../../components/companies/company-workspace-ready.tsx"), "utf8");
    const app = readFileSync(resolve(here, "../../App.tsx"), "utf8");
    assert.match(register, /registrationSuccessLoginUrl\(onboardResult\.company\?\.subdomain/);
    assert.match(register, /workspaceReadyUrl/);
    assert.match(register, /CompanyWorkspaceReady/);
    assert.match(register, /navigateToCompanyWorkspace\(workspaceSubdomain\)/);
    assert.doesNotMatch(register, /companyLoginOrigin\(payload\.name/);
    assert.match(ready, /copyRegistrationLoginUrl\(loginUrl/);
    assert.match(ready, /\{loginUrl\}/);
    assert.match(ready, /treated as live/);
    assert.match(app, /https:\/\/valueor\.org\/register/);
  });
});
