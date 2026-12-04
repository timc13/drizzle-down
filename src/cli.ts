#!/usr/bin/env node
import { resolveDrizzleDir } from "./config";
import { MigrationsError } from "./migrations";
import { generate } from "./commands/generate";
import { repair } from "./commands/repair";
import { rollback } from "./commands/rollback";
import { status } from "./commands/status";

const USAGE = `drizzle-down - down migrations, rollback, status and repair for Drizzle ORM

Usage: drizzle-down <command> [options]

Commands:
  generate    Write <migration>/down.sql for every migration that lacks one
  status      Show applied, pending and orphan migrations
  rollback    Run down migrations against the database
  repair      Fix the tracking table without running migration SQL

Common options:
  --dir <path>   Migration output directory (default: drizzle.config.ts "out", else ./drizzle)

Migrations are picked by position (0 is the oldest), folder name, or a unique
prefix of one, such as its timestamp.

generate:
  --idx <ref>    Regenerate one migration, overwriting an existing down.sql

status:
  --strict       Exit 1 if anything is pending (for CI and deploy pipelines)

rollback:
  --steps <n>    How many migrations to undo (default 1)
  --to <ref>     Undo everything after this migration
  --remove       Also delete the migration folders
  --force        Skip the confirmation prompt

repair:
  --mark-applied <ref>   Mark one migration applied without running its SQL
  --baseline             Mark every pending migration applied
  --clean-orphans        Delete tracking rows that match no migration folder
  --force                Skip the confirmation prompt

DATABASE_URL must be set for status, rollback and repair.
`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);

  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    return;
  }

  const drizzleDir = resolveDrizzleDir(rest);

  switch (command) {
    case "generate":
      return generate(drizzleDir, rest);
    case "status":
      return status(drizzleDir, rest);
    case "rollback":
      return rollback(drizzleDir, rest);
    case "repair":
      return repair(drizzleDir, rest);
    default:
      console.error(`Unknown command: ${command}\n`);
      console.log(USAGE);
      process.exit(1);
  }
}

main().catch((err) => {
  if (err instanceof MigrationsError) {
    console.error(err.message);
    process.exit(1);
  }
  console.error("Fatal error:", err);
  process.exit(1);
});
