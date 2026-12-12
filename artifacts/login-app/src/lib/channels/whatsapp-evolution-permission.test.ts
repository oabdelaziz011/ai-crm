import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));

describe("whatsapp evolution permission UI gate", () => {
  it("hides the Evolution settings tab without evolution.manage", () => {
    const hub = readFileSync(join(here, "../../components/channels/whatsapp-settings-tabs-hub.tsx"), "utf8");
    const page = readFileSync(
      join(here, "../../pages/dashboard/settings/whatsapp-settings-page.tsx"),
      "utf8",
    );
    assert.match(hub, /showEvolutionTab/);
    assert.match(hub, /tab\.id !== "evolution" \|\| showEvolutionTab/);
    assert.match(page, /hasPermission\("evolution\.manage"\)/);
    assert.match(page, /canManageEvolution/);
    assert.match(page, /requestedTab === "evolution" && !canManageEvolution/);
  });
});
