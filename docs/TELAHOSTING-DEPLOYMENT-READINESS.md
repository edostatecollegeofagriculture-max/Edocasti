# TelaHosting deployment readiness checklist

## Purpose and release boundary

This document is a preparation checklist, not deployment authorization. It does not authorize a production database migration, state import, fee activation, online payment processing, or cutover. Complete it with the institution's hosting administrator and database owner.

The target architecture is local SQLite for development/testing and MySQL for production. PostgreSQL is not the production runtime adapter. Keep these production settings until separate written approval:

- `EDOCASTI_DATABASE_ADAPTER=mysql`
- `EDOCASTI_ALLOW_STARTUP_MIGRATIONS=false`
- `FEE_MANAGEMENT_ENABLED=false`
- `EDOCASTI_USE_POSTGRES_STATE=false` (or unset)
- Never set `EDOCASTI_READ_ONLY_DATA=true` for a normal production service.

## 1. Confirm hosting capabilities

Obtain confirmation from the actual TelaHosting account before changing anything:

- Node.js version is at least 22.13.0 and supports the built-in `node:sqlite` module used by local tooling.
- The account supports a persistent Node.js application process and the required Passenger/startup-file model.
- MySQL server version is 8.0.16 or newer for the fee schema CHECK constraints and generated-column uniqueness rules.
- Exact MySQL hostname, database name, port, TLS/CA requirements, connection limits, and database user privileges.
- Whether the MySQL service is local to the hosting account; do not assume `localhost` until the control panel confirms it.
- HTTPS is active for the portal and all configured browser origins.
- The application can write only to approved upload/temp directories; source files and build artifacts are not runtime data stores.

Record these values in an institution-controlled deployment record. Do not commit them to GitHub or paste credentials into chat.

## 2. Prepare the application build

From a verified clean clone of the approved PR commit:

1. Confirm the commit SHA and review the PR diff.
2. Use the supported Node.js version.
3. Run `npm ci`.
4. Run `npm run lint`.
5. Run the production-readiness, SQLite, MySQL, fee-schema, fee-repository, fee-routing and payment-fail-closed tests.
6. Run `npm run build`.
7. Confirm the generated `server.js` and `dist/` exist.
8. Do not copy `.env`, SQLite data, state exports, backups, logs or local evidence dumps into the public web root.

## 3. Configure environment variables in the hosting control panel

Set secrets only in the hosting environment manager. Do not place credentials in source code, Git, build logs, screenshots or public files.

Required production configuration:

- `NODE_ENV=production`
- `EDOCASTI_DATABASE_ADAPTER=mysql`
- `DATABASE_URL` — private MySQL connection URL.
- `EDOCASTI_EXPECTED_DATABASE_NAME` — exact approved database name.
- `EDOCASTI_EXPECTED_DATABASE_HOST` — exact approved database hostname.
- `MYSQL_SSL=true` for remote MySQL; use the host's documented TLS configuration.
- `JWT_SECRET` — newly rotated, random secret of at least 32 characters.
- `CORS_ORIGIN` — comma-separated, exact HTTPS origins only.
- `EDOCASTI_ALLOW_STARTUP_MIGRATIONS=false`
- `FEE_MANAGEMENT_ENABLED=false`

Do not set import/export approval flags for ordinary application startup. The one-time state import flags must not remain configured after an approved import.

## 4. Database preparation — separate approval required

Before any DDL or import:

1. Confirm the exact target host and database name independently in the hosting panel.
2. Confirm a verified, restorable target backup and record its timestamp/checksum.
3. Have the database owner review `database/mysql/001_application_state.sql`, `database/mysql/002_fee_management_schema.sql`, `database/mysql/003_paystack_provider_attempts.sql` and `database/mysql/004_document_fee_requests.sql`. Run `npm run db:fingerprint:mysql-schemas` and preserve all four SHA-256 values alongside the approved commit SHA.
4. Confirm the least-privilege runtime account. It must not have database administration, DDL, trigger-management, audit UPDATE/DELETE or broad grant privileges.
5. Re-run the fingerprint command immediately before DDL rehearsal and compare both hashes with the approved evidence. Rehearse DDL and import on a disposable database using the exact MySQL version and hosting-compatible privileges.
6. Compare source/target record counts and application-level reconciliation results. Confirm no unexplained loss, duplicates or identity mismatch.
7. Obtain written approval before applying any schema or importing any institutional state.

The document fee ledger creates one obligation per transcript request and restricts each student to one final-certificate request. Verify both rules during the disposable-database rehearsal. The current state import utility is insert-only and refuses to overwrite an existing singleton state row. It does not migrate PostgreSQL fee-table records into the MySQL fee tables. Do not assume those datasets are included in the SQLite application-state export.

## 5. First deployment smoke checks

After a separately approved deployment, keep fee management disabled and verify:

- `/api/health` reports the MySQL adapter connected and persistent state ready.
- Authentication, role-based access and password-reset controls work.
- Student, admission, programme, document, settings and audit workflows read/write correctly.
- Public settings expose only allowlisted fields.
- Internal/admin APIs reject unauthenticated and unauthorized requests.
- Legacy online payment endpoints remain unavailable.
- No secrets or database details appear in browser assets, responses, logs or error pages.
- Upload limits, backup jobs, restore procedure and graceful restart behavior work under the hosting process manager.

Do not enable fees or accept online payments based only on a successful health check.

## 6. Financial release gate

Before enabling fee management:

- Complete independent review of fee catalogue and schedule rules, including compulsory designated acceptance, transcript and final-certificate fee items.
- Reconcile all imported fee definitions and student obligations against approved source records.
- Test one-time and per-session obligation generation, repeat transcript requests, single final-certificate request enforcement, verified document release, duplicate prevention, reversals/corrections, partial and full manual allocation, concurrent attempts and immutable audit records.
- Confirm evidence-reference review and Bursary authorization procedures.
- Complete institutional UAT and obtain written approval.

Before online payments:

- Select the institution-approved gateway.
- Verify server-to-server transaction verification, callback signature validation, amount/currency/student/obligation/reference matching, idempotency and replay protection across admission, session and document-fee obligations.
- Test invalid signatures, mismatched amounts, duplicate callbacks, timeouts, delayed callbacks and provider outages.
- Keep online settlement fail-closed until all checks pass.

## 7. Cutover and rollback

A cutover requires a named owner, approved maintenance window, source freeze, verified backups, import checksum, reconciliation report, smoke-test evidence and rollback decision point. Keep the old source data untouched until the institution accepts the new system and the retention period is approved.

No cutover, import, live schema change or deployment is authorized by this checklist.
