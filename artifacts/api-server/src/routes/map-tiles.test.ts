import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { errorHandler } from "../middleware/error-handler.js";
import mapTilesRouter, { parseOsmTile, restaurantSearchLanguages } from "./map-tiles.js";

describe("parseOsmTile", () => {
  it("accepts coordinates inside the zoom grid", () => {
    assert.deepEqual(parseOsmTile("3", "4", "2"), { z: 3, x: 4, y: 2 });
  });

  it("rejects coordinates outside the zoom grid", () => {
    assert.equal(parseOsmTile("3", "8", "2"), null);
    assert.equal(parseOsmTile("20", "0", "0"), null);
    assert.equal(parseOsmTile("3", "-1", "2"), null);
    assert.equal(parseOsmTile("3", "1.5", "2"), null);
  });
});

describe("restaurantSearchLanguages", () => {
  it("searches Arabic, English, and German and prefers the screen language", () => {
    assert.deepEqual(restaurantSearchLanguages("الشيخ زايد", "en"), ["en", "ar", "de"]);
    assert.deepEqual(restaurantSearchLanguages("Berlin", "ar"), ["ar", "en", "de"]);
    assert.deepEqual(restaurantSearchLanguages("München", "de"), ["de", "ar", "en"]);
  });
});

describe("maps route access", () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "map-tiles.ts"), "utf8");

  it("requires authentication for geocoding and leaves public tiles unauthenticated", () => {
    const searchIdx = source.indexOf('router.get("/maps/search"');
    const reverseIdx = source.indexOf('router.get("/maps/reverse"');
    const tileIdx = source.indexOf('router.get("/maps/osm/:z/:x/:y"');
    assert.ok(searchIdx >= 0 && reverseIdx > searchIdx && tileIdx > reverseIdx);
    assert.match(source.slice(searchIdx, reverseIdx), /requireSupabaseAuth/);
    assert.match(source.slice(searchIdx, reverseIdx), /req\.query\.country/);
    assert.match(source.slice(searchIdx, reverseIdx), /req\.query\.city/);
    assert.match(source, /countrycodes/);
    assert.match(source.slice(reverseIdx, tileIdx), /requireSupabaseAuth/);
    assert.doesNotMatch(source.slice(tileIdx), /requireSupabaseAuth/);
  });

  it("rejects unauthenticated search and reverse, and keeps invalid public tiles public", async () => {
    const app = express();
    app.use("/api", mapTilesRouter);
    app.use(errorHandler);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;
    try {
      const search = await fetch(`${base}/api/maps/search?q=cairo`);
      const reverse = await fetch(`${base}/api/maps/reverse?lat=30&lon=31`);
      const forged = await fetch(`${base}/api/maps/search?q=cairo`, {
        headers: { Authorization: "Bearer forged-session" },
      });
      const tile = await fetch(`${base}/api/maps/osm/99/0/0`);
      assert.equal(search.status, 401);
      assert.equal(reverse.status, 401);
      assert.equal(forged.status, 401);
      assert.equal(tile.status, 400);
      const tileBody = await tile.json() as { error?: string };
      assert.equal(tileBody.error, "invalid_tile");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      const { pool } = await import("@workspace/db");
      await pool.end();
    }
  });
});
