import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPANY_BRAND_MAX_BYTES,
  COMPANY_BRAND_VIDEO_MAX_BYTES,
  validateCompanyBrandImage,
} from "./company-brand-upload.ts";

function fakeFile(name: string, type: string, size: number): File {
  const blob = new Blob([new Uint8Array(Math.min(size, 16))], { type });
  const file = new File([blob], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("company brand upload validation — website video", () => {
  it("accepts video/mp4 under the video size limit", () => {
    const result = validateCompanyBrandImage(
      fakeFile("clip.mp4", "video/mp4", COMPANY_BRAND_VIDEO_MAX_BYTES),
    );
    assert.deepEqual(result, { ok: true });
  });

  it("accepts video/webm", () => {
    assert.deepEqual(
      validateCompanyBrandImage(fakeFile("clip.webm", "video/webm", 1024)),
      { ok: true },
    );
  });

  it("rejects videos above 25 MiB", () => {
    const result = validateCompanyBrandImage(
      fakeFile("big.mp4", "video/mp4", COMPANY_BRAND_VIDEO_MAX_BYTES + 1),
    );
    assert.deepEqual(result, { ok: false, code: "too_large" });
  });

  it("keeps image limit at 5 MiB", () => {
    assert.deepEqual(
      validateCompanyBrandImage(
        fakeFile("big.png", "image/png", COMPANY_BRAND_MAX_BYTES + 1),
      ),
      { ok: false, code: "too_large" },
    );
  });
});
