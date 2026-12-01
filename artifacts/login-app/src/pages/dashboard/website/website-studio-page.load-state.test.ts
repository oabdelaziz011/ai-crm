import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveWebsiteStudioLoadState } from "./website-studio-load-state";

const here = dirname(fileURLToPath(import.meta.url));
const pageSource = readFileSync(join(here, "website-studio-page.tsx"), "utf8");

describe("resolveWebsiteStudioLoadState", () => {
  it("shows skeleton while the website-studio query is pending", () => {
    assert.equal(
      resolveWebsiteStudioLoadState({
        companyId: "company-1",
        isError: false,
        isLoading: true,
        hasQueryData: false,
      }),
      "loading",
    );
  });

  it("shows error UI when the query failed even if draft is still null", () => {
    assert.equal(
      resolveWebsiteStudioLoadState({
        companyId: "company-1",
        isError: true,
        isLoading: false,
        hasQueryData: false,
      }),
      "error",
    );
  });

  it("renders the studio when query data is available", () => {
    assert.equal(
      resolveWebsiteStudioLoadState({
        companyId: "company-1",
        isError: false,
        isLoading: false,
        hasQueryData: true,
      }),
      "ready",
    );
  });

  it("keeps no-company ahead of loading and error", () => {
    assert.equal(
      resolveWebsiteStudioLoadState({
        companyId: null,
        isError: true,
        isLoading: true,
        hasQueryData: false,
      }),
      "no-company",
    );
  });

  it("does not treat a settled error as loading", () => {
    assert.notEqual(
      resolveWebsiteStudioLoadState({
        companyId: "company-1",
        isError: true,
        isLoading: false,
        hasQueryData: false,
      }),
      "loading",
    );
  });
});

describe("WebsiteStudioPage load-gate source contracts", () => {
  it("orders error before loading and does not gate forever on !draft alone", () => {
    const errorIdx = pageSource.indexOf('loadState === "error"');
    const loadingIdx = pageSource.indexOf('loadState === "loading"');
    const readyStudioIdx = pageSource.indexOf("const studio = draft ?? query.data");
    assert.ok(errorIdx > 0, "error branch missing");
    assert.ok(loadingIdx > errorIdx, "loading must come after error");
    assert.ok(readyStudioIdx > loadingIdx, "studio render must come after loading");
    assert.doesNotMatch(pageSource, /if\s*\(\s*query\.isLoading\s*\|\|\s*!draft\s*\)/);
    assert.match(pageSource, /websiteBuilder\.loadFailed/);
    assert.match(pageSource, /data-testid="website-studio-skeleton"/);
    assert.match(pageSource, /data-testid="website-studio-load-failed"/);
    assert.match(pageSource, /resolveWebsiteStudioLoadState/);
  });
});
