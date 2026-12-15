# MySQL fee-management port — implementation boundary

## Status

The PostgreSQL fee subsystem in `server/services/fees.ts` has not yet been ported. Production uses MySQL for the durable application-state store, but the fee catalogue, schedules, student obligations, payment allocations, fee audit log, and admission activation ledger still use PostgreSQL SQL and are not enabled in production.

`database/mysql/002_fee_management_schema.sql` is a proposed MySQL 8.0.16+ schema translation of PostgreSQL migrations 001–005 and 012. It is a review artifact only:

- It is not in the startup migration allowlist.
- It has not been executed against any database.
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

1. Implement a MySQL-native transaction/repository layer; do not route MySQL requests through `getPgClient()`.
2. Port every exported function in `server/services/fees.ts`, including catalog designation, schedule lifecycle, obligation generation, allocation, idempotency and admission activation.
3. Replace PostgreSQL advisory locks and `FOR UPDATE` semantics with MySQL/InnoDB transactions and row locks; preserve serializable financial invariants and deadlock retry policy.
4. Add disposable MySQL integration tests for concurrent schedule activation, duplicate fee designation, concurrent payment allocation, idempotent replay, partial/full allocation, one-time obligations, admission activation retry, audit immutability, rollback, and restart/read-back.
5. Add schema fingerprint and checksum verification before any controlled deployment migration. Startup migrations remain disabled.
6. Perform a controlled import rehearsal from a verified source backup; reconcile row counts, monetary totals, foreign keys and audit history.
7. Only after independent review and institutional approval may the feature flag policy be reconsidered.

Until these steps are complete, `FEE_MANAGEMENT_ENABLED=false` remains mandatory and online payment settlement remains unavailable.
