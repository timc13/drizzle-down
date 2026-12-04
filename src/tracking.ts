import * as crypto from "crypto";
import * as fs from "fs";

import { MIGRATIONS_SCHEMA, MIGRATIONS_TABLE, MIGRATIONS_TABLE_NAME } from "./config";
import type { Migration } from "./migrations";

type Queryable = Pick<import("pg").PoolClient, "query">;

export interface TrackingRow {
  id: number;
  hash: string;
  created_at: string | null;
  /** The migration folder name. Null on rows written before drizzle-kit 1.0. */
  name: string | null;
}

export interface Tracking {
  rows: TrackingRow[];
  /**
   * Whether the table has drizzle-kit 1.0's `name` column. A table created by
   * 0.x keeps the old shape until the first `drizzle-kit migrate` under 1.0
   * upgrades it.
   */
  hasName: boolean;
}

export interface Matched {
  /** Tracking rows per migration name, for migrations that are applied. */
  applied: Map<string, TrackingRow[]>;
  /** Rows that match no local migration. */
  orphans: TrackingRow[];
}

/** The tracking table, or null if it does not exist yet. */
export async function readTracking(db: Queryable): Promise<Tracking | null> {
  const cols = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
    [MIGRATIONS_SCHEMA, MIGRATIONS_TABLE_NAME],
  );
  if (cols.rows.length === 0) return null;

  const hasName = cols.rows.some((c) => c.column_name === "name");
  const result = await db.query<TrackingRow>(
    `SELECT id, hash, created_at::text AS created_at, ${hasName ? "name" : "NULL::text AS name"} FROM ${MIGRATIONS_TABLE} ORDER BY id`,
  );
  return { rows: result.rows, hasName };
}

/**
 * Pair tracking rows with local migrations the way drizzle-kit does.
 *
 * A row with a name matches the folder of that name. A row without one was
 * written by drizzle-kit 0.x, whose `created_at` was the journal's millisecond
 * timestamp. `drizzle-kit up` names each folder after that timestamp truncated
 * to the second, so those rows match on the second, with the SQL hash breaking
 * ties. This mirrors drizzle-orm's own upgrade of the table.
 */
export function matchTracking(migrations: Migration[], rows: TrackingRow[]): Matched {
  const byName = new Map(migrations.map((m) => [m.name, m]));
  const bySecond = new Map<number, Migration[]>();
  for (const m of migrations) {
    if (m.millis === null) continue;
    bySecond.set(m.millis, [...(bySecond.get(m.millis) ?? []), m]);
  }
  let hashes: Map<string, Migration> | null = null;
  const byHash = () =>
    (hashes ??= new Map(migrations.map((m) => [hashOf(m), m] as const)));

  const applied = new Map<string, TrackingRow[]>();
  const orphans: TrackingRow[] = [];

  for (const row of rows) {
    let match: Migration | undefined;
    if (row.name !== null) {
      match = byName.get(row.name);
    } else {
      const second =
        row.created_at === null ? NaN : Math.floor(Number(row.created_at) / 1000) * 1000;
      const candidates = bySecond.get(second) ?? [];
      match =
        candidates.length === 1
          ? candidates[0]
          : candidates.length > 1
            ? candidates.find((c) => hashOf(c) === row.hash)
            : byHash().get(row.hash);
    }

    if (match) applied.set(match.name, [...(applied.get(match.name) ?? []), row]);
    else orphans.push(row);
  }
  return { applied, orphans };
}

export function hashOf(m: Migration): string {
  return crypto.createHash("sha256").update(fs.readFileSync(m.sqlPath, "utf-8")).digest("hex");
}

/** Create the tracking table the way drizzle-kit 1.0 does, if it is missing. */
export async function ensureTracking(db: Queryable): Promise<Tracking> {
  await db.query(`CREATE SCHEMA IF NOT EXISTS "${MIGRATIONS_SCHEMA}"`);
  await db.query(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
    id SERIAL PRIMARY KEY,
    hash text NOT NULL,
    created_at bigint,
    name text,
    applied_at timestamp with time zone DEFAULT now()
  )`);
  return (await readTracking(db))!;
}

/** Record a migration as applied, in the shape the table already has. */
export async function recordApplied(
  db: Queryable,
  tracking: Tracking,
  m: Migration,
): Promise<void> {
  if (tracking.hasName) {
    await db.query(
      `INSERT INTO ${MIGRATIONS_TABLE} (hash, created_at, name) VALUES ($1, $2, $3)`,
      [hashOf(m), m.millis, m.name],
    );
  } else {
    await db.query(`INSERT INTO ${MIGRATIONS_TABLE} (hash, created_at) VALUES ($1, $2)`, [
      hashOf(m),
      m.millis,
    ]);
  }
}

export async function deleteRows(db: Queryable, rows: TrackingRow[]): Promise<void> {
  await db.query(`DELETE FROM ${MIGRATIONS_TABLE} WHERE id = ANY($1::int[])`, [
    rows.map((r) => r.id),
  ]);
}
