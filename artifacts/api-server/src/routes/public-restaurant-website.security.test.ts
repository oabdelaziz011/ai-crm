import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const apiSrc = resolve(here, "..");
const root = resolve(apiSrc, "../../..");
const read = (rel: string) => readFileSync(resolve(apiSrc, rel), "utf8");
const readRoot = (rel: string) => readFileSync(resolve(root, rel), "utf8");

describe("public restaurant website mount", () => {
  it("is mounted before the dashboard session middleware and does not use connect.sid", () => {
    const app = read("app.ts");
    const mount = app.indexOf("app.use(PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX, publicRestaurantWebsiteRouter)");
    assert.ok(mount > 0);
    assert.ok(mount > app.indexOf("app.use(PUBLIC_WEB_CHAT_ROUTE_PREFIX, publicWebChatRouter)"));
    assert.ok(mount < app.indexOf("applySharedBodyParsers(app)"));
    assert.ok(mount < app.indexOf("createApiSessionMiddleware("));
    assert.ok(mount < app.indexOf('app.use("/api", router)'));

    const sources = [
      read("routes/public-restaurant-website.ts"),
      read("routes/public-restaurant-website-router.ts"),
      read("services/public-restaurant-website/public-restaurant-website-config.ts"),
      read("services/public-restaurant-website/public-restaurant-website-service.ts"),
      read("services/public-restaurant-website/supabase-restaurant-website-store.ts"),
    ].join("\n");
    assert.doesNotMatch(sources, /connect\.sid|req\.session|createApiSessionMiddleware/);
    assert.match(sources, /vor_rw_sess/);
    assert.match(sources, /x-csrf-token/);
    assert.match(sources, /source_channel: "website"|p_source_channel: "website"/);
    assert.doesNotMatch(read("routes/public-restaurant-website-router.ts"), /body\.companyId|body\.company_id|query\.companyId/);
  });

  it("keeps credentialed API CORS and exposes the CSRF header", () => {
    const cors = read("middleware/cors.ts");
    assert.match(cors, /X-CSRF-Token/);
    assert.doesNotMatch(cors, /restaurant-website/);
    assert.match(read("middleware/rate-limit.ts"), /publicRestaurantWebsiteRateLimiter/);
  });

  it("publishes only the menu and tracking RPCs", () => {
    const executor = readRoot("lib/contabo-runtime/src/data-executor.ts");
    const list = executor.slice(executor.indexOf("const PUBLIC_RPCS"), executor.indexOf("export function isPublicRpc"));
    assert.match(list, /"website_public_restaurant_menu"/);
    assert.match(list, /"website_public_restaurant_order_track"/);
    assert.doesNotMatch(list, /restaurant_website_service_context/);
    assert.doesNotMatch(list, /restaurant_cart_/);
    assert.doesNotMatch(list, /restaurant_order_confirm/);
  });
});
