import * as fs from "fs";
import * as path from "path";
import * as readline from "readline";

/**
 * One migration as drizzle-kit 1.0 lays it out:
 *
 *   <out>/<YYYYMMDDHHMMSS>_<name>/migration.sql
 *   <out>/<YYYYMMDDHHMMSS>_<name>/snapshot.json
 *
 * drizzle-down adds `down.sql` to the same folder.
 */
export interface Migration {
  /** Position in folder order, from 0. The order drizzle-kit migrate applies them in. */
  index: number;
  /** The folder name. drizzle-kit records it in the tracking table's `name` column. */
  name: string;
  dir: string;
  sqlPath: string;
  downPath: string;
  snapshotPath: string;
  /** What drizzle-kit writes to `created_at`: the folder's timestamp prefix as UTC millis, or null if it has none. */
  millis: number | null;
}

export const BREAKPOINT = "--> statement-breakpoint";

export class MigrationsError extends Error {}

export function readJSON<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
}

/** drizzle-kit's own conversion of a folder's 14-digit prefix to the `created_at` it records. */
export function folderMillis(name: string): number | null {
  const m = name.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/**
 * Every migration folder under `drizzleDir`, in the order drizzle-kit applies
 * them. A folder counts when it holds a migration.sql, the same test the
 * drizzle-orm migrator uses.
 */
export function readMigrations(drizzleDir: string): Migration[] {
  if (fs.existsSync(path.join(drizzleDir, "meta", "_journal.json"))) {
    throw new MigrationsError(
      `${drizzleDir} uses the drizzle-kit 0.x layout (meta/_journal.json).\n` +
        "This version of drizzle-down needs drizzle-kit 1.0. Run 'drizzle-kit up' to convert the folder,\n" +
        "then 'drizzle-down generate' to move your existing down files into it.\n" +
        "To stay on drizzle-kit 0.x, use drizzle-down@0.1.",
    );
  }
  if (!fs.existsSync(drizzleDir)) {
    throw new MigrationsError(
      `No migrations folder at ${drizzleDir}.\nPass --dir, set DRIZZLE_DIR, or run from the directory holding drizzle.config.ts.`,
    );
  }

  return fs
    .readdirSync(drizzleDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(drizzleDir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b))
    .map((name, index) => {
      const dir = path.join(drizzleDir, name);
      return {
        index,
        name,
        dir,
        sqlPath: path.join(dir, "migration.sql"),
        downPath: path.join(dir, "down.sql"),
        snapshotPath: path.join(dir, "snapshot.json"),
        millis: folderMillis(name),
      };
    });
}

/**
 * Resolve what a user typed after --idx, --to or --mark-applied: a position
 * (`3`), a full folder name, or a unique prefix of one (`20260821113522`).
 * A number shorter than 8 digits is a position; anything longer is a
 * timestamp prefix, since 8 digits is already a full date.
 */
export function findMigration(migrations: Migration[], ref: string): Migration {
  const exact = migrations.find((m) => m.name === ref);
  if (exact) return exact;

  if (/^\d{1,7}$/.test(ref)) {
    const byIndex = migrations[Number(ref)];
    if (byIndex) return byIndex;
    throw new MigrationsError(
      `No migration at position ${ref}. There are ${migrations.length} (0 to ${migrations.length - 1}).`,
    );
  }

  const byPrefix = migrations.filter((m) => m.name.startsWith(ref));
  if (byPrefix.length === 1) return byPrefix[0];
  if (byPrefix.length > 1) {
    throw new MigrationsError(
      `"${ref}" matches ${byPrefix.length} migrations: ${byPrefix.map((m) => m.name).join(", ")}`,
    );
  }
  throw new MigrationsError(`No migration matches "${ref}".`);
}

export function label(m: Migration): string {
  return `[${String(m.index).padStart(4, "0")}] ${m.name}`;
}

export function readDownStatements(m: Migration): string[] {
  return fs
    .readFileSync(m.downPath, "utf-8")
    .split(BREAKPOINT)
    .map((s) => s.trim().replace(/;$/, "").trim())
    .filter((s) => s.length > 0);
}

export function formatDownFile(statements: string[]): string {
  return statements.map((s) => s.trim().replace(/;$/, "") + ";").join(`${BREAKPOINT}\n`) + "\n";
}

/**
 * drizzle-down 0.1 wrote `<out>/0003_add_teams.down.sql`. `drizzle-kit up`
 * moves migrations into folders and leaves those files behind. Put each one
 * into its folder as down.sql, so hand edits survive the upgrade. A file is
 * only moved when both its position and its name agree with a folder.
 */
export function adoptLegacyDownFiles(
  drizzleDir: string,
  migrations: Migration[],
): { moved: [string, string][]; leftover: string[] } {
  const moved: [string, string][] = [];
  const leftover: string[] = [];

  for (const file of fs.readdirSync(drizzleDir)) {
    const m = file.match(/^(\d+)_(.+)\.down\.sql$/);
    if (!m) continue;
    const target = migrations[parseInt(m[1], 10)];
    if (!target || !target.name.endsWith(`_${m[2]}`) || fs.existsSync(target.downPath)) {
      leftover.push(file);
      continue;
    }
    fs.renameSync(path.join(drizzleDir, file), target.downPath);
    moved.push([file, path.join(target.name, "down.sql")]);
  }
  return { moved, leftover };
}

export function confirm(message: string): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(`${message} (y/N): `, (answer) => {
      rl.close();
      resolve(answer.toLowerCase() === "y");
    });
  });
}
