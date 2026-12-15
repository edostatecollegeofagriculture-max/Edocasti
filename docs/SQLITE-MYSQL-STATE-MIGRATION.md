# Controlled SQLite-to-MySQL State Migration

## Purpose

The application can run locally on SQLite and in production on MySQL using the same versioned application-state envelope. The MySQL adapter deliberately refuses to seed or overwrite production state.

This procedure is a controlled data migration. It has **not** been run against TelaHosting or any institutional database.

## 1. Prepare the source snapshot

1. Stop local application writes before taking the export.
2. Confirm the source SQLite file is the approved source of truth. Do not assume an old JSON file or PostgreSQL recovery database is the correct source.
3. Make a separate, verified backup of the source SQLite file.
4. Set:
   - `EDOCASTI_ALLOW_STATE_EXPORT=true`
   - `EDOCASTI_SOURCE_SQLITE_FILE` to the approved SQLite database file
   - `EDOCASTI_STATE_EXPORT_FILE` to a new, protected output path
5. Run `npm run db:export:sqlite-state`.
6. Record the printed SHA-256 checksum and export size. The export destination must not already exist.

The export utility opens the SQLite file read-only, requires an initialized state row, refuses to overwrite an export file and never prints application records.

## 2. Prepare the approved MySQL database

1. Create/select the MySQL database in the approved TelaHosting account.
2. Take and verify a backup of the target database before any schema change.
3. Set `EDOCASTI_EXPECTED_DATABASE_NAME` to the exact database name and `EDOCASTI_EXPECTED_DATABASE_HOST` to the exact approved MySQL host (for TelaHosting's local database this is commonly `localhost`; confirm it in the hosting control panel).
4. Configure `DATABASE_URL` to the MySQL database and set `MYSQL_SSL=true` for remote database connections. A local `localhost` connection may use the host's supported local transport.
5. Review `database/mysql/001_application_state.sql`.
6. Apply that schema manually only after the backup and target identity have been independently checked.

The schema file creates the state table only. It does not seed data or run automatically at application startup.

## 3. Import the initial state

Set all of the following explicitly for the one-time operation:

- `EDOCASTI_ALLOW_INITIAL_STATE_IMPORT=true`
- `EDOCASTI_MYSQL_BACKUP_VERIFIED=true`
- `EDOCASTI_STATE_IMPORT_FILE` to the approved export file
- `EDOCASTI_STATE_IMPORT_SHA256` to the exact checksum printed by the export
- `EDOCASTI_EXPECTED_DATABASE_NAME` to the exact target database name
- `EDOCASTI_EXPECTED_DATABASE_HOST` to the exact target MySQL host
- `DATABASE_URL` and `MYSQL_SSL` for that target

Then run `npm run db:import:mysql-state`.

The import utility verifies the checksum, validates the minimum application-state shape, checks the actual MySQL database identity, and inserts revision 1 only if the singleton row does not already exist. It refuses to overwrite an existing state row. It reads the inserted state back before reporting success.

## 4. Post-import validation

- Keep `FEE_MANAGEMENT_ENABLED=false`.
- Keep `EDOCASTI_ALLOW_STARTUP_MIGRATIONS=false).
- Run the application smoke tests against a non-production copy first.
- Verify user authentication, student records, admissions, document access, settings and audit history.
- Verify backups and restore procedures before considering a production cutover.
- Rotate all application and database credentials before public deployment.

## Safety boundaries

- Do not paste database URLs, passwords, JWT secrets or export contents into chat or source control.
- Do not run the import against a live database until the source, target, backup and checksum have been reviewed.
- The initial import is insert-only. Corrections after import require a separate, reviewed recovery procedure.
- The MySQL state store preserves the current application-wide state model. PostgreSQL-specific fee/catalog SQL is not yet ported; fee management and online settlement remain disabled.
