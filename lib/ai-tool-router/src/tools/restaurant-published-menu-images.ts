/**
 * Selects original menu images that belong to the currently published menu lineage.
 * Relationships come from import jobs and menu version ids, never from item names.
 */

export type RestaurantMenuImportFileRecord = {
  id: string;
  companyId: string;
  jobId: string;
  storageBucket: string;
  storagePath: string;
  fileName: string;
  mimeType: string;
  createdAt: string;
};

export type RestaurantMenuImportJobRecord = {
  id: string;
  companyId: string;
  status: string;
  menuVersionId: string | null;
};

export type RestaurantMenuVersionRecord = {
  id: string;
  companyId: string;
  status: string;
};

export type RestaurantSafeMenuImageFile = {
  page: number;
  fileId: string;
  jobId: string;
  menuVersionId: string;
  mimeType: string;
  storageBucket: string;
  storagePath: string;
};

const SENDABLE_VERSION_STATUSES = new Set(["published", "archived"]);

export function selectPublishedMenuImageFiles(input: {
  companyId: string;
  publishedVersionId: string | null;
  lineageVersionIds: readonly string[];
  versions: readonly RestaurantMenuVersionRecord[];
  jobs: readonly RestaurantMenuImportJobRecord[];
  files: readonly RestaurantMenuImportFileRecord[];
}): RestaurantSafeMenuImageFile[] {
  const companyId = input.companyId.trim();
  const publishedVersionId = input.publishedVersionId?.trim() ?? "";
  if (!companyId || !publishedVersionId) return [];

  const lineage = new Set(input.lineageVersionIds.filter(Boolean));
  lineage.add(publishedVersionId);

  const versions = new Map(
    input.versions
      .filter((version) => version.companyId === companyId)
      .map((version) => [version.id, version]),
  );
  const published = versions.get(publishedVersionId);
  if (!published || published.status !== "published") return [];

  const allowedVersionIds = new Set(
    [...lineage].filter((versionId) => {
      const version = versions.get(versionId);
      return Boolean(version && SENDABLE_VERSION_STATUSES.has(version.status));
    }),
  );
  if (!allowedVersionIds.has(publishedVersionId)) return [];

  const jobs = input.jobs.filter((job) => {
    if (job.companyId !== companyId) return false;
    if (job.status !== "imported") return false;
    if (!job.menuVersionId || !allowedVersionIds.has(job.menuVersionId)) return false;
    return true;
  });
  const jobById = new Map(jobs.map((job) => [job.id, job]));

  const files = input.files
    .filter((file) => {
      if (file.companyId !== companyId) return false;
      if (!jobById.has(file.jobId)) return false;
      if (file.storageBucket !== "entity-files") return false;
      if (!file.mimeType.startsWith("image/")) return false;
      if (!file.storagePath.startsWith(`${companyId}/`) || file.storagePath.includes("..")) return false;
      return true;
    })
    .sort((left, right) => {
      const time = left.createdAt.localeCompare(right.createdAt);
      if (time !== 0) return time;
      const name = left.fileName.localeCompare(right.fileName);
      if (name !== 0) return name;
      return left.id.localeCompare(right.id);
    });

  return files.map((file, index) => {
    const job = jobById.get(file.jobId)!;
    return {
      page: index + 1,
      fileId: file.id,
      jobId: file.jobId,
      menuVersionId: job.menuVersionId!,
      mimeType: file.mimeType,
      storageBucket: file.storageBucket,
      storagePath: file.storagePath,
    };
  });
}
