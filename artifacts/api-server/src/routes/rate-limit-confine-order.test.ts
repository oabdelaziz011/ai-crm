import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));

function read(relativePath: string): string {
  return readFileSync(join(here, relativePath), "utf8");
}

function assertConfineBeforeLimiter(source: string, confineNeedle: string, limiterNeedle: string) {
  const confineIdx = source.indexOf(confineNeedle);
  const limiterIdx = source.indexOf(limiterNeedle);
  assert.ok(confineIdx >= 0, `missing ${confineNeedle}`);
  assert.ok(limiterIdx >= 0, `missing ${limiterNeedle}`);
  assert.ok(
    confineIdx < limiterIdx,
    `confineToPathPrefixes must run before ${limiterNeedle} so unrelated /api traffic does not burn the limiter`,
  );
}

describe("root-mounted rate limiters stay path-confined", () => {
  it("auth rate limiter only applies under /auth", () => {
    assertConfineBeforeLimiter(
      read("./auth.ts"),
      'confineToPathPrefixes("/auth")',
      "router.use(authRateLimiter)",
    );
  });

  it("WhatsApp Embedded Signup / Evolution / Meta Pages confine before provider ops limiter", () => {
    assertConfineBeforeLimiter(
      read("./whatsapp-embedded-signup.ts"),
      'confineToPathPrefixes("/whatsapp")',
      "router.use(providerOpsRateLimiter)",
    );
    assertConfineBeforeLimiter(
      read("./whatsapp-evolution.ts"),
      'confineToPathPrefixes("/whatsapp/evolution")',
      "router.use(providerOpsRateLimiter)",
    );
    assertConfineBeforeLimiter(
      read("./meta-pages-oauth.ts"),
      'confineToPathPrefixes("/meta")',
      "router.use(providerOpsRateLimiter)",
    );
  });
});
