# MySQL fee-management port — implementation boundary

## Status

The fee subsystem is being ported incrementally. The MySQL-native repository now handles fee catalogue list/create/update/designation/document-fee resolution/delete and the programme fee-schedule lifecycle (list/read/create, item add/update/remove, clone, publish/unpublish, activate/deactivate). These operations use verified host/database identity, TLS for remote hosts, InnoDB transactions, row locks, bounded deadlock retries, and transactional audit entries. Student fee reads, admission/new-session obligation generation, payment recording/allocation/history and idempotency are now implemented in the MySQL repository. The admission activation ledger and retry workflow are now implemented in MySQL using a database-scoped named lock, row-locked ledger transitions, idempotent completion, and retryable failure records. Online payment-provider settlement is not implemented; only the Bursary manual-evidence recording path has a MySQL transaction implementation. The feature remains disabled in production.

`database/mysql/002_fee_management_schema.sql` is a proposed MySQL 8.0.16+ schema translation of PostgreSQL migrations 001–005 and 012. It is a review artifact only:

- It is not in the startup migration allowlist.
- It has been executed only against disposable MySQL 8 CI schemas created and dropped by GitHub Actions; it has not been applied to any user, staging, TelaHosting, or institutional database.
- It does not imply that fee management is ready or that the existing fee data has been migrated.
- It must be reviewed against the exact MySQL version and hosting privileges before a disposable-database rehearsal.
- Do not apply it to TelaHosting or an institutional database without a verified backup and explicit approval.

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

## Required work before enabling the subsystem

1. Complete concurrency and failure-injection coverage for the MySQL admission activation ledger; do not route MySQL requests through `getPgClient()`.
2. Complete further MySQL-specific concurrency, replay, rollback, and admission activation coverage. Student fee reads, obligation generation, payment allocation, idempotency, and admission activation now use MySQL.
3. Replace PostgreSQL advisory locks and `FOR UPDATE` semantics with MySQL/InnoDB transactions and row locks; preserve serializable financial invariants and deadlock retry policy.
4. Expand disposable MySQL integration tests to cover concurrent schedule activation, concurrent payment allocation, idempotent replay, partial/full allocation, one-time obligations, admission activation retry, rollback, and restart/read-back. Current CI covers catalogue CRUD/designation, duplicate designation, schedule lifecycle and uniqueness, admission/new-session obligation generation and duplicate suppression, manual payment partial/full allocation, idempotency replay/mismatch, concurrent over-allocation prevention, admission activation idempotency/retry, audit insertion/immutability, schema creation, lint and build.
5. Add schema fingerprint and checksum verification before any controlled deployment migration. Startup migrations remain disabled.
6. Perform a controlled import rehearsal from a verified source backup; reconcile row counts, monetary totals, foreign keys and audit history.
7. Only after independent review and institutional approval may the feature flag policy be reconsidered.

Until these steps are complete, `FEE_MANAGEMENT_ENABLED=false` remains mandatory and online payment settlement remains unavailable.
