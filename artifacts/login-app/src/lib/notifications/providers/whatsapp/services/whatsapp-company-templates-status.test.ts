import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyMetaTemplateStatusUpdateForCompany } from "./whatsapp-company-templates";

type Row = {
  id: string;
  company_id: string;
  purpose_key: string;
  language_code: string;
  meta_template_name: string;
  meta_template_id: string | null;
  meta_status: string;
};

function fakeClient(rows: Row[]) {
  const updates: Array<{ ids: string[]; status: string }> = [];
  const client = {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let patch: Record<string, unknown> | null = null;
      const matching = () =>
        rows.filter((row) => filters.every(([column, value]) => (row as Record<string, unknown>)[column] === value));
      const query = {
        select() {
          return query;
        },
        update(values: Record<string, unknown>) {
          patch = values;
          return query;
        },
        eq(column: string, value: unknown) {
          filters.push([column, value]);
          return query;
        },
        in(column: string, values: unknown[]) {
          filters.push([column, values]);
          return query;
        },
        insert() {
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve: (value: { data: unknown; error: null }) => unknown) {
          const found = rows.filter((row) =>
            filters.every(([column, value]) =>
              Array.isArray(value)
                ? value.includes((row as Record<string, unknown>)[column])
                : (row as Record<string, unknown>)[column] === value,
            ),
          );
          if (patch && table === "company_whatsapp_templates") {
            for (const row of found) row.meta_status = String(patch.meta_status ?? row.meta_status);
            updates.push({ ids: found.map((row) => row.id), status: String(patch.meta_status ?? "") });
          }
          if (table === "company_whatsapp_template_status_history") {
            return resolve({ data: [], error: null });
          }
          return resolve({ data: found, error: null });
        },
      };
      return query;
    },
  };
  return { client: client as never, updates, rows };
}

describe("language-scoped template status updates", () => {
  it("updates only the matching language and ignores a name-only payload", async () => {
    const { client, rows } = fakeClient([
      {
        id: "en-row",
        company_id: "company-1",
        purpose_key: "restaurant_order_confirmation",
        language_code: "en_US",
        meta_template_name: "valueor_restaurant_order_confirmation",
        meta_template_id: null,
        meta_status: "PENDING",
      },
      {
        id: "ar-row",
        company_id: "company-1",
        purpose_key: "restaurant_order_confirmation",
        language_code: "ar",
        meta_template_name: "valueor_restaurant_order_confirmation",
        meta_template_id: null,
        meta_status: "PENDING",
      },
    ]);

    const named = await applyMetaTemplateStatusUpdateForCompany(client, {
      companyId: "company-1",
      metaTemplateName: "valueor_restaurant_order_confirmation",
      languageCode: "en_US",
      eventOrStatus: "APPROVED",
    });
    assert.equal(named.updated, 1);
    assert.equal(rows.find((row) => row.id === "en-row")?.meta_status, "APPROVED");
    assert.equal(rows.find((row) => row.id === "ar-row")?.meta_status, "PENDING");

    const unnamed = await applyMetaTemplateStatusUpdateForCompany(client, {
      companyId: "company-1",
      metaTemplateName: "valueor_restaurant_order_confirmation",
      eventOrStatus: "REJECTED",
    });
    assert.equal(unnamed.updated, 0);
    assert.equal(rows.find((row) => row.id === "ar-row")?.meta_status, "PENDING");
  });
});
