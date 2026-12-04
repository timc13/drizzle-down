import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import {
  adoptLegacyDownFiles,
  findMigration,
  folderMillis,
  MigrationsError,
  readMigrations,
  type Migration,
} from "../src/migrations";
import { hashOf, matchTracking, type TrackingRow } from "../src/tracking";

const FIXTURE = path.resolve(__dirname, "../../test/fixtures/postgres");

function tempDir(folders: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drizzle-down-"));
  for (const f of folders) {
    fs.mkdirSync(path.join(dir, f));
    fs.writeFileSync(path.join(dir, f, "migration.sql"), `-- ${f}\n`);
  }
  return dir;
}

test("migration folders are read in the order drizzle-kit applies them", () => {
  const migrations = readMigrations(FIXTURE);
  assert.equal(migrations.length, 8);
  assert.deepEqual(
    migrations.slice(0, 2).map((m) => [m.index, m.name]),
    [
      [0, "20261204175421_init"],
      [1, "20261204175431_add_teams"],
    ],
  );
  assert.equal(migrations[0].millis, Date.UTC(2026, 11, 4, 17, 54, 21));
});

test("folders without a migration.sql are not migrations", () => {
  const dir = tempDir(["20260101000000_a"]);
  fs.mkdirSync(path.join(dir, "notes"));
  assert.deepEqual(readMigrations(dir).map((m) => m.name), ["20260101000000_a"]);
});

test("a drizzle-kit 0.x folder is refused with directions", () => {
  const dir = tempDir([]);
  fs.mkdirSync(path.join(dir, "meta"));
  fs.writeFileSync(path.join(dir, "meta", "_journal.json"), "{}");
  assert.throws(() => readMigrations(dir), (e: unknown) => e instanceof MigrationsError && /drizzle-kit up/.test(e.message));
});

test("a migration is found by position, name or unique prefix", () => {
  const migrations = readMigrations(FIXTURE);
  assert.equal(findMigration(migrations, "1").name, "20261204175431_add_teams");
  assert.equal(findMigration(migrations, "20261204175606_rename_table").index, 4);
  assert.equal(findMigration(migrations, "20261204175606").index, 4);
  assert.throws(() => findMigration(migrations, "2026120417543"), /matches 2 migrations/);
  assert.throws(() => findMigration(migrations, "99"), /No migration at position 99/);
});

test("folderMillis matches drizzle-orm's reading of the folder name", () => {
  assert.equal(folderMillis("20260821113522_x"), Date.UTC(2026, 7, 21, 11, 35, 22));
  assert.equal(folderMillis("custom"), null);
});

test("0.1 down files are moved into the folders drizzle-kit up made", () => {
  const dir = tempDir(["20260101000000_init", "20260101000001_add_teams"]);
  fs.writeFileSync(path.join(dir, "0001_add_teams.down.sql"), "DROP TABLE teams;\n");
  fs.writeFileSync(path.join(dir, "0001_other.down.sql"), "-- name does not match\n");

  const { moved, leftover } = adoptLegacyDownFiles(dir, readMigrations(dir));

  assert.deepEqual(moved, [["0001_add_teams.down.sql", path.join("20260101000001_add_teams", "down.sql")]]);
  assert.deepEqual(leftover, ["0001_other.down.sql"]);
  assert.equal(
    fs.readFileSync(path.join(dir, "20260101000001_add_teams", "down.sql"), "utf-8"),
    "DROP TABLE teams;\n",
  );
});

function row(id: number, over: Partial<TrackingRow>): TrackingRow {
  return { id, hash: "", created_at: null, name: null, ...over };
}

test("tracking rows match by name, and pre-1.0 rows by timestamp and hash", () => {
  const dir = tempDir(["20260101000000_a", "20260101000005_b", "20260101000005_c", "20260101000009_d"]);
  const [a, b, c, d] = readMigrations(dir);
  const ms = (m: Migration, extra = 0) => String(m.millis! + extra);

  const { applied, orphans } = matchTracking(
    [a, b, c, d],
    [
      row(1, { name: a.name }),
      // 0.x rows carried the journal's millisecond timestamp
      row(2, { created_at: ms(d, 412) }),
      // two folders share that second: the hash decides
      row(3, { created_at: ms(c, 7), hash: hashOf(c) }),
      row(4, { name: "20251231000000_gone" }),
    ],
  );

  assert.deepEqual([...applied.keys()].sort(), [a.name, c.name, d.name]);
  assert.deepEqual(applied.get(d.name)!.map((r) => r.id), [2]);
  assert.deepEqual(orphans.map((r) => r.id), [4]);
  assert.equal(applied.has(b.name), false);
});
