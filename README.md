# drizzle-down

Down migrations, rollback, status and repair for [Drizzle ORM](https://orm.drizzle.team) on PostgreSQL.

drizzle-kit generates forward migrations and applies them. It does not generate
down migrations, it cannot roll back, and it has no way to tell you what is
actually applied. This fills those four gaps using drizzle-kit's own snapshot
files and its own schema differ, so there is nothing new to keep in sync.

Requires drizzle-kit 1.0 (`1.0.0-rc.6` or newer). For drizzle-kit 0.x, use
`drizzle-down@0.1`.

```sh
npm i -D drizzle-down
```

## Commands

```sh
drizzle-down generate    # write down.sql for every migration missing one
drizzle-down status      # applied, pending and orphan migrations
drizzle-down rollback    # run down migrations against the database
drizzle-down repair      # fix the tracking table without running migration SQL
```

`status`, `rollback` and `repair` need `DATABASE_URL`. `generate` only reads files.

The migration directory is found from `--dir <path>`, or `DRIZZLE_DIR`, or `out`
in your `drizzle.config.ts`, in that order.

Where a command takes a migration, give its position (`0` is the oldest, as
`status` numbers them), its folder name, or a unique prefix of the folder name
such as its timestamp: `3`, `20260821113522_add_teams` and `20260821113522` all
work.

## Adding it to a project

Nothing to copy in. Install it and add the scripts:

```jsonc
// package.json
{
  "scripts": {
    "db:generate-down": "drizzle-down generate",
    "db:status": "drizzle-down status",
    "db:rollback": "drizzle-down rollback",
    "db:repair": "drizzle-down repair"
  }
}
```

It reads `out` from your existing `drizzle.config.ts`, so there is no second
config to keep in sync. If your migrations live somewhere else, pass `--dir` or
set `DRIZZLE_DIR`.

In CI, `drizzle-down status --strict` fails the build while a migration is
still pending.

## generate

Rebuilds the schema before and after each migration from drizzle-kit's
snapshots, and has drizzle-kit's own differ write the SQL from the after state
back to the before state. The result goes into the migration's folder:

```
drizzle/
  20260821113522_add_teams/
    migration.sql    # drizzle-kit
    snapshot.json    # drizzle-kit
    down.sql         # drizzle-down
```

```sh
drizzle-down generate           # every migration that has no down.sql yet
drizzle-down generate --idx 42  # just this one, overwriting an existing file
```

Existing down files are never overwritten without `--idx`, so hand-edits
survive. drizzle-kit ignores the extra file.

Because the SQL comes from drizzle-kit itself, it is ordered and quoted the way
drizzle-kit would write it, and it covers what drizzle-kit covers. Renames are
read from the snapshot and renamed back rather than dropped and recreated.
Migrations generated after two branches met are undone back to both parents.

Some changes cannot be undone, and generate says so rather than pretending:

- Restoring a dropped column or table recreates the structure. The data is gone.
- A restored `NOT NULL` column with no default fails on a table that has rows.
- PostgreSQL cannot remove a value from an enum, so undoing an added value
  recreates the type. That fails while any row still uses the value. Move those
  rows first, or edit the down file.

## status

```sh
drizzle-down status
drizzle-down status --strict   # exit 1 while anything is pending
```

```
Migration status:

  [applied]  [0000] 20260801090000_init
  [applied]  [0001] 20260815142233_add_teams
  [pending]  [0002] 20260821113522_add_invites (no down.sql)

Applied: 2 | Pending: 1 | Orphans: 0
```

An orphan is a row in `drizzle.__drizzle_migrations` that matches no migration
folder, usually a migration from a branch that never merged. On a shared
database that is often legitimate, so orphans stay informational even under
`--strict`.

Use `--strict` in CI or a deploy pipeline so a build fails instead of shipping
code whose migrations were skipped.

## rollback

```sh
drizzle-down rollback                # undo the most recent migration
drizzle-down rollback --steps 3      # undo the last three
drizzle-down rollback --to 41        # undo everything after migration 41
drizzle-down rollback --remove       # also delete the migration folders
drizzle-down rollback --force        # skip the confirmation prompt
```

Each migration is undone inside its own transaction. If a statement fails the
transaction rolls back and the command stops, so the database is never left
half-undone. Migrations containing `DROP TABLE` or `DROP COLUMN` are marked as
destructive in the confirmation list before you agree to anything.

`--remove` deletes the migration folders, for when you want the migration gone
rather than just reverted. It refuses while a migration that stays behind was
generated on top of one being removed, since drizzle-kit could no longer
rebuild its snapshot.

## repair

For when the tracking table and the migrations folder disagree.

```sh
drizzle-down repair --mark-applied 7   # record it as applied without running its SQL
drizzle-down repair --baseline         # record every pending migration as applied
drizzle-down repair --clean-orphans    # delete tracking rows that match no migration
```

`--baseline` is the one you want when adopting Drizzle on a database whose
schema already exists. It creates the tracking table if drizzle-kit has not.

## Programmatic use

Every command is callable from code, for wiring rollback into your own tooling:

```ts
import { generate, status, rollback, repair, readMigrations, findMigration, generateDown } from "drizzle-down";

await rollback("./drizzle", ["--steps", "2", "--force"]);

// or get the down SQL for one migration without writing it
const migrations = readMigrations("./drizzle");
const { statements, warnings } = await generateDown(migrations, findMigration(migrations, "3"));
```

## Compatibility

drizzle-down is an add-on, not a replacement. It requires drizzle-kit and does
nothing without it. It never generates forward migrations and never applies
them: that stays drizzle-kit's job.

```sh
drizzle-kit generate     # forward migration, drizzle-kit
drizzle-down generate    # the matching down.sql
drizzle-kit migrate      # apply, drizzle-kit
drizzle-down status      # verify what landed
drizzle-down rollback    # undo
```

What it needs to be there already:

- drizzle-kit 1.0 (`1.0.0-rc.6` or newer) installed in the project, writing one
  folder per migration (`<out>/<timestamp>_<name>/migration.sql` and
  `snapshot.json`). `generate` loads drizzle-kit's programmatic API
- the `drizzle.__drizzle_migrations` table, which `drizzle-kit migrate` creates.
  Rows are matched by migration name. Rows written by drizzle-kit 0.x, before
  the table had a name column, are matched by timestamp and hash the same way
  drizzle-kit upgrades them
- PostgreSQL. Other dialects are not supported yet
- `pg`, for `status`, `rollback` and `repair`. `generate` only reads files
- Node 20.19 or newer

**Version support:** tested against drizzle-kit `1.0.0-rc.6`. drizzle-kit 0.x is
supported by `drizzle-down@0.1`.

### Upgrading from drizzle-kit 0.x

```sh
npx drizzle-kit up         # converts meta/_journal.json into migration folders
npx drizzle-down generate  # moves your existing <tag>.down.sql files into them
```

`drizzle-kit up` leaves drizzle-down 0.1's `<tag>.down.sql` files where they
were. `generate` moves each one into its migration folder as `down.sql`, hand
edits included, and only writes new ones for migrations that have none. The
database needs nothing: `status`, `rollback` and `repair` read the old tracking
table as it is, and the next `drizzle-kit migrate` upgrades it.

## License

MIT
