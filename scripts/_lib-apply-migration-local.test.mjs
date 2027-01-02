import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  applyLocalMigration,
  readMigrationSql,
  stripLeadingUtf8Bom,
} from "./_lib-apply-migration-local.mjs";

const BOM = "\uFEFF";
const SQL_BODY = "-- café menu\nselect 1 as ok;\n";

function writeFixture(dir, name, contents) {
  const filePath = join(dir, name);
  writeFileSync(filePath, contents, "utf8");
  return filePath;
}

function createFakeClient({ alreadyApplied = false, failOnSql = false } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      const text = String(sql);
      if (text.includes("select version from supabase_migrations.schema_migrations")) {
        return {
          rowCount: alreadyApplied ? 1 : 0,
          rows: alreadyApplied ? [{ version: params?.[0] }] : [],
        };
      }
      if (text === "begin" || text === "commit" || text === "rollback") {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes("insert into supabase_migrations.schema_migrations")) {
        return { rowCount: 1, rows: [] };
      }
      if (failOnSql) {
        throw new Error('syntax error at or near "BROKEN"');
      }
      return { rowCount: 0, rows: [] };
    },
  };
}

function executedSql(client) {
  return client.calls
    .map((call) => call.sql)
    .filter(
      (sql) =>
        sql !== "begin" &&
        sql !== "commit" &&
        sql !== "rollback" &&
        !String(sql).includes("schema_migrations"),
    );
}

function recordedInserts(client) {
  return client.calls.filter((call) =>
    String(call.sql).includes("insert into supabase_migrations.schema_migrations"),
  );
}

describe("local migration runner UTF-8 BOM handling", () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "migration-bom-"));
  after(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("strips only a leading UTF-8 BOM and preserves the rest of the SQL", () => {
    assert.equal(stripLeadingUtf8Bom(`${BOM}${SQL_BODY}`), SQL_BODY);
    assert.equal(stripLeadingUtf8Bom(SQL_BODY), SQL_BODY);
    assert.equal(stripLeadingUtf8Bom(`select ${BOM}1;`), `select ${BOM}1;`);
  });

  it("reads SQL fixtures with and without a UTF-8 BOM", () => {
    const withBom = writeFixture(fixtureDir, "with-bom.sql", `${BOM}${SQL_BODY}`);
    const withoutBom = writeFixture(fixtureDir, "without-bom.sql", SQL_BODY);
    assert.equal(readMigrationSql(withBom), SQL_BODY);
    assert.equal(readMigrationSql(withoutBom), SQL_BODY);
    assert.equal(readMigrationSql(withBom).includes("café"), true);
  });

  it("executes BOM and non-BOM fixtures after stripping only the leading BOM", async () => {
    writeFixture(fixtureDir, "900_with_bom.sql", `${BOM}${SQL_BODY}`);
    writeFixture(fixtureDir, "901_without_bom.sql", SQL_BODY);

    const bomClient = createFakeClient();
    await applyLocalMigration({
      version: "900",
      migrationFile: "900_with_bom.sql",
      client: bomClient,
      migrationsDir: fixtureDir,
    });
    assert.deepEqual(executedSql(bomClient), [SQL_BODY]);
    assert.equal(recordedInserts(bomClient).length, 1);

    const plainClient = createFakeClient();
    await applyLocalMigration({
      version: "901",
      migrationFile: "901_without_bom.sql",
      client: plainClient,
      migrationsDir: fixtureDir,
    });
    assert.deepEqual(executedSql(plainClient), [SQL_BODY]);
    assert.equal(recordedInserts(plainClient).length, 1);
  });

  it("does not execute SQL twice when the version is already recorded", async () => {
    writeFixture(fixtureDir, "902_already_applied.sql", `${BOM}${SQL_BODY}`);
    const client = createFakeClient({ alreadyApplied: true });
    await applyLocalMigration({
      version: "902",
      migrationFile: "902_already_applied.sql",
      client,
      migrationsDir: fixtureDir,
    });
    assert.deepEqual(executedSql(client), []);
    assert.equal(recordedInserts(client).length, 0);
    assert.equal(
      client.calls.some((call) => call.sql === "begin" || call.sql === "commit"),
      false,
    );
  });

  it("stops on a failed migration and does not record it as successful", async () => {
    writeFixture(fixtureDir, "903_broken.sql", `${BOM}select BROKEN;\n`);
    const client = createFakeClient({ failOnSql: true });
    await assert.rejects(
      () =>
        applyLocalMigration({
          version: "903",
          migrationFile: "903_broken.sql",
          client,
          migrationsDir: fixtureDir,
        }),
      /syntax error/,
    );
    assert.equal(recordedInserts(client).length, 0);
    assert.equal(
      client.calls.some((call) => call.sql === "commit"),
      false,
    );
    assert.equal(
      client.calls.some((call) => call.sql === "rollback"),
      true,
    );
  });
});
