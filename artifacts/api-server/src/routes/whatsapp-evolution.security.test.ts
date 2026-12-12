/**
 * Evolution WhatsApp route security contract.
 * Status reads stay available for operational screens; linking mutations require evolution.manage.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EVOLUTION_MANAGE_PERMISSION } from "./whatsapp-evolution.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const routeSrc = readFileSync(join(__dirname, "whatsapp-evolution.ts"), "utf8");

describe("whatsapp-evolution route security contract", () => {
  it("requires evolution.manage for linking mutations", () => {
    assert.equal(EVOLUTION_MANAGE_PERMISSION, "evolution.manage");
    assert.match(routeSrc, /requireRequestCompanyPermission/);
    assert.match(routeSrc, /EVOLUTION_MANAGE_PERMISSION/);
    for (const path of [
      "/whatsapp/evolution/connect",
      "/whatsapp/evolution/disconnect",
      "/whatsapp/evolution/activate",
      "/whatsapp/evolution/deactivate",
      "/whatsapp/evolution/provider-manager/activate",
    ]) {
      const start = routeSrc.indexOf(`"${path}"`);
      assert.ok(start >= 0, path);
      const slice = routeSrc.slice(start, start + 700);
      assert.match(slice, /requireEvolutionManage/, path);
    }
  });

  it("redacts Evolution connection details unless the caller has evolution.manage", () => {
    const statusStart = routeSrc.indexOf('"/whatsapp/evolution/status"');
    const providerStart = routeSrc.indexOf('"/whatsapp/evolution/provider-manager/status"');
    assert.ok(statusStart >= 0);
    assert.ok(providerStart >= 0);
    assert.match(routeSrc.slice(statusStart, statusStart + 900), /requireEvolutionManage/);
    assert.match(routeSrc.slice(statusStart, statusStart + 1400), /qrcodeBase64: null/);
    assert.match(routeSrc.slice(providerStart, providerStart + 500), /requireEvolutionManage/);
    assert.match(routeSrc, /requireSupabaseAuth/);
    assert.match(routeSrc, /requireCompanyScope/);
    assert.match(routeSrc, /assertRouteCommercialFeature/);
  });
});
