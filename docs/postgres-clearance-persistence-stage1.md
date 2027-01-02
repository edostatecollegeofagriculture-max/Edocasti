# PostgreSQL clearance persistence and route integration

## Schema

`019_postgres_clearance_records_and_corrections.sql` is additive and intentionally excluded from the automatic migration allowlist. It adds:

- `admission_applications.admission_decision_status`, backfilled by immutable application ID only. `ACCEPTED` is never silently converted to `ADMITTED`.
- `student_clearances`, with indexed current status and a full JSONB payload preserving every legacy clearance field, including issued/revoked state and document references.
- `fee_status_corrections`, preserving each complete correction record and its timestamp.
- `ecasti_application_settings`, initially used for current session and semester values.

The migration backfills clearance records, fee corrections, and required settings from the existing `ecasti_application_state` JSONB envelope when that table exists. Malformed clearance records fail the migration rather than being silently skipped. No payment, allocation, invoice, or historical document snapshot is rewritten.

## Implemented PostgreSQL paths

`PostgresClearanceRepository` provides read-only joined student/admission/programme/department context, read-only correction and clearance lookups, settings reads, transactional per-student clearance writes, and append-only audit insertion in the same transaction.

The student clearance router now:

- Reads student, user, accepted application, programme and department from relational PostgreSQL tables; ambiguous multiple applications fail closed.
- Requires both `application_status = ACCEPTED` and the separately stored `admission_decision_status = ADMITTED`.
- Reads fee corrections and verified Paystack payment evidence from relational repositories.
- Persists clearance initiation, eligibility-form access, PDF issuance and form snapshots to `student_clearances`.
- Uses the existing PostgreSQL Paystack provider-attempt repository for checkout initialization and idempotency.
- Avoids reading or flushing the process-local JSON application state on PostgreSQL.
- Preserves issued clearance payloads without rewriting them; revoked clearances cannot be reactivated.

Historical issued records without a stored `formSnapshot` are not regenerated from current student data. This is intentional: the system must not silently substitute current values for an old issued document.

## Remaining finance boundary

The Super Admin fee-status correction route remains blocked on PostgreSQL with `POSTGRES_FEE_CORRECTION_REPOSITORY_REQUIRED`. That workflow must atomically reset the fee obligation, preserve payment/allocation history, abandon matching pending provider attempts, append the correction record, and write the audit event. Do not remove that guard until all those operations are implemented and concurrency-tested together.

## Migration and validation

Do not execute migration 019 against production as part of this code change. Validate it first on a disposable Neon branch with the actual imported state envelope and relational schema. Reconcile counts and payload checksums for admission decisions, clearance records, fee corrections, and settings before switching production traffic.

```powershell
npm run test:postgres-clearance-repository
npm run test:postgres-legacy-state-guards
npm run test:clearance
npm run lint
```

The repository contract test uses a mocked PostgreSQL client and does not connect to a database or execute migration 019.