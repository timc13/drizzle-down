import * as fs from "fs";
import * as path from "path";

import { generateDown, loadSnapshots } from "../down";
import {
  adoptLegacyDownFiles,
  findMigration,
  formatDownFile,
  readMigrations,
} from "../migrations";

export async function generate(drizzleDir: string, argv: string[]): Promise<void> {
  const idxFlagPos = argv.indexOf("--idx");
  const targetRef = idxFlagPos !== -1 ? argv[idxFlagPos + 1] : undefined;

  const migrations = readMigrations(drizzleDir);
  console.log(`Found ${migrations.length} migrations in ${path.relative(process.cwd(), drizzleDir) || "."}\n`);

  const { moved, leftover } = adoptLegacyDownFiles(drizzleDir, migrations);
  for (const [from, to] of moved) console.log(`Moved ${from} -> ${to}`);
  for (const file of leftover) {
    console.log(`WARNING: ${file} matches no migration folder. Move it to <migration>/down.sql by hand.`);
  }
  if (moved.length + leftover.length > 0) console.log("");

  const entries = targetRef !== undefined ? [findMigration(migrations, targetRef)] : migrations;
  if (entries.length === 0) {
    console.log("No migrations to process.");
    return;
  }

  const files = loadSnapshots(migrations);
  let generated = 0;
  let skipped = 0;
  let failed = 0;

  for (const m of entries) {
    // Never silently overwrite a hand-edited down file. Target it with --idx
    // if you really want it regenerated.
    if (targetRef === undefined && fs.existsSync(m.downPath)) {
      skipped++;
      continue;
    }

    console.log(`Generating down.sql for ${m.name} (idx: ${m.index})...`);

    let result;
    try {
      result = await generateDown(migrations, m, files);
    } catch (err) {
      console.log(`  ERROR: ${(err as Error).message.split("\n").join("\n  ")}`);
      failed++;
      continue;
    }

    for (const w of result.warnings) console.log(`  WARNING: ${w}`);

    if (result.statements.length === 0) {
      console.log("  No schema changes in this migration, skipping");
      skipped++;
      continue;
    }

    fs.writeFileSync(m.downPath, formatDownFile(result.statements));
    console.log(
      `  Written: ${path.relative(process.cwd(), m.downPath)} (${result.statements.length} statements)`,
    );
    generated++;
  }

  console.log(`\nDone. Generated: ${generated}, Skipped: ${skipped}${failed ? `, Failed: ${failed}` : ""}`);
  if (failed > 0) process.exitCode = 1;
}
