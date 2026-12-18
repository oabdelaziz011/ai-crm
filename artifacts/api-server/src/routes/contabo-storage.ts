import { Router, type IRouter } from "express";
import {
  assertStorageAccess,
  deleteStorageObject,
  getStorageObject,
  putStorageObject,
  signStorageUrl,
  verifyStorageUrl,
} from "@workspace/contabo-runtime";
import { pool } from "@workspace/db";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";
const router: IRouter = Router();
router.use(confineToPathPrefixes("/storage"));

function storageRoot(): string {
  return process.env.VALUEOR_FILE_STORAGE_ROOT?.trim() || "/var/lib/valueor/storage";
}

async function actor(authorization: string | undefined) {
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  if (!claims) return null;
  const profile = await pool.query(
    `select company_id, coalesce(is_super_admin, false) as is_super_admin
       from public.profiles
      where id = $1
      limit 1`,
    [claims.sub],
  );
  const row = profile.rows[0] as { company_id?: string | null; is_super_admin?: boolean } | undefined;
  return {
    sub: claims.sub,
    companyId: row?.company_id ?? claims.companyId,
    isSuperAdmin: row?.is_super_admin === true,
  };
}

function objectPathFromParams(req: { params: { bucket?: string }; path: string }): { bucket: string; objectPath: string } {
  const bucket = String(req.params.bucket ?? "");
  const prefix = `/storage/object/${bucket}/`;
  const rawPath = req.path.startsWith(prefix) ? req.path.slice(prefix.length) : "";
  let objectPath = rawPath;
  try {
    objectPath = decodeURIComponent(rawPath);
  } catch {
    objectPath = rawPath;
  }
  return { bucket, objectPath };
}

router.post("/storage/object/:bucket/*objectPath", async (req, res): Promise<void> => {
  const claims = await actor(req.header("authorization"));
  if (!claims) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  try {
    const { bucket, objectPath } = objectPathFromParams(req);
    assertStorageAccess({
      bucket,
      objectPath,
      userId: claims.sub,
      companyId: claims.companyId,
      isSuperAdmin: claims.isSuperAdmin,
    });
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
    const stored = await putStorageObject(storageRoot(), bucket, objectPath, bytes);
    res.json({ data: stored, error: null });
  } catch (error) {
    res.status(403).json({ data: null, error: { message: error instanceof Error ? error.message : "storage_failed" } });
  }
});

router.get("/storage/object/:bucket/*objectPath", async (req, res): Promise<void> => {
  const { bucket, objectPath } = objectPathFromParams(req);
  const claims = await actor(req.header("authorization"));
  const signed = verifyStorageUrl(process.env.FIRST_PARTY_AUTH_SECRET ?? "", {
    bucket,
    path: objectPath,
    expiresAt: Number(req.query.expiresAt ?? 0),
    signature: String(req.query.signature ?? ""),
  });
  const publicBucket = bucket === "avatars" || bucket === "company-branding" || bucket === "customer-avatars";
  if (!claims && !signed && !publicBucket) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  try {
    if (claims) {
      assertStorageAccess({
        bucket,
        objectPath,
        userId: claims.sub,
        companyId: claims.companyId,
        isSuperAdmin: claims.isSuperAdmin,
      });
    }
    const bytes = await getStorageObject(storageRoot(), bucket, objectPath);
    res.setHeader("Content-Type", "application/octet-stream");
    res.send(bytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : "not_found";
    res.status(message === "storage_forbidden" ? 403 : 404).json({ error: message === "storage_forbidden" ? "forbidden" : "not_found" });
  }
});

router.post("/storage/remove", async (req, res): Promise<void> => {
  const claims = await actor(req.header("authorization"));
  if (!claims) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  try {
    const bucket = String(req.body?.bucket ?? "");
    const paths = Array.isArray(req.body?.paths) ? req.body.paths.map(String) : [];
    for (const objectPath of paths) {
      assertStorageAccess({
        bucket,
        objectPath,
        userId: claims.sub,
        companyId: claims.companyId,
        isSuperAdmin: claims.isSuperAdmin,
      });
      await deleteStorageObject(storageRoot(), bucket, objectPath);
    }
    res.json({ data: paths, error: null });
  } catch (error) {
    res.status(403).json({ data: null, error: { message: error instanceof Error ? error.message : "storage_failed" } });
  }
});

router.post("/storage/sign", async (req, res): Promise<void> => {
  const claims = await actor(req.header("authorization"));
  if (!claims) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  try {
    const bucket = String(req.body?.bucket ?? "");
    const objectPath = String(req.body?.path ?? "");
    assertStorageAccess({
      bucket,
      objectPath,
      userId: claims.sub,
      companyId: claims.companyId,
      isSuperAdmin: claims.isSuperAdmin,
    });
    const expiresAt = Math.floor(Date.now() / 1000) + Math.max(30, Number(req.body?.expiresIn ?? 3600));
    const signature = signStorageUrl(process.env.FIRST_PARTY_AUTH_SECRET ?? "", { bucket, path: objectPath, expiresAt });
    const signedUrl = `/api/storage/object/${encodeURIComponent(bucket)}/${objectPath.split("/").map(encodeURIComponent).join("/")}?expiresAt=${expiresAt}&signature=${encodeURIComponent(signature)}`;
    res.json({ data: { signedUrl, bucket, path: objectPath, expiresAt, signature }, error: null });
  } catch (error) {
    res.status(403).json({ data: null, error: { message: error instanceof Error ? error.message : "storage_failed" } });
  }
});

export default router;
