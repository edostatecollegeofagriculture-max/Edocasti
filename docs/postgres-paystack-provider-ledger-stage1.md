# PostgreSQL Paystack provider-attempt ledger — Stage 1

## Scope

This stage defines the PostgreSQL schema and repository contract only. It does not implement checkout, verification, webhook settlement, clearance routing, or production adapter support.

The migration `database/migrations/017_paystack_provider_attempts.sql` is deliberately **not in** `server/services/migrations.ts`'s automatic allowlist. It must not be applied to Neon until the later implementation stages and their acceptance tests are complete and explicitly approved.

## Data ownership

- `payment_provider_attempts` records provider checkout attempts and their link to the settled payment.
- `student_payments` remains the financial payment record and receipt source.
- `student_payment_allocations` records how the payment was applied.
- `student_fee_obligations` remains the authoritative fee balance.
- `fee_audit_logs` records settlement and attempt lifecycle events.

A provider attempt is not itself proof that a fee has been paid. Only a transactionally settled payment with allocations and matching verified provider evidence can satisfy payment gates.

## Schema contract

The table intentionally mirrors the existing MySQL provider-attempt ledger while using PostgreSQL types and constraints:

- Provider references are unique per provider.
- Idempotency keys are unique per provider.
- Provider transaction IDs are unique per provider.
- A payment can be linked to at most one provider attempt.
- Attempts reference an existing fee obligation and, after settlement, an existing payment.
- Amount must be positive, currency is NGN, mode is test/live, and status is constrained.
- A VERIFIED attempt must have a positive provider transaction ID, linked payment, and verified timestamp.
- Non-VERIFIED attempts cannot have a linked payment or verified timestamp.
- Student identity is stored as text because the current fee schema does not yet enforce a foreign key to the core student entity. Repository code must verify that the attempt student owns the referenced obligation.

## Required repository contract for Stage 2

Implement PostgreSQL-specific methods in a dedicated repository module. Do not route PostgreSQL through MySQL helpers or the JSON/SQLite state payment flow.

### Create or reuse an attempt

Inputs: reference, idempotency key, student ID, obligation ID, email, amount, payment mode.

Within a transaction:

1. Look up the provider/idempotency key and lock an existing row when present.
2. Reuse only an exactly matching PENDING attempt. Reject reuse if student, obligation, amount, email, or mode differs, or if the attempt is closed.
3. Lock the obligation and verify student ownership and current outstanding balance.
4. Insert a PENDING PAYSTACK attempt.
5. Handle a uniqueness race by re-reading the winning row and applying the same exact-match checks.

### Persist checkout details

- Accept only an HTTPS authorization URL.
- Lock the attempt.
- Update only a PENDING attempt.
- Do not replace an already stored, different authorization URL.

### Close an attempt

- Only PENDING attempts may transition to FAILED or ABANDONED.
- VERIFIED attempts must never be downgraded.
- Record lifecycle events in the append-only fee audit log.

### Settle a verified transaction

The route must first perform server-to-server Paystack verification. The repository must then settle inside one PostgreSQL transaction:

1. Lock the provider attempt with `SELECT ... FOR UPDATE`.
2. Verify reference, student ownership, PENDING state, payment mode, NGN currency, exact amount, and positive provider transaction ID against the verified provider response.
3. If already VERIFIED, return the existing linked payment and allocations without crediting the obligation again.
4. Lock the referenced obligation and verify its student, outstanding balance, and fee identity. Do not silently apply a changed balance.
5. Insert one `student_payments` row using a namespaced idempotency key such as `PAYSTACK:<provider_reference>`.
6. Update the obligation's paid amount, balance, and status.
7. Insert the matching `student_payment_allocations` row.
8. For a document-request obligation, update its request state only under the existing approved document-release rules.
9. Update the provider attempt to VERIFIED with provider transaction ID, payment ID, and verified timestamp.
10. Insert a fee audit event.
11. Commit all changes together; on any failure, roll back all changes.

Use the provider transaction ID as a string when comparing values returned by node-postgres for BIGINT. Do not convert an arbitrary BIGINT to a JavaScript number where precision could be lost.

## Required tests before enabling the migration

- Fresh-schema DDL and constraint tests against an isolated PostgreSQL database.
- Duplicate reference, idempotency key, transaction ID, and payment-link rejection.
- Student/obligation ownership mismatch rejection.
- Exact amount, currency, mode, and reference mismatch rejection.
- Concurrent same-idempotency-key creation.
- Concurrent duplicate settlement and webhook replay.
- Rollback after each intermediate settlement write.
- Existing VERIFIED attempt returns its existing payment without a second allocation.
- FAILED/ABANDONED attempts cannot settle.
- Audit history remains append-only.
- Clearance and document-release gates accept only the PostgreSQL verified relational evidence.

## Explicitly out of scope

- Changing `server/productionReadiness.ts`.
- Adding migration 017 to the automatic migration allowlist.
- Changing Paystack checkout, verification, or webhook routes.
- Changing MySQL or SQLite behaviour.
- Applying SQL to any database.
- Enabling production Paystack or changing the production database adapter.
