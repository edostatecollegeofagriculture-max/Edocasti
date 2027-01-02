# PostgreSQL legacy-state fallback boundaries

## Clearance route migration

The student clearance routes now use the PostgreSQL clearance repository for relational student/admission context, current clearance records, fee-status correction reads, and durable clearance writes. PostgreSQL Paystack checkout initialization uses the existing idempotent provider-attempt repository. Clearance route success responses no longer depend on flushing the process-local JSON state.

The clearance route cutover depends on manual migration `019_postgres_clearance_records_and_corrections.sql`. Do not enable PostgreSQL clearance before that migration has been applied to the intended non-production database and its backfilled row counts/payloads have been reconciled.

Issued clearance records are returned without rewriting their stored snapshot. Revoked clearances cannot be reactivated. Historical issued records without a complete `formSnapshot` are not regenerated from current student data.

## Remaining finance boundary

The Super Admin fee-status correction route still returns HTTP 503 with `POSTGRES_FEE_CORRECTION_REPOSITORY_REQUIRED` on PostgreSQL. Its current workflow changes fee obligations, acceptance flags, related invoices, and pending payment attempts, while preserving payment/allocation history. It must be reimplemented as one atomic PostgreSQL transaction before this route can be enabled.

Other adapters retain their existing behavior. No payment rows, fee allocations, invoices, student records, or historical clearance snapshots are changed by the source-code migration.

## Validation

```powershell
npm run test:postgres-legacy-state-guards
npm run test:postgres-clearance-repository
npm run test:clearance
```

The repository contract test uses a mocked PostgreSQL client. It does not connect to a database or execute migration 019.