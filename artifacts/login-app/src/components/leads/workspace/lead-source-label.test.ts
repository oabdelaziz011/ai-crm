import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TFunction } from "i18next";
import { translateLeadSourceLabel } from "./lead-source-label.js";
import { translateLeadStageLabel } from "../kanban/lead-stage-label.js";

function makeT(map: Record<string, string>): TFunction {
  const translate = ((key: string) => map[key] ?? key) as TFunction;
  return translate;
}

describe("lead edit dropdown labels", () => {
  it("translates stage and source labels for Arabic, English, and German", () => {
    const ar = makeT({
      "leads.stages.contacted": "تم التواصل",
      "leads.stages.qualified": "مؤهل",
      "leads.sources.whatsapp": "واتساب",
      "leads.sources.instagram": "إنستغرام",
      "leads.sources.messenger": "ماسنجر",
      "leads.sources.email": "البريد الإلكتروني",
    });
    const en = makeT({
      "leads.stages.contacted": "Contacted",
      "leads.sources.whatsapp": "WhatsApp",
      "leads.sources.instagram": "Instagram",
    });
    const de = makeT({
      "leads.stages.qualified": "Qualifiziert",
      "leads.sources.instagram": "Instagram",
      "leads.sources.phone": "Telefon",
    });

    assert.equal(
      translateLeadStageLabel(ar, { name: "Contacted", slug: "contacted", lifecycleStatus: "contacted" }),
      "تم التواصل",
    );
    assert.equal(translateLeadStageLabel(ar, { name: "Qualified" }), "مؤهل");
    assert.equal(translateLeadSourceLabel(ar, { name: "WhatsApp", slug: "whatsapp" }), "واتساب");
    assert.equal(translateLeadSourceLabel(ar, { name: "Instagram" }), "إنستغرام");
    assert.equal(translateLeadSourceLabel(ar, { name: "Messenger", slug: "messenger" }), "ماسنجر");
    assert.equal(translateLeadSourceLabel(en, { name: "WhatsApp", slug: "whatsapp" }), "WhatsApp");
    assert.equal(translateLeadStageLabel(de, { name: "Qualified", slug: "qualified" }), "Qualifiziert");
    assert.equal(translateLeadSourceLabel(de, { name: "Phone", slug: "phone" }), "Telefon");
  });
});
