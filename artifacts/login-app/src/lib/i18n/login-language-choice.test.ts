import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

describe("login language persistence contracts", () => {
  it("login page persists and marks the chosen language after sign-in", () => {
    const login = readFileSync(join(here, "../../pages/login.tsx"), "utf8");
    assert.match(login, /persistPreferredLanguage/);
    assert.match(login, /markLoginLanguageChoice/);
  });

  it("login language toggle marks choice for post-auth hydrate", () => {
    const layout = readFileSync(
      join(here, "../../components/auth/login-experience-layout.tsx"),
      "utf8",
    );
    assert.match(layout, /markLoginLanguageChoice/);
    assert.match(layout, /SUPPORTED_APP_LANGUAGES/);
  });

  it("preferred language sync consumes login choice before profile default", () => {
    const sync = readFileSync(join(here, "use-preferred-language-sync.ts"), "utf8");
    assert.match(sync, /consumeLoginLanguageChoice/);
    assert.match(sync, /persistPreferredLanguage/);
  });
});

describe("German locale key parity", () => {
  it("de/common.json exists with all EN object keys at top level and languages.de", () => {
    const en = JSON.parse(
      readFileSync(join(here, "../../locales/en/common.json"), "utf8"),
    ) as Record<string, unknown>;
    const de = JSON.parse(
      readFileSync(join(here, "../../locales/de/common.json"), "utf8"),
    ) as Record<string, unknown>;
    for (const key of Object.keys(en)) {
      assert.ok(key in de, `missing top-level DE key: ${key}`);
    }
    const languages = de.languages as Record<string, unknown> | undefined;
    assert.equal(languages?.de, "Deutsch");
    assert.equal(languages?.german, "Deutsch");
  });

  it("i18n loads de/common.json for German", () => {
    const i18n = readFileSync(join(here, "../../i18n.ts"), "utf8");
    assert.match(i18n, /locales\/de\/common\.json/);
    assert.match(i18n, /supportedLngs:\s*\[["']en["'],\s*["']ar["'],\s*["']de["']\]/);
  });
});
