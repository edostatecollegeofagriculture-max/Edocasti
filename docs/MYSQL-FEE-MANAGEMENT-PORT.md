# MySQL fee-management port — implementation boundary

## Status

The fee subsystem is being ported incrementally. The MySQL-native repository now handles fee catalogue list/create/update/designation/document-fee resolution/delete and the programme fee-schedule lifecycle (list/read/create, item add/update/remove, clone, publish/unpublish, activate/deactivate). These operations use verified host/database identity, TLS for remote hosts, InnoDB transactions, row locks, bounded deadlock retries, and transactional audit entries. Student fee reads, admission/new-session obligation generation, payment recording/allocation/history and idempotency are now implemented in the MySQL repository. The admission activation ledger and retry workflow are now implemented in MySQL using a database-scoped named lock, row-locked ledger transitions, idempotent completion, and retryable failure records. Online payment-provider settlement is not implemented; only the Bursary manual-evidence recording path has a MySQL transaction implementation. The feature remains disabled in production.

`database/mysql/002_fee_management_schema.sql` is a proposed MySQL 8.0.16+ schema translation of PostgreSQL migrations 001–005 and 012. It is a review artifact only:

- It is not in the startup migration allowlist.
- It has been executed only against disposable MySQL 8 CI schemas created and dropped by GitHub Actions; it has not been applied to any user, staging, TelaHosting, or institutional database.
- It does not imply that fee management is ready or that the existing fee data has been migrated.
- It must be reviewed against the exact MySQL version and hosting privileges before a disposable-database rehearsal.
- Do not apply it to TelaHosting or an institutional database without a verified backup and explicit approval.

## Current schema fingerprints

The read-only `npm run db:fingerprint:mysql-schemas` command was executed in GitHub Actions against the reviewed schema files at commit `04faac909fbda3ae609966daa0f668d4df7194c2`. It did not connect to a database or execute DDL.

| Schema file | Bytes | SHA-256 |
|---|---:|---|
| `database/mysql/001_application_state.sql` | 781 | `a140e1eb3c0d2639145f975e860192a662e7d9df2666f15cc95cc6415c86a533` |
| `database/mysql/002_fee_management_schema.sql` | 10,429 | `a51915d7d985ca590052014480dbf09cbde3900ef4ab93c91647456e524683fd` |

Re-run the command against the exact approved commit immediately before any DDL rehearsal or deployment change. Any mismatch requires review and re-approval. These hashes identify the current files; they are not evidence that a production migration has occurred.

## Translation decisions

- All tables use InnoDB and internal foreign keys use restrictive deletes.
- Monetary values use `DECIMAL(12,2)`.
- JSONB audit details become MySQL JSON with an object-type check.
- PostgreSQL partial unique indexes are represented with generated nullable guard columns:
  - one active programme/session/level schedule;
  - one-time fee uniqueness per student and catalogue item.
- The document fee code is nullable and unique, preserving ordinary catalogue rows.
- Payment idempotency, receipt uniqueness, allocation scope and cross-table obligation/catalogue identity are retained.
- Audit UPDATE/DELETE triggers reject ordinary mutation. The runtime database account must additionally be denied UPDATE, DELETE, DDL and administrative privileges on the audit table; MySQL TRUNCATE is a privilege-controlled DDL operation and is not blocked by row triggers.

## Remaining work before enabling the subsystem

1. Extend failure-injection and concurrency testing for admission activation, including lock timeout, process interruption between obligation generation and ledger completion, and recovery after a process restart.
2. Expand tests for concurrent schedule activation, cross-process state-store writes, transaction rollback, receipt collisions, cross-session one-time obligations and read-back after repository/pool restart.
3. Run `npm run db:fingerprint:mysql-schemas` against the exact reviewed commit before any controlled deployment rehearsal. Record both SHA-256 values in the approval evidence and compare them again immediately before DDL execution. This command is read-only and does not connect to a database. Startup migrations remain disabled.
4. Rehearse the application-state import and fee-schema DDL separately on a disposable database matching the hosting provider's exact MySQL version and privilege model. The state export does not include a separate PostgreSQL fee-table dataset; if such records exist, design and reconcile a distinct migration for them.
5. Reconcile source and target records, fee definitions, student obligations, payment totals, allocation totals and audit history. Require an independently verified backup and rollback procedure.
6. Complete independent financial-control review, institutional UAT and written approval before reconsidering `FEE_MANAGEMENT_ENABLED=false`.
7. Select the institution-approved online payment provider and implement server-to-server verification, signed callback validation, amount/currency/student/invoice/reference matching, idempotency and replay protection. Keep all online settlement routes fail-closed until the complete test suite passes.

Until these steps are complete, `FEE_MANAGEMENT_ENABLED=false` remains mandatory and online payment settlement remains unavailable.
