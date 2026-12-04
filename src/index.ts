// Programmatic API. Every CLI command is callable from code, so a project can
// wire rollback into its own tooling instead of shelling out.
export { generate } from "./commands/generate";
export { status } from "./commands/status";
export { rollback } from "./commands/rollback";
export { repair } from "./commands/repair";

export {
  generateDown,
  loadSnapshots,
  type DownResult,
  type SchemaState,
  type SnapshotFile,
} from "./down";
export { resolveDrizzleDir, createPool } from "./config";
export {
  readMigrations,
  findMigration,
  BREAKPOINT,
  MigrationsError,
  type Migration,
} from "./migrations";
export { readTracking, matchTracking, type Tracking, type TrackingRow } from "./tracking";
