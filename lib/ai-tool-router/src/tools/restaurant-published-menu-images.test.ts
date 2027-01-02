import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectPublishedMenuImageFiles } from "./restaurant-published-menu-images.js";

const COMPANY = "company-1";
const OTHER = "company-2";

const versions = [
  { id: "v20", companyId: COMPANY, status: "published" },
  { id: "v19", companyId: COMPANY, status: "archived" },
  { id: "v21", companyId: COMPANY, status: "draft" },
  { id: "v5", companyId: COMPANY, status: "archived" },
  { id: "other-published", companyId: OTHER, status: "published" },
];

function file(id: string, jobId: string, name: string, createdAt: string, companyId = COMPANY) {
  return {
    id,
    companyId,
    jobId,
    storageBucket: "entity-files",
    storagePath: `${companyId}/menus/${name}`,
    fileName: name,
    mimeType: "image/jpeg",
    createdAt,
  };
}

describe("published menu image selection", () => {
  it("returns only imported images on the published lineage and keeps page order", () => {
    const selected = selectPublishedMenuImageFiles({
      companyId: COMPANY,
      publishedVersionId: "v20",
      lineageVersionIds: ["v20", "v19"],
      versions,
      jobs: [
        { id: "job-lineage", companyId: COMPANY, status: "imported", menuVersionId: "v19" },
        { id: "job-draft", companyId: COMPANY, status: "imported", menuVersionId: "v21" },
        { id: "job-old", companyId: COMPANY, status: "imported", menuVersionId: "v5" },
        { id: "job-review", companyId: COMPANY, status: "needs_review", menuVersionId: "v20" },
        { id: "job-failed", companyId: COMPANY, status: "failed", menuVersionId: "v20" },
        { id: "job-discarded", companyId: COMPANY, status: "discarded", menuVersionId: "v20" },
      ],
      files: [
        file("img-2", "job-lineage", "page-2.jpg", "2027-01-01T00:00:02.000Z"),
        file("img-1", "job-lineage", "page-1.jpg", "2027-01-01T00:00:01.000Z"),
        file("img-draft", "job-draft", "draft.jpg", "2027-01-01T00:00:03.000Z"),
        file("img-old", "job-old", "old.jpg", "2026-12-01T00:00:00.000Z"),
        file("img-review", "job-review", "review.jpg", "2027-01-01T00:00:04.000Z"),
      ],
    });
    assert.deepEqual(selected.map((row) => row.fileId), ["img-1", "img-2"]);
    assert.deepEqual(selected.map((row) => row.page), [1, 2]);
  });

  it("does not infer a relationship from names and blocks cross-company files", () => {
    const selected = selectPublishedMenuImageFiles({
      companyId: COMPANY,
      publishedVersionId: "v20",
      lineageVersionIds: ["v20"],
      versions,
      jobs: [
        { id: "job-old", companyId: COMPANY, status: "imported", menuVersionId: "v5" },
        { id: "job-other", companyId: OTHER, status: "imported", menuVersionId: "other-published" },
      ],
      files: [
        file("img-old", "job-old", "same-menu.jpg", "2026-12-01T00:00:00.000Z"),
        file("img-other", "job-other", "same-menu.jpg", "2027-01-01T00:00:00.000Z", OTHER),
      ],
    });
    assert.deepEqual(selected, []);
  });

  it("returns no image when the published version is missing", () => {
    assert.deepEqual(
      selectPublishedMenuImageFiles({
        companyId: COMPANY,
        publishedVersionId: null,
        lineageVersionIds: [],
        versions,
        jobs: [],
        files: [],
      }),
      [],
    );
  });
});
