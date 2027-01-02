# PostgreSQL clearance persistence foundation

## Schema

`019_postgres_clearance_records_and_corrections.sql` is additive and intentionally excluded from the automatic migration allowlist. It adds:

- `admission_applications.admission_decision_status`, backfilled by immutable application ID only. `ACCEPTED` is never silently converted to `ADMITTED`.
- `student_clearances`, with indexed current status and a full JSONB payload preserving every legacy clearance field, including issued/revoked state and document references.
- `fee_status_corrections`, preserving each complete correction record and its timestamp.
- `ecasti_application_settings`, initially used for current session and semester values.

The migration backfills clearance records, fee corrections, and the two required settings from the existing `ecasti_application_state` JSONB envelope when that table exists. Invalid clearance records fail the migration rather than being silently skipped. No payment, allocation, invoice, or historical document snapshot is rewritten.

## Repository

`PostgresClearanceRepository` provides:

- Read-only joined student/admission/programme/department context with ambiguity rejection.
- Read-only clearance and fee-correction lookups.
- Read-only current session/semester settings.
- Transactional per-student clearance record creation/update protected by an advisory transaction lock.
- Immutable status protections: a revoked record cannot be reactivated and an issued record cannot be downgraded; existing document fields are merged rather than discarded.

## Important boundary

This is a repository and schema foundation, not yet the complete clearance route cutover. The PostgreSQL route guard remains in place until the service and route layer uses this repository for eligibility, payment initialization, form generation, PDF issuance, and durable audit. Fee-status correction writes also remain blocked on PostgreSQL until the entire administrative reset—including obligation reset and pending-attempt closure—is implemented atomically.

Do not execute this migration against production as part of this code change. First validate it on a disposable Neon branch containing the actual imported state envelope and relational schema, reconcile row counts and payload checksums, then plan production migration separately.

## Local contract test

```powershell
npm run test:postgres-clearance-repository
```

The test uses a mocked PostgreSQL client and does not connect to a database or execute SQL.