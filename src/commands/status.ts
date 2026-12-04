import * as fs from "fs";

import { createPool } from "../config";
import { label, readMigrations } from "../migrations";
import { matchTracking, readTracking } from "../tracking";

export async function status(drizzleDir: string, argv: string[]): Promise<void> {
  // --strict exits 1 while anything is pending, so a deploy pipeline fails
  // instead of shipping code whose migrations were silently skipped. Orphans
  // stay informational: a row from an unmerged branch is legitimate on a
  // shared database.
  const strict = argv.includes("--strict");
  const migrations = readMigrations(drizzleDir);
  const pool = createPool();

  let tracking;
  try {
    tracking = await readTracking(pool);
  } finally {
    await pool.end();
  }

  if (!tracking) {
    console.log("No drizzle.__drizzle_migrations table found.\n");
    console.log("All migrations are pending:\n");
    for (const m of migrations) console.log(`  [pending]  ${label(m)}`);
    console.log(`\nApplied: 0 | Pending: ${migrations.length} | Orphans: 0`);
    if (strict && migrations.length > 0) process.exit(1);
    return;
  }

  const { applied: appliedRows, orphans } = matchTracking(migrations, tracking.rows);
  let applied = 0;
  let pending = 0;

  console.log("Migration status:\n");

  for (const m of migrations) {
    const isApplied = appliedRows.has(m.name);
    isApplied ? applied++ : pending++;
    const hasDown = fs.existsSync(m.downPath);
    console.log(
      `  [${isApplied ? "applied" : "pending"}]  ${label(m)}${hasDown ? "" : " (no down.sql)"}`,
    );
  }

  if (orphans.length > 0) {
    console.log("");
    for (const o of orphans) {
      console.log(
        `  [orphan]   id=${o.id} ${o.name ?? `hash=${o.hash.substring(0, 16)}... created_at=${o.created_at}`}, not in the migrations folder`,
      );
    }
  }

  console.log(`\nApplied: ${applied} | Pending: ${pending} | Orphans: ${orphans.length}`);
  if (orphans.length > 0) {
    console.log("\nRun 'drizzle-down repair --clean-orphans' to remove orphan rows.");
  }
  if (pending > 0) {
    console.log("\nRun 'drizzle-kit migrate' to apply pending migrations.");
  }

  if (strict && pending > 0) process.exit(1);
}
