import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertEvolutionWebhookSecret,
  readEvolutionWebhookPresentedSecret,
} from "./evolution-webhook-auth.js";

describe("evolution webhook auth", () => {
  it("allows traffic when no secret is configured yet", () => {
    const result = assertEvolutionWebhookSecret({
      presentedSecret: "",
      instanceToken: "",
      envSecret: "",
    });
    assert.deepEqual(result, { ok: true, mode: "unconfigured" });
  });

  it("rejects missing/invalid secrets when instance token is set", () => {
    assert.equal(
      assertEvolutionWebhookSecret({
        presentedSecret: "",
        instanceToken: "inst-token",
      }).ok,
      false,
    );
    assert.equal(
      assertEvolutionWebhookSecret({
        presentedSecret: "wrong",
        instanceToken: "inst-token",
      }).ok,
      false,
    );
    assert.deepEqual(
      assertEvolutionWebhookSecret({
        presentedSecret: "inst-token",
        instanceToken: "inst-token",
      }),
      { ok: true, mode: "matched" },
    );
  });

  it("accepts EVOLUTION_WEBHOOK_SECRET as an alternate expected value", () => {
    assert.deepEqual(
      assertEvolutionWebhookSecret({
        presentedSecret: "env-secret",
        instanceToken: "inst-token",
        envSecret: "env-secret",
      }),
      { ok: true, mode: "matched" },
    );
  });

  it("reads apikey / x-evolution-secret / Bearer headers", () => {
    assert.equal(readEvolutionWebhookPresentedSecret({ apikey: "a" }), "a");
    assert.equal(readEvolutionWebhookPresentedSecret({ "x-evolution-secret": "b" }), "b");
    assert.equal(readEvolutionWebhookPresentedSecret({ authorization: "Bearer c" }), "c");
  });
});
