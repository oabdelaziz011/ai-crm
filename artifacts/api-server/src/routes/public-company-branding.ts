import { Router, type Request, type Response } from "express";
import { sanitizeCompanyBrandingObjectPath } from "@workspace/channel-platform";
import { getStorageObject } from "@workspace/contabo-runtime";

export const PUBLIC_COMPANY_BRANDING_ROUTE_PREFIX = "/api/public/company-branding";


/**
 * Public proxy so Meta (WhatsApp) can fetch local company-branding product images
 * via the developer tunnel. Local-only; production catalogs already use https CDN URLs.
 */
export function createPublicCompanyBrandingRouter(): Router {
  const router = Router();

  router.get("/{*objectPath}", async (req: Request, res: Response) => {
    if (String(process.env.VALUEOR_ENV ?? "").trim().toLowerCase() !== "local") {
      res.status(404).end();
      return;
    }

    const rawPath = Array.isArray(req.params.objectPath)
      ? req.params.objectPath.join("/")
      : String(req.params.objectPath ?? "");
    const objectPath = sanitizeCompanyBrandingObjectPath(rawPath);
    if (!objectPath) {
      res.status(404).end();
      return;
    }

    try {
      const root = process.env.VALUEOR_FILE_STORAGE_ROOT?.trim() || "/var/lib/valueor/storage";
      const buffer = await getStorageObject(root, "company-branding", objectPath);
      if (buffer.byteLength === 0 || buffer.byteLength > 8 * 1024 * 1024) {
        res.status(502).end();
        return;
      }
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("Content-Length", String(buffer.byteLength));
      res.status(200).end(buffer);
    } catch {
      res.status(404).end();
    }
  });

  return router;
}

export default createPublicCompanyBrandingRouter();
