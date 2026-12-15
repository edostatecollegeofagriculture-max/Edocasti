# EDOCASTI Production Readiness Assurance

**Status:** implementation baseline and evidence checklist; not a production approval.

## Scope and safety boundary

This change set adds fail-closed production configuration checks, hardened HTTP defaults, and a repeatable configuration test. It does not access a database, execute SQL, perform a backup/restore, provision Render, or claim security/UAT sign-off.

## Required production configuration

Configure these values in the Render dashboard (never commit secrets):

| Variable | Required value |
|---|---|
| NODE_ENV | production |
| DATABASE_URL | approved production PostgreSQL connection string |
| EDOCASTI_USE_POSTGRES_STATE | true |
| EDOCASTI_EXPECTED_DATABASE_NAME | exact approved database name |
| JWT_SECRET | random secret, at least 32 characters |
| CORS_ORIGIN | comma-separated HTTPS origins, no paths |
| FEE_MANAGEMENT_ENABLED | false until separately approved |
| EDOCASTI_ALLOW_STARTUP_MIGRATIONS | true only after backup, migration review and explicit release approval |

The application now rejects production startup when these are missing/invalid. PostgreSQL identity verification remains enforced by `server/neon.ts`. Production JWT startup no longer falls back to an ephemeral secret.

## Code review findings from the current baseline

- PostgreSQL state writes use a singleton revision compare-and-swap (`WHERE revision = expectedRevision`) and refuse conflicts. The queue is process-local; this is not a multi-writer coordination mechanism. A second application instance can cause a revision conflict, which should fail closed rather than silently overwrite.
- PostgreSQL mode initializes from the durable JSONB state row and refuses an empty state table. It does not import local JSON as production truth.
- Startup migration runner supports a dry-run flag and has an allowlist of 001–005, 011 and 012. Migrations 006–010 are explicitly deferred by the runner. The allowlist is not proof that any particular production database has applied them.
- Migration 001 creates fee catalog, schedules, obligations, payments and allocations with uniqueness and consistency constraints.
- Migration 002 creates fee audit records and immutability triggers.
- Migration 003 adds and backfills schedule amount snapshots; it can fail if any row cannot be linked to a catalog amount.
- Migration 004 creates an admission activation retry ledger.
- Migration 005 constrains payment allocation scope.
- Migration 011 creates the durable application-state JSONB envelope.
- Migration 012 adds nullable fee codes and unique code indexing; it also conditionally adds legacy invoice snapshot columns.
- Payment/acceptance settlement service entry points inspected in the current source throw 503 before their legacy mock settlement code. Keep fee management disabled until payment provider, reconciliation, refund, and audit controls are approved.

## Evidence still required (do not mark PASS from code inspection alone)

| ID | Evidence / owner | Status |
|---|---|---|
| B1 | Disposable wrong-database identity rejection test | PASS - local PostgreSQL 18 identity mismatch; read-only query; rejected client released |
| B2 | Staging write, process restart, read-back evidence | PASS - isolated GitHub Actions PostgreSQL 16 integration; synthetic state only |
| B3 | Production boot without DATABASE_URL must fail before listening or JSON fallback | PASS - local production bundle rejection; Render runtime not exercised |
| B4 | Two concurrent writers and revision-conflict evidence | PASS - one writer commits, stale writer rejected; losing process fails closed on reads and writes |
| B5 | Rollback evidence | PASS - disposable PostgreSQL 18 test; forced transaction failure left zero of nine target tables |
| B6 | Repeat-run evidence | PASS WITH SCOPE LIMITATION - second application succeeded; nine tables, five FKs and fourteen indexes remained; full schema-definition diff not captured |
| B7 | Migration-by-migration SQL source review | REVIEW COMPLETED - DBA/institutional approval pending; runner race, backfill validation, checksum recovery and migration-specific findings recorded |
| B8 | Confirm applied/deferred status from target database | Pending; 006–010 are deferred by current allowlist |
| B9 | Restore backup to isolated fresh database and boot | PASS - isolated PostgreSQL 18 recovery test; synthetic data only |
| C1–C8 | Written suspension exception, owner, review/expiry date and audit treatment | Pending institutional decision |
| D1–D9 | Security and functional test evidence | PARTIAL SOURCE-LEVEL CONTROLS IMPLEMENTED — D1–D3; independent endpoint/penetration testing remains pending |
| E1–E8 | Representative workflow UAT and institutional sign-off | Pending institutional participation |
| F1–F10 | Render config, HTTPS, backups, monitoring, restart, rollback, production build and UAT evidence | Pending operations sign-off |

## Financial suspension policy record (approval required)

- State: online payment settlement disabled by application guard; Render default remains `FEE_MANAGEMENT_ENABLED=false`.
- Named policy owner: **UNASSIGNED — institution must designate**.
- Effective date: **to be recorded by institution**.
- Review/expiry date: **UNASSIGNED — institution must approve**.
- Student-facing explanation: application settlement endpoints return HTTP 503 with a clear message that no payment has been recorded. Confirm the frontend displays this message and provides an approved alternative payment/contact instruction before UAT.
- C1–C8 audit treatment: mark payment-provider-dependent checks **N/A only while suspension is formally approved and active**; retain all applicable controls for historical payment data, access, audit, reconciliation and reporting. Record the approving authority and date.

## Test commands for local pull

```powershell
npm ci
npm run test:production-readiness
npm run lint
npm run build
```

Run the full existing test suite as well. These commands do not require a production database. Database tests must use disposable, isolated databases only.

## Release gates

Do not enable startup migrations or deploy to production until the approved database name, backup/restore evidence, migration sign-off, environment values, security test report, UAT sign-off, and rollback owner/runbook are recorded. The pull request is intentionally a draft for local verification and review.


## B2 persistence architecture review — 2026-12-14

GitHub code review of the PostgreSQL durable-state path identified and addressed these startup/readiness safeguards:

- Startup no longer writes automatic reconciliation changes to the durable PostgreSQL state row. If reconciliation would alter loaded state, initialization fails closed and requires a separately reviewed maintenance operation.
- PostgreSQL TLS certificate verification is enabled with `rejectUnauthorized: true`.
- The health endpoint now reports PostgreSQL-backed service readiness only when the database connection is available and the persistent store has completed initialization. Read-only inspection is reported distinctly.
- The application exposes persistent-store readiness for health reporting.

Evidence boundary:
- These are code-level safeguards, not proof of persistence across process restart.
- No application was started and no Neon application tables were queried or changed for this review.
- Restart/read-back, interruption recovery, and multi-instance concurrency tests remain pending and must use a disposable database.
- A reconciliation-required startup now intentionally stops; operators must not bypass this by editing durable state manually.


## B3 production JSON-fallback startup guard — 2026-12-14

A further startup-order review found that the database singleton was constructed during module import, before the production validator in `server.ts` ran. That ordering could allow local JSON loading or seed-file creation before invalid production configuration was rejected.

Correction:
- `DatabaseEngine` now calls `validateProductionEnvironment()` at the beginning of its constructor, before `loadDatabase()` and before any local JSON directory/file operation.
- Production configuration therefore must pass the required PostgreSQL URL, PostgreSQL-state mode, expected database identity, JWT, CORS and financial-control checks before the singleton can initialize.
- The existing PostgreSQL-mode branch still avoids reading local JSON and only supplies an in-memory seed-shaped placeholder until the verified durable PostgreSQL state is loaded; it does not persist that placeholder.
- Production-readiness tests now explicitly cover disabled PostgreSQL state, read-only inspection mode, and an empty database URL.
- Read-only inspection mode now permits the health endpoint while continuing to block other API routes; health reports `NOT_READY` during inspection so a load balancer cannot treat the inspection-only process as service-ready.

Evidence boundary:
- This is a code-level startup-order correction. Runtime boot rejection evidence is still pending.
- No application was started and no database was accessed or modified for this change.
- The pull request remains draft and must not be merged or deployed until all applicable release gates are satisfied.

## B9 isolated PostgreSQL recovery evidence - 2026-12-15

**Result: PASS - isolated synthetic-data backup and restore test.**

The B9 recovery harness was executed against two dedicated disposable PostgreSQL 18 databases on local port 5433:

- Source: `edocasti_recovery_source`
- Restore target: `edocasti_recovery_restore`
- PostgreSQL utilities: `pg_dump 18.6` and `pg_restore 18.6`

Verified results:

- Both databases were confirmed empty before the test.
- The seven currently allowlisted migrations (001–005, 011 and 012) were applied to the disposable source database.
- Synthetic application state was committed at revision 2.
- A custom-format backup was created (34,508 bytes).
- The backup was restored into the separate recovery database.
- The restored migration ledger, checksums, synthetic state markers and revision were verified.
- A separate application process successfully initialized and read the restored durable state.
- The backup SHA256 was independently recomputed and matched the evidence manifest.

Backup SHA256:

`cf8e0ee16a6e54b87e93e9be547922c0bed381fa1a809807e6fae3db16aaf999`

Local evidence directory:

`B9-RECOVERY-EVIDENCE/20261215-072252/`

**Evidence boundary:** This test used synthetic data in two disposable local databases. It does not establish recovery of institutional or production data, production backup scheduling, off-site backup retention, recovery-time objectives, or a production disaster-recovery exercise. Those operational controls remain subject to separate verification and approval.

The binary backup is retained locally and is not intended for Git commits.


## B3 local production bundle runtime rejection evidence — 2026-12-15

**Result: PASS — local production bundle rejected invalid production configuration before listening or creating local JSON data.**

The test was run from a temporary detached Git worktree at commit `43df9cf250df63d883e60ae296da7cc058f652b7` on branch `safety/production-readiness-guards`. The original staging worktree was not modified.

Verified sequence and results:

- Installed the committed dependency set with development dependencies enabled; TypeScript 7.0.2 was present.
- `npm run test:production-readiness` passed.
- `npm run lint` passed (`tsc --noEmit`).
- `npm run build` passed and produced the Vite client build and `server.js` production bundle.
- Started the built bundle as a child process with `NODE_ENV=production`, an empty `DATABASE_URL`, PostgreSQL state disabled, empty expected database name, empty JWT secret and CORS origin, fee management disabled, and startup migrations disabled.
- The child process exited unsuccessfully with the expected `Production configuration rejected` message.
- No server-listening message was emitted.
- The designated forbidden local JSON data directory was not created.
- No database credentials were supplied; no database connection or migration was performed.
- The temporary detached worktree was removed successfully. The original Git status retained only the two previously identified untracked evidence files: the B9 binary backup and `phase-b-b1.log.err`.

Execution environment reported by the operator: Windows, Node.js 24.18.0, npm 11.16.0, TypeScript 7.0.2, Vite 8.4.0. The production build emitted a non-fatal warning that some client chunks exceed 500 kB after minification; this remains a frontend performance follow-up.

**Evidence boundary:** This verifies the locally built production bundle at the recorded commit. It does not constitute a boot test on Render, a deployment, a production database test, or approval to enable migrations or deploy. Render-specific startup behavior remains unverified and must be checked separately in the deployment environment without connecting to institutional data.

The machine-readable test record is `B3-STARTUP-EVIDENCE/20261215/b3-startup-manifest.json`.


## B1 disposable PostgreSQL identity rejection evidence - 2026-12-15

**Result: PASS - the application rejected a deliberately mismatched database identity and released the rejected client.**

The focused test exercised the real `getPgClient()` identity-verification path against the existing disposable local PostgreSQL 18 database:

- Host and port: `127.0.0.1:5433`
- Actual database: `edocasti_recovery_source`
- Database role: `edocasti_app`
- Deliberately incorrect expected database name: `edocasti_recovery_source_B1_MISMATCH`
- Exactly one query was issued: `SELECT current_database() AS database_name`.
- The application raised the expected PostgreSQL identity mismatch error, identifying both the expected and actual database names.
- The rejected client was released exactly once.

**Safety boundary:** No application data or schema was changed, no migration was run, and the separate restore database was not accessed. No production/Neon database or institutional data was accessed. This focused test does not establish production connectivity, full application startup, or institutional database readiness.

Machine-readable evidence: `B1-IDENTITY-EVIDENCE/20261215/b1-identity-manifest.json`.

The test was executed locally from commit `43df9cf250df63d883e60ae296da7cc058f652b7`; the evidence records the operator-provided PowerShell output.


## B2 isolated durable-state write and restart evidence - 2026-12-15

**Result: PASS - synthetic durable state was committed and read back by a separate application process after restart.**

Evidence was produced by GitHub Actions run [#20 - Isolated PostgreSQL state-store integration](https://github.com/edostatecollegeofagriculture-max/Edocasti/actions/runs/49483528417), job `postgres-state-store`, against its ephemeral PostgreSQL 16 service database `edocasti_test`. The tested code commit was `d92a0d8d0b87f356072954911526d27e761c8d42`.

Verified results from the job log:

- The test required a fresh disposable database and applied the seven allowlisted migrations.
- A second migration-runner invocation completed without changing the migration ledger.
- Synthetic durable application state was inserted, loaded by the application and updated with the marker `restart-persistence-ok`.
- The durable update completed and the state revision advanced to 2.
- A separate Node.js application process restarted and successfully read the committed marker.
- Two independent writer processes then produced exactly one successful commit and one revision conflict; the resulting revision was 3.
- The winning concurrent value survived another separate-process restart.
- An empty durable-state table was refused rather than silently initialized from generated seed data.
- The workflow completed successfully and its ephemeral PostgreSQL service container was cleaned up.

Machine-readable evidence: `B2-PERSISTENCE-EVIDENCE/20261215/b2-persistence-manifest.json`.

**Evidence boundary:** This is automated integration evidence using synthetic state in an ephemeral GitHub Actions PostgreSQL 16 service. It is not a write/restart exercise against a Render staging database, does not establish recovery of institutional data, and does not prove production operational recovery controls. The existing local B9 recovery databases were not used or modified.


## B4 concurrent-writer and revision-conflict review - 2026-12-15

**Result: PASS.** The database-level optimistic concurrency control is supported by source review and successful isolated integration evidence. The previously identified losing-process in-memory read-consistency finding has been remediated and covered by a passing regression test.

### Verified database-level control

The reviewed `server/db.ts` implementation updates the singleton state row only when its current revision equals the writer's expected revision:

```sql
UPDATE ecasti_application_state
   SET state = $1::jsonb,
       revision = revision + 1,
       updated_at = NOW()
 WHERE singleton_id = 1
   AND revision = $2
 RETURNING revision
```

A successful update must return exactly one row and the next revision must equal the expected revision plus one. A stale writer receives a revision-conflict error; the database row is not overwritten by that writer. The client is released in a `finally` block. The write queue records persistence failures and `flushPendingWrites()` reports them.

The integration test starts two independent processes, waits until both have loaded the same revision, then releases both writers. CI verified exactly one successful commit, one revision conflict, resulting database revision 3, and read-back of the winning value after another process restart.

Corroborating CI: [Run #24 - Isolated PostgreSQL state-store integration](https://github.com/edostatecollegeofagriculture-max/Edocasti/actions/runs/49485509856).

### Follow-up finding B4-F1 — losing-process in-memory state

The review found that a process whose write loses the revision race retains its already-mutated `this.state` object. The failure is recorded in `postgresWriteError`, and later writes/flushes fail, but the reviewed code does not restore the last committed snapshot, make `getState()` unavailable, or mark the persistent store unready. Since `getState()` still returns the in-memory object, that process may serve reads from a snapshot that was never committed.

The updated CI test verifies that after a durable write conflict the losing process reports itself unready, refuses `getState()` reads, and refuses subsequent writes. The process must be restarted after the persistence failure is investigated. This closes the identified B4-F1 read-exposure gap.

Machine-readable review: `B4-CONCURRENCY-REVIEW-EVIDENCE/20261215/b4-concurrency-review.json`.

**Review boundary:** This was a read-only source and CI-log review. No application code, database, migration, production/Neon resource, or deployment was modified or accessed.


### B4-F1 remediation implementation and validation - 2026-12-15

The losing-process read-consistency finding has been addressed in source and the regression test has passed in GitHub Actions.

- After a queued PostgreSQL persistence failure, the process now marks the durable store unready.
- `getState()` refuses to expose state while the PostgreSQL store is unready or has a recorded write failure.
- `flushPendingWrites()` checks and reports the recorded persistence failure before the generic uninitialized/unavailable state.
- The concurrent-writer integration test now verifies that the losing process reports the conflict, reports itself unready, refuses state reads, and refuses subsequent writes.

Source commits:
- `fea5bce685e573dae16f2119a3a8fac16a5dae2c` — fail closed after durable state write failure.
- `61893ce22d871481c4c00e41475f90d3241124d6` — regression test for blocked state reads/writes after conflict.

Validation:
- Production-readiness workflow on the updated head: PASS, [run](https://github.com/edostatecollegeofagriculture-max/Edocasti/actions/runs/49486340646).
- Isolated PostgreSQL concurrency integration workflow: PASS, [run #36](https://github.com/edostatecollegeofagriculture-max/Edocasti/actions/runs/49486340615). The log confirms state reads and subsequent writes were blocked in the losing process, alongside the one-commit/one-conflict outcome, restart read-back, TypeScript validation, production build, and cleanup.

No production, Neon, local B9, or institutional database was accessed. CI used only its ephemeral PostgreSQL 16 service database and synthetic fixtures. No deployment or merge occurred.


## B5/B6 Migration 010 disposable rollback and repeat-application evidence - 2026-12-15

**B5 rollback: PASS. B6 repeat application: PASS WITH SCOPE LIMITATION.**

The repository contains a prior disposable PostgreSQL test result record for three local databases on `127.0.0.1:5433`:

- Fresh/repeat: `ecasti_mig010_fresh_20261214221130`
- Rollback: `ecasti_mig010_rollback_20261214221130`
- Constraint mismatch: `ecasti_mig010_mismatch_20261214221130`

The machine-readable result file reports:
- Fresh application and repeat application: PASS.
- Nine target tables, five foreign keys and fourteen indexes.
- Mismatched-constraint rejection: PASS.
- Transaction rollback: PASS.
- Original local database untouched; staging database untouched; source JSON unchanged; disposable databases retained and not automatically dropped.

### B5 — rollback

The reviewed PowerShell harness applies the Migration 010 rerun-safe review draft in a disposable database, substitutes a controlled `SELECT 1 / 0` failure before the transaction's COMMIT, requires the SQL command to fail, and then verifies that none of the nine target tables remain. The recorded result is `rollbackTest: PASS`.

### B6 — repeat application

The harness applies the same review draft twice to the fresh disposable database. Both applications must complete. After each run, it verifies nine target tables, five named foreign keys with `ON DELETE RESTRICT`, and fourteen indexes.

**Scope limitation:** the harness verifies object counts after the second run; it does not compare a complete before/after schema-definition inventory. The test plan proposed that stronger comparison, but the executed harness does not implement it. The B6 result is therefore qualified and should not be interpreted as a complete proof that every column, default, constraint, and index definition remained identical.

### Evidence and safety boundary

- Result summary: `EDOCASTI_Migration_010_Disposable_Test_Results.json`.
- Test plan: `EDOCASTI_Migration_010_Disposable_Test_Plan.md`.
- Executed harness: `scripts/run-migration-010-disposable-tests.ps1`.
- Tested SQL: `database/migrations/010_core_entities_and_legacy_finance_RERUN_SAFE_REVIEW.sql`.
- No raw console log was present in the reviewed repository evidence; the JSON summary and reproducible harness are retained as evidence.
- These tests exercised the Migration 010 review draft, not the current startup migration runner. Migrations 006–010 remain deferred in `server/services/migrations.ts`.
- This was prior disposable-database evidence, not a new execution in this review. No database was accessed, created, modified, or migrated during this review. No Neon/production database or institutional data was accessed.

Machine-readable evidence: `B5-B6-MIGRATION-010-EVIDENCE/20261215/b5-b6-migration-010-manifest.json`.


## B7 migration-by-migration SQL source review — 2026-12-15

**B7 source review: COMPLETED. B7 DBA/institutional approval: PENDING.**

A read-only source review covered the migration runner and SQL migrations 001–012, including the Migration 010 original and separate rerun-safe review draft. The review record is:

`B7-MIGRATION-SQL-REVIEW-EVIDENCE/20261215/b7-migration-by-migration-review.md`.

Key cross-cutting findings:
- The migration runner has no evident cross-process migration lock; concurrent application startup can race while reading and applying pending migrations.
- Existing-schema backfill evidence for migrations 001–005 and 012 checks only selected table/column presence rather than full structural equivalence.
- The checksum-mismatch error text suggests manually deleting a ledger row, which could cause a non-idempotent migration to run again.
- Ledger bootstrap/backfill interruption recovery and transaction-wrapper parsing require additional tests.

Migration-specific findings include transactional payment-allocation invariants for 001; privileged-role controls for append-only audit logs in 002; lock/duration planning for 003; retry/timestamp semantics for 004; nullable scope validation for 005; authorization/concurrency review for deferred academic migrations 006–008; a results freshness-view gap and per-attempt event concurrency concern in 009; outstanding institutional handover approvals for 010; a possible JSON object-shape constraint for 011; and fee-code/invoice identity governance for 012.

**Release boundary:** migrations 006–010 remain deferred and must not be added to the startup allowlist based on this review. The current allowlist remains unchanged. No database was connected, no SQL was executed, no application was started, and no production/Neon/Render or institutional resource was accessed. This review is not a signed DBA approval or execution authorization.


## D1–D3 API security source controls — 2026-12-15

The following source-level controls have been added to the draft branch:

- **D1 — finance mutation integrity:** invoice settlement fields are server-controlled; payment history is protected from ordinary deletion; invoices with payment history cannot have their amount, student or session altered. Regression command: `npm run test:finance-mutation-guard`.
- **D2 — public settings data minimization:** public and non-administrator settings responses use an explicit allowlist; full settings are limited to `SUPER_ADMIN` and `INSTITUTION_ADMIN`. Regression command: `npm run test:public-api-guard`.
- **D3 — public endpoint abuse resistance:** process-local request limits cover login, password reset, applicant registration, admissions submission and guest document uploads. Regression command: `npm run test:public-request-rate-limit`.

**Validation boundary:** these are source-level controls and database-free tests. Latest branch CI verification is pending at the time of this update. The in-process limiter is not distributed and must be supplemented by hosting-edge or shared-store rate limiting in production. D4–D9, independent security testing, MySQL/SQLite compatibility, payment-provider verification and institutional UAT remain outstanding.

No production or institutional database was accessed for these changes. No application was started, no migration was executed, no merge occurred and no deployment was performed.


## SQLite and MySQL state-store adapter integration — 2026-12-15

The main database engine now selects SQLite for local development by default and MySQL for production. JSON remains available only when explicitly selected or for legacy tests that set a test data file. The PostgreSQL path remains available for historical isolated assurance tests, but MySQL production configuration rejects PostgreSQL state mode and automatic startup migrations.

The MySQL runtime refuses to start if the approved database identity is missing, the state table is absent/empty, or loaded state requires automatic reconciliation. It does not seed or import production data. SQLite may initialize a local database with generated synthetic seed data only.

The MySQL state-table DDL is in `database/mysql/001_application_state.sql`. It creates the table only; a separately reviewed export/import process is still required to move approved application data into the production database.

**Validation boundary:** this adapter integration commit requires fresh CI validation. PostgreSQL-specific fee services remain disabled by the production fee flag and have not yet been ported to MySQL. No TelaHosting or institutional database was accessed or migrated.
