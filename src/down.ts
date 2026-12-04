import { randomUUID } from "crypto";
import * as fs from "fs";

import { MigrationsError, readJSON, type Migration } from "./migrations";

// Shapes of the drizzle-kit 1.0 snapshot files (<out>/<migration>/snapshot.json,
// version 10). The first migration's snapshot is a full state ("base"); every
// later one holds only the changes of its own migration ("diff"). Only the
// fields drizzle-down reads are modelled.

export const ORIGIN_ID = "00000000-0000-0000-0000-000000000000";

export interface Delta {
  op: string;
  /** `<entityType>\0<JSON identity tuple>`, e.g. `columns\0["public","users","email"]`. */
  key?: string;
  set?: Record<string, unknown>;
}

export interface SnapshotFile {
  type: "base" | "diff";
  version: string;
  dialect: string;
  id: string;
  prevIds: string[];
  deltas?: Delta[];
  [field: string]: unknown;
}

/** A full schema state, as drizzle-kit's reconstruct returns it. */
export interface SchemaState {
  version: string;
  dialect: string;
  id: string;
  prevIds: string[];
  ddl: unknown[];
}

type Id = string[];
export type Hint =
  | { type: "rename"; kind: string; from: Id; to: Id }
  | { type: "create"; kind: string; entity: Id }
  | { type: "confirm_data_loss"; kind: string; entity: Id };

interface MissingHint {
  type: "rename_or_create" | "confirm_data_loss";
  kind: string;
  entity: Id;
}

interface KitApi {
  reconstruct(files: Record<string, unknown>, id?: string): Promise<SchemaState>;
  generateMigration(
    prev: SchemaState,
    cur: SchemaState,
    options?: { hints?: Hint[] },
  ): Promise<string[]>;
}

export interface DownResult {
  statements: string[];
  warnings: string[];
}

const KIT_API = "drizzle-kit/api-postgres";
let kit: Promise<KitApi> | undefined;

/**
 * drizzle-kit's programmatic API. drizzle-kit is ESM and a peer dependency,
 * so it is imported lazily: only generate needs it.
 */
export function loadKit(): Promise<KitApi> {
  // A plain string, so tsc does not type the import against whichever
  // drizzle-kit happens to be installed; module "node16" keeps it a real
  // import() in the CommonJS output.
  const specifier: string = KIT_API;
  return (kit ??= import(specifier).then(
    (mod: Partial<KitApi>) => {
      if (typeof mod.reconstruct !== "function" || typeof mod.generateMigration !== "function") {
        throw new MigrationsError(
          "The installed drizzle-kit is too old: drizzle-down needs drizzle-kit 1.0.0-rc.6 or newer.",
        );
      }
      return mod as KitApi;
    },
    (err: unknown) => {
      throw new MigrationsError(
        `Could not load ${KIT_API}: drizzle-down needs drizzle-kit 1.0.0-rc.6 or newer installed in this project.\n(${(err as Error).message})`,
      );
    },
  ));
}

/** Every snapshot.json, keyed by migration folder name, the input reconstruct expects. */
export function loadSnapshots(migrations: Migration[]): Record<string, SnapshotFile> {
  const files: Record<string, SnapshotFile> = {};
  for (const m of migrations) {
    if (fs.existsSync(m.snapshotPath)) files[m.name] = readJSON<SnapshotFile>(m.snapshotPath);
  }
  return files;
}

// Hint kinds by snapshot entity type, for the entities drizzle-kit can rename.
const HINT_KIND: Record<string, string> = {
  schemas: "schema",
  roles: "role",
  tables: "table",
  enums: "enum",
  sequences: "sequence",
  views: "view",
  columns: "column",
  policies: "policy",
  checks: "check",
  indexes: "index",
  uniques: "unique",
  pks: "primary_key",
  fks: "foreign key",
};

/**
 * A rename is recorded in the snapshot, but a diff of two states cannot tell
 * it from a drop plus a create. Turn each rename delta of the migration into
 * the hint that renames it back.
 */
export function reverseRenameHints(snapshot: SnapshotFile): Hint[] {
  const hints: Hint[] = [];
  for (const delta of snapshot.deltas ?? []) {
    if (delta.op !== "rename" || !delta.key || !delta.set) continue;
    const sep = delta.key.indexOf("\u0000");
    const kind = HINT_KIND[delta.key.slice(0, sep)];
    if (!kind) continue;

    const before = JSON.parse(delta.key.slice(sep + 1)) as Id;
    const fields =
      before.length === 1 ? ["name"] : before.length === 2 ? ["schema", "name"] : ["schema", "table", "name"];
    const after = before.map((v, i) => {
      const changed = delta.set![fields[i]];
      return typeof changed === "string" ? changed : v;
    });
    hints.push({ type: "rename", kind, from: after, to: before });
  }
  return hints;
}

/** The schema as it was before `snapshot`'s migration: its parent, or all its parents merged. */
async function stateBefore(
  api: KitApi,
  files: Record<string, SnapshotFile>,
  snapshot: SnapshotFile,
): Promise<SchemaState> {
  const parents = snapshot.prevIds.filter((id) => id !== ORIGIN_ID);
  if (parents.length === 0) {
    return { version: "10", dialect: "postgres", id: ORIGIN_ID, prevIds: [], ddl: [] };
  }
  if (parents.length === 1) return api.reconstruct(files, parents[0]);

  // A migration generated after two branches met has several parents. The
  // public API reconstructs one snapshot at a time, so give it an empty
  // migration with the same parents: its state is the parents combined.
  const id = randomUUID();
  return api.reconstruct(
    {
      ...files,
      "99999999999999_drizzle_down_parents": {
        type: "diff",
        version: snapshot.version,
        dialect: snapshot.dialect,
        id,
        prevIds: parents,
        footprints: [],
        deltas: [],
      },
    },
    id,
  );
}

/**
 * The SQL that undoes `target`: drizzle-kit's own diff from the schema after
 * the migration back to the schema before it.
 */
export async function generateDown(
  migrations: Migration[],
  target: Migration,
  files: Record<string, SnapshotFile> = loadSnapshots(migrations),
): Promise<DownResult> {
  const snapshot = files[target.name];
  if (!snapshot) throw new MigrationsError(`No snapshot.json in ${target.name}.`);
  if (snapshot.dialect !== "postgres") {
    throw new MigrationsError(`${target.name} is a ${snapshot.dialect} migration. Only PostgreSQL is supported.`);
  }

  const api = await loadKit();
  const current = await api.reconstruct(files, snapshot.id);
  const previous = await stateBefore(api, files, snapshot);

  // Renames come from the snapshot. Any other "rename or create?" question is
  // a create: the forward migration did not rename it, so the way back is not
  // a rename either.
  let hints = reverseRenameHints(snapshot);
  for (let attempt = 0; ; attempt++) {
    try {
      const statements = await api.generateMigration(current, previous, { hints });
      return { statements, warnings: downWarnings(statements) };
    } catch (err) {
      const missing = (err as { missingHints?: MissingHint[] }).missingHints;
      if (!Array.isArray(missing) || attempt >= 2) throw err;
      hints = [
        ...hints,
        ...missing.map((m): Hint =>
          m.type === "rename_or_create"
            ? { type: "create", kind: m.kind, entity: m.entity }
            : { type: "confirm_data_loss", kind: m.kind, entity: m.entity },
        ),
      ];
    }
  }
}

/** What a down migration cannot give back, or may fail on, read from its statements. */
export function downWarnings(statements: string[]): string[] {
  const warnings: string[] = [];
  const dropped = new Set<string>();

  for (const s of statements) {
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^CREATE TABLE (?:IF NOT EXISTS )?((?:"[^"]+"\.)?"[^"]+")/))) {
      warnings.push(`Restores table ${m[1]}. Its rows from before the drop cannot be recovered.`);
    } else if ((m = s.match(/^ALTER TABLE ((?:"[^"]+"\.)?"[^"]+") ADD COLUMN ("[^"]+")/))) {
      warnings.push(`Restores column ${m[2]} on ${m[1]}. Its data from before the drop cannot be recovered.`);
      if (/\bNOT NULL\b/.test(s) && !/\bDEFAULT\b/.test(s)) {
        warnings.push(`Column ${m[2]} on ${m[1]} comes back NOT NULL with no default, so the rollback fails if the table has rows.`);
      }
    } else if ((m = s.match(/^DROP TYPE ((?:"[^"]+"\.)?"[^"]+")/))) {
      dropped.add(m[1]);
    } else if ((m = s.match(/^CREATE TYPE ((?:"[^"]+"\.)?"[^"]+") AS ENUM/)) && dropped.has(m[1])) {
      warnings.push(`Recreates enum ${m[1]} to remove values. The rollback fails if any row still uses a removed value.`);
    }
  }
  return warnings;
}
