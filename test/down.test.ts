import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";

import { downWarnings, generateDown, reverseRenameHints, type SnapshotFile } from "../src/down";
import { findMigration, readMigrations } from "../src/migrations";

// Real output of drizzle-kit 1.0.0-rc.6: create, alter, enum value, FK, column
// rename, table rename, two branches off one parent, and a migration with both
// branches as parents.
const FIXTURE = path.resolve(__dirname, "../../test/fixtures/postgres");
const migrations = readMigrations(FIXTURE);

async function down(ref: string) {
  return generateDown(migrations, findMigration(migrations, ref));
}

test("the first migration is undone back to an empty database", async () => {
  const { statements } = await down("0");
  assert.deepEqual(statements, ['DROP TABLE "users";', 'DROP TYPE "role";']);
});

test("constraints and indexes come off before the tables and columns they use", async () => {
  const { statements } = await down("20261204175431_add_teams");
  const at = (prefix: string) => statements.findIndex((s) => s.startsWith(prefix));

  assert.ok(at('ALTER TABLE "users" DROP CONSTRAINT "users_team_id_teams_id_fkey"') !== -1);
  assert.ok(at('ALTER TABLE "users" DROP CONSTRAINT') < at('DROP TABLE "teams"'));
  assert.ok(at('DROP INDEX "users_team_idx"') < at('ALTER TABLE "users" DROP COLUMN "team_id"'));
  assert.ok(statements.includes(`ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'user'::"role";`));
});

test("an added enum value is undone by recreating the type, with a warning", async () => {
  const { statements, warnings } = await down("20261204175431_add_teams");
  assert.ok(statements.includes(`CREATE TYPE "role" AS ENUM('admin', 'user');`));
  assert.ok(warnings.some((w) => w.includes('"role"') && w.includes("removed value")));
});

test("a dropped column is restored, and the data loss is flagged", async () => {
  const { statements, warnings } = await down("20261204175432_drop_created");
  assert.ok(statements.includes('ALTER TABLE "users" ADD COLUMN "created_at" timestamp DEFAULT now() NOT NULL;'));
  assert.ok(statements.includes('ALTER TABLE "users" ALTER COLUMN "age" SET DATA TYPE integer USING "age"::integer;'));
  assert.ok(warnings.some((w) => w.includes('"created_at"') && w.includes("cannot be recovered")));
});

test("renames are renamed back instead of dropped and recreated", async () => {
  assert.deepEqual((await down("20261204175528")).statements, [
    'ALTER TABLE "teams" RENAME COLUMN "title" TO "name";',
  ]);
  assert.deepEqual((await down("20261204175606")).statements, [
    'ALTER TABLE "groups" RENAME TO "teams";',
  ]);
});

test("a branch migration undoes only its own change", async () => {
  assert.deepEqual((await down("20261204175729")).statements, ['ALTER TABLE "users" DROP COLUMN "nick";']);
  assert.deepEqual((await down("20261204175731")).statements, ['ALTER TABLE "groups" DROP COLUMN "slug";']);
});

test("a migration with two parents is undone back to both of them", async () => {
  assert.deepEqual((await down("20261204175738")).statements, ['ALTER TABLE "users" DROP COLUMN "bio";']);
});

test("rename deltas turn into hints that rename back", () => {
  const snapshot = {
    type: "diff",
    version: "10",
    dialect: "postgres",
    id: "x",
    prevIds: ["y"],
    deltas: [
      { op: "rename", key: 'columns\u0000["public","teams","name"]', set: { name: "title" } },
      { op: "rename", key: 'tables\u0000["public","teams"]', set: { schema: "app" } },
      { op: "drop", key: 'columns\u0000["public","users","created_at"]' },
    ],
  } satisfies SnapshotFile;

  assert.deepEqual(reverseRenameHints(snapshot), [
    { type: "rename", kind: "column", from: ["public", "teams", "title"], to: ["public", "teams", "name"] },
    { type: "rename", kind: "table", from: ["app", "teams"], to: ["public", "teams"] },
  ]);
});

test("a restored NOT NULL column without a default is flagged as likely to fail", () => {
  const warnings = downWarnings(['ALTER TABLE "users" ADD COLUMN "email" text NOT NULL;']);
  assert.ok(warnings.some((w) => w.includes("fails if the table has rows")));
  assert.ok(
    !downWarnings(['ALTER TABLE "users" ADD COLUMN "c" timestamp DEFAULT now() NOT NULL;']).some((w) =>
      w.includes("fails"),
    ),
  );
});
