import { createPool } from "../config";
import { confirm, findMigration, label, readMigrations } from "../migrations";
import {
  deleteRows,
  ensureTracking,
  matchTracking,
  readTracking,
  recordApplied,
} from "../tracking";

function parseArgs(argv: string[]) {
  let markApplied: string | null = null;
  let baseline = false;
  let cleanOrphans = false;
  let force = false;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--mark-applied" && argv[i + 1]) markApplied = argv[++i];
    else if (argv[i] === "--baseline") baseline = true;
    else if (argv[i] === "--clean-orphans") cleanOrphans = true;
    else if (argv[i] === "--force") force = true;
  }
  return { markApplied, baseline, cleanOrphans, force };
}

function usage(): void {
  console.log("Usage: drizzle-down repair <option>\n");
  console.log("  --mark-applied <idx|name>  Mark one migration applied without running its SQL");
  console.log("  --baseline                 Mark every pending migration applied");
  console.log("  --clean-orphans            Delete tracking rows that match no migration folder");
  console.log("  --force                    Skip confirmation prompts");
  console.log("\nRun 'drizzle-down status' to see the current state.");
}

export async function repair(drizzleDir: string, argv: string[]): Promise<void> {
  const opts = parseArgs(argv);

  if (opts.markApplied === null && !opts.baseline && !opts.cleanOrphans) {
    usage();
    return;
  }

  const migrations = readMigrations(drizzleDir);
  const pool = createPool();
  try {
    if (opts.markApplied !== null || opts.baseline) {
      const existing = await readTracking(pool);
      const { applied } = matchTracking(migrations, existing?.rows ?? []);
      const pending =
        opts.markApplied !== null
          ? [findMigration(migrations, opts.markApplied)]
          : migrations.filter((m) => !applied.has(m.name));

      if (opts.markApplied !== null && applied.has(pending[0].name)) {
        console.log(`${pending[0].name} is already marked as applied.`);
        return;
      }
      if (pending.length === 0) {
        console.log("All migrations are already applied. Nothing to baseline.");
        return;
      }

      console.log(`Will mark ${pending.length} migration(s) as applied (without running SQL):\n`);
      for (const m of pending) console.log(`  ${label(m)}`);
      console.log("");
      if (!opts.force && !(await confirm("Proceed?"))) {
        console.log("Cancelled.");
        return;
      }

      // Adopting drizzle on an existing database is the usual reason to
      // baseline, and there the tracking table does not exist yet.
      const tracking = existing ?? (await ensureTracking(pool));
      for (const m of pending) {
        await recordApplied(pool, tracking, m);
        console.log(`  Marked ${m.name} as applied.`);
      }
      if (opts.baseline) console.log(`\nBaselined ${pending.length} migration(s).`);
      return;
    }

    // --clean-orphans
    const tracking = await readTracking(pool);
    if (!tracking) {
      console.log("No drizzle.__drizzle_migrations table found.");
      return;
    }

    const { orphans } = matchTracking(migrations, tracking.rows);
    if (orphans.length === 0) {
      console.log("No orphan entries found.");
      return;
    }

    console.log(`Found ${orphans.length} orphan(s) to remove:\n`);
    for (const o of orphans) {
      console.log(
        `  id=${o.id} ${o.name ? `${o.name} ` : ""}hash=${o.hash.substring(0, 16)}... created_at=${o.created_at}`,
      );
    }
    console.log("");

    if (!opts.force && !(await confirm("Remove these orphan entries?"))) {
      console.log("Cancelled.");
      return;
    }

    await deleteRows(pool, orphans);
    console.log(`Removed ${orphans.length} orphan row(s).`);
  } finally {
    await pool.end();
  }
}
