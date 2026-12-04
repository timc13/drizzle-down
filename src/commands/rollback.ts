import * as fs from "fs";

import { createPool } from "../config";
import { loadSnapshots } from "../down";
import {
  confirm,
  findMigration,
  label,
  readDownStatements,
  readMigrations,
  type Migration,
} from "../migrations";
import { deleteRows, matchTracking, readTracking } from "../tracking";

function parseArgs(argv: string[]) {
  let steps = 1;
  let to: string | null = null;
  let force = false;
  let remove = false;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--steps" && argv[i + 1]) steps = parseInt(argv[++i], 10);
    else if (argv[i] === "--to" && argv[i + 1]) to = argv[++i];
    else if (argv[i] === "--force") force = true;
    else if (argv[i] === "--remove") remove = true;
  }
  return { steps, to, force, remove };
}

/**
 * Migrations that stay behind but name one of `removing` as their parent
 * snapshot. Deleting the parent folder would leave drizzle-kit unable to
 * reconstruct them, so --remove refuses.
 */
function dependents(migrations: Migration[], removing: Migration[]): string[] {
  const snapshots = loadSnapshots(migrations);
  const removedIds = new Set(removing.map((m) => snapshots[m.name]?.id).filter(Boolean));
  const removedNames = new Set(removing.map((m) => m.name));
  return migrations
    .filter((m) => !removedNames.has(m.name))
    .filter((m) => snapshots[m.name]?.prevIds.some((id) => removedIds.has(id)))
    .map((m) => m.name);
}

export async function rollback(drizzleDir: string, argv: string[]): Promise<void> {
  const { steps, to, force, remove } = parseArgs(argv);
  const migrations = readMigrations(drizzleDir);
  const toIndex = to !== null ? findMigration(migrations, to).index : null;

  if (migrations.length === 0) {
    console.log("No migrations in the migrations folder.");
    return;
  }

  const pool = createPool();
  try {
    const tracking = await readTracking(pool);
    if (!tracking) {
      console.log("No drizzle.__drizzle_migrations table found. Nothing is applied.");
      return;
    }

    const { applied: appliedRows } = matchTracking(migrations, tracking.rows);
    const applied = migrations
      .filter((m) => appliedRows.has(m.name))
      .sort((a, b) => b.index - a.index);
    if (applied.length === 0) {
      console.log("No applied migrations found in the database.");
      return;
    }

    const targets =
      toIndex !== null ? applied.filter((m) => m.index > toIndex) : applied.slice(0, steps);

    if (targets.length === 0) {
      console.log("No migrations to roll back.");
      return;
    }

    const missingDown = targets.filter((m) => !fs.existsSync(m.downPath));
    if (missingDown.length > 0) {
      console.log("Missing down.sql files for:");
      for (const m of missingDown) console.log(`  - ${m.name}`);
      console.log("\nRun 'drizzle-down generate' first.");
      process.exitCode = 1;
      return;
    }

    if (remove) {
      const blocked = dependents(migrations, targets);
      if (blocked.length > 0) {
        console.log("Cannot --remove: these migrations build on the ones being removed:");
        for (const name of blocked) console.log(`  - ${name}`);
        console.log("\nRoll them back too (--steps or --to), or roll back without --remove.");
        process.exitCode = 1;
        return;
      }
    }

    console.log(
      `The following migrations will be ${remove ? "rolled back and REMOVED" : "rolled back"}:\n`,
    );
    for (const m of targets) {
      const sql = fs.readFileSync(m.downPath, "utf-8");
      const destructive = sql.includes("DROP TABLE") || sql.includes("DROP COLUMN");
      console.log(`  ${label(m)}${destructive ? " (contains destructive operations)" : ""}`);
    }
    if (remove) {
      console.log("\n  Their migration folders (migration.sql, snapshot.json, down.sql) will be deleted.");
    }
    console.log("");

    if (!force && !(await confirm("Proceed with rollback?"))) {
      console.log("Rollback cancelled.");
      return;
    }
    if (!force) console.log("");

    for (const m of targets) {
      const statements = readDownStatements(m);
      console.log(`Rolling back ${m.name}...`);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const stmt of statements) await client.query(stmt);
        await deleteRows(client, appliedRows.get(m.name)!);
        await client.query("COMMIT");
        console.log(`  Rolled back successfully (${statements.length} statements)`);
      } catch (err) {
        await client.query("ROLLBACK");
        console.error(`  FAILED to roll back ${m.name}:`);
        console.error(`  ${err}`);
        console.log("\n  Transaction rolled back. The database is unchanged for this migration.");
        process.exitCode = 1;
        return;
      } finally {
        client.release();
      }
    }

    if (remove) {
      console.log("\nRemoving migration folders...");
      for (const m of targets) {
        fs.rmSync(m.dir, { recursive: true });
        console.log(`  deleted ${m.name}/`);
      }
    }

    console.log(`\nDone. Rolled back ${targets.length} migration(s).`);
    console.log(
      remove
        ? "Migration folders removed. Run 'drizzle-kit generate' to create new ones."
        : "Run 'drizzle-kit migrate' to re-apply when ready.",
    );
  } finally {
    await pool.end();
  }
}
