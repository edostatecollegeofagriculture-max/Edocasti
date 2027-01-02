# PostgreSQL legacy-state fallback guards

## Why these guards exist

The PostgreSQL runtime is not yet approved for production. The current clearance routes still depend on the mutable application-state object for admission decisions, fee-status correction history, and issued/revoked clearance records. The Super Admin fee-status correction route also mutates that state and obligation snapshots rather than performing one authoritative PostgreSQL transaction.

A serverless PostgreSQL request must not silently use a process-local JSON state snapshot for those workflows. Such a fallback can be stale across Vercel instances and can lose or conflict with concurrent changes.

## Behavior

- All `/student/clearance/*` routes return HTTP 503 with `POSTGRES_CLEARANCE_REPOSITORY_REQUIRED` when the selected adapter is PostgreSQL.
- The Super Admin fee-status correction route returns HTTP 503 with `POSTGRES_FEE_CORRECTION_REPOSITORY_REQUIRED` on PostgreSQL before reading or mutating legacy state.
- Other adapters retain their existing behavior.
- Existing verified-payment evidence and settlement logic are not changed.
- No payment rows, fee allocations, invoices, student records, or clearance snapshots are modified.

These are temporary fail-closed compatibility guards, not completion of the PostgreSQL clearance migration. Remove them only after relational admission/clearance repositories, fee-correction transactions, historical-data reconciliation, and route integration tests are complete.

## Validation

Run:

```powershell
npm run test:postgres-legacy-state-guards
```

The test statically verifies that the PostgreSQL guards execute before state-backed route logic. It does not connect to a database.