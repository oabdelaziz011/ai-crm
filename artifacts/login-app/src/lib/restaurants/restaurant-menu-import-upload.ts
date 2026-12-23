import { storageObjectUploadUrl } from "@/lib/first-party-storage";
import { removeEntityFileObject } from "@/lib/entity-workspace/services/entity-file-upload";
import { supabase } from "@/lib/supabase";
import {
  RESTAURANT_MENU_IMPORT_BUCKET,
  resolveRestaurantMenuImportMime,
  restaurantMenuImportStoragePath,
  validateRestaurantMenuImportFiles,
} from "./restaurant-menu-import";

export type RestaurantMenuImportUploadedFile = {
  storagePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
};

function uploadWithProgress(input: {
  storagePath: string;
  file: File;
  mimeType: string;
  token: string;
  onProgress?: (percent: number) => void;
}): Promise<void> {
  const endpoint = storageObjectUploadUrl(RESTAURANT_MENU_IMPORT_BUCKET, input.storagePath);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", endpoint);
    xhr.setRequestHeader("Authorization", `Bearer ${input.token}`);
    xhr.setRequestHeader("Content-Type", input.mimeType);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.max(1, Math.min(99, Math.round((event.loaded / event.total) * 100)));
      input.onProgress?.(percent);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        input.onProgress?.(100);
        resolve();
        return;
      }
      let detail = xhr.responseText || `Upload failed (${xhr.status})`;
      try {
        const parsed = JSON.parse(xhr.responseText) as { message?: string; error?: string };
        detail = parsed.message || parsed.error || detail;
      } catch {
        /* keep the status text */
      }
      if (xhr.status === 404 || /bucket|not found/i.test(detail)) {
        reject(new Error("file_unreadable"));
        return;
      }
      if (xhr.status === 403 || /row-level security|unauthorized|jwt/i.test(detail)) {
        reject(new Error("import_forbidden"));
        return;
      }
      if (xhr.status === 413 || /payload|too large|size/i.test(detail)) {
        reject(new Error("too_large"));
        return;
      }
      reject(new Error("file_unreadable"));
    };
    xhr.onerror = () => reject(new Error("file_unreadable"));
    xhr.send(input.file);
  });
}

/** Validates, uploads to entity-files, then records each object on the import job. */
export async function uploadRestaurantMenuImportFiles(input: {
  companyId: string;
  jobId: string;
  files: File[];
  onProgress?: (fileIndex: number, percent: number) => void;
}): Promise<RestaurantMenuImportUploadedFile[]> {
  const validation = validateRestaurantMenuImportFiles(input.files);
  if (!validation.ok) throw new Error(validation.message);

  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) throw new Error("import_forbidden");

  const uploaded: RestaurantMenuImportUploadedFile[] = [];
  for (let index = 0; index < validation.files.length; index += 1) {
    const file = validation.files[index]!;
    const mimeType = validation.mimeTypes[index] ?? resolveRestaurantMenuImportMime(file);
    if (!mimeType) throw new Error("unsupported_type");
    const storagePath = restaurantMenuImportStoragePath(input.companyId, input.jobId, file.name);
    try {
      await uploadWithProgress({
        storagePath,
        file,
        mimeType,
        token,
        onProgress: (percent) => input.onProgress?.(index, percent),
      });
      const { error } = await supabase.rpc("restaurant_menu_import_attach_file", {
        p_job_id: input.jobId,
        p_storage_bucket: RESTAURANT_MENU_IMPORT_BUCKET,
        p_storage_path: storagePath,
        p_file_name: file.name,
        p_mime_type: mimeType,
        p_size_bytes: file.size,
        p_page_count: null,
        p_checksum: null,
      });
      if (error) {
        await removeEntityFileObject(storagePath).catch(() => undefined);
        throw new Error(error.message);
      }
      uploaded.push({
        storagePath,
        fileName: file.name,
        mimeType,
        sizeBytes: file.size,
      });
    } catch (error) {
      await removeEntityFileObject(storagePath).catch(() => undefined);
      throw error;
    }
  }
  return uploaded;
}
