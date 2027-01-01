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

## Stage 2 implementation — repository foundation

The dedicated module `server/services/postgresPaystackRepository.ts` now implements the PostgreSQL-only attempt repository foundation:

- Create or reuse a PENDING attempt using the provider-scoped idempotency key.
- Require an exact match of reference, student, obligation, amount, email, and mode before reusing.
- Lock and validate the obligation's student ownership and current balance before inserting.
- Resolve uniqueness races by re-reading the winning idempotency record and reapplying exact-match checks.
- Read an attempt by provider reference.
- Persist an HTTPS checkout URL without replacing a different URL already stored.
- Close only PENDING attempts as FAILED or ABANDONED; repeated closure to the same status is idempotent.
- Write attempt lifecycle events to the append-only fee audit log.
- Preserve PostgreSQL BIGINT provider transaction IDs as strings when mapping rows.

A static repository-contract test is included in `scripts/test-postgres-paystack-repository-contract.ts` and is part of `npm run test:all`.

### Stage 2 boundaries

This is repository foundation only. It does not call Paystack, verify provider responses, settle a payment, change an obligation balance, insert payment allocations, modify clearance/document gates, change route dispatch, or enable PostgreSQL production readiness. Migration 017 remains outside the automatic migration allowlist and has not been applied.

The contract test is static and does not replace an isolated PostgreSQL integration test. Before this repository is used by routes, run it against a disposable PostgreSQL database with migration 017 applied there, and add transaction/race tests for duplicate idempotency keys, duplicate references, ownership mismatch, checkout URL immutability, and closed-attempt behavior.

## Stage 3 — isolated PostgreSQL integration harness

An opt-in integration test is available at `scripts/test-postgres-paystack-repository-integration.ts`.

It has intentionally strict connection guards:

- Defaults to local mode and reads only `EDOCASTI_PAYSTACK_TEST_DATABASE_URL`; it never falls back to `DATABASE_URL`.
- Local mode accepts only `localhost`, `127.0.0.1`, or `::1`.
- The separately opt-in Neon mode reads only `EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL`, requires an exact `.neon.tech` endpoint hostname, explicit disposable-test acknowledgement, exact database and role checks, and TLS certificate verification.
- Both modes require the database name to be exactly `edocasti_paystack_test` and refuse a database containing any existing public base tables.
- Uses a dedicated PostgreSQL pool and the repository's test-only pool override.
- Applies migrations 001, 002, and 017 only after those checks pass.
- Does not add migration 017 to the application migration allowlist and is not part of `test:all`.

The integration test covers creation and exact idempotent reuse, lookup, mismatched request rejection, student ownership and balance checks, duplicate references, HTTPS checkout URL protection, transaction rollback when audit insertion fails, concurrent identical requests, BIGINT precision, attempt closure rules, database-level duplicate provider-transaction/payment-link rejection, and audit immutability.

### Run requirements

To use local mode, create a brand-new, disposable PostgreSQL database on the developer's own machine named exactly `edocasti_paystack_test`. Do not point local mode at a remote, shared, or production database. Supply its local connection string through `EDOCASTI_PAYSTACK_TEST_DATABASE_URL` only for the test process, then run:

```powershell
$env:EDOCASTI_PAYSTACK_TEST_DATABASE_URL = "postgresql://LOCAL_USER:LOCAL_PASSWORD@localhost:5432/edocasti_paystack_test"
npm run test:postgres-paystack-repository-integration
Remove-Item Env:EDOCASTI_PAYSTACK_TEST_DATABASE_URL
```

Replace the placeholders with the local PostgreSQL credentials. Do not paste the connection string or password into chat or commit it to a file. The test deliberately leaves its fixture schema/data in the disposable database and refuses to run again against a non-empty database; drop and recreate only that disposable test database before a fresh run.

This integration harness does not verify Paystack with the network, settle a payment, modify real fee records, test the full production TLS/deployment configuration, or enable application routes. Migration 017 remains outside the automatic migration allowlist; it is applied only to the exact empty disposable database when either opt-in integration mode is deliberately run.



## Stage 3 integration test — local PostgreSQL or dedicated Neon test branch

The integration harness is opt-in and is deliberately excluded from `test:all`.

### Local mode (existing behavior)

Set only `EDOCASTI_PAYSTACK_TEST_DATABASE_URL` to a local connection URL whose database is exactly `edocasti_paystack_test`, then run:

```powershell
$env:EDOCASTI_PAYSTACK_TEST_TARGET = "local"
npm run test:postgres-paystack-repository-integration
```

The local mode accepts only localhost addresses and does not accept URL query parameters.

### Neon mode (separate disposable test branch/database only)

Do not use a production Neon project, production branch, Render `DATABASE_URL`, or the application's runtime connection string. Create a separate Neon test project, or a fresh disposable branch from an empty test project (never from a production branch), with a dedicated database named exactly `edocasti_paystack_test` and a dedicated test role. The test role must be allowed to create tables, indexes, functions, and triggers in the empty test database.

Set these PowerShell environment variables from the dedicated Neon test connection details:

- `EDOCASTI_PAYSTACK_TEST_TARGET=neon`
- `EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL` — the dedicated test database connection URL only.
- `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_HOST` — the exact endpoint hostname copied separately from the URL.
- `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_DATABASE_NAME=edocasti_paystack_test`
- `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_USER` — the dedicated test role name.
- `EDOCASTI_PAYSTACK_NEON_TEST_ALLOW_REMOTE=I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_TEST_BRANCH`

Then run:

```powershell
npm run test:postgres-paystack-repository-integration
```

Neon mode requires a `.neon.tech` hostname that exactly matches the separately supplied expected hostname, the exact database and role, an explicit remote-test acknowledgement, and a TLS-required URL. It removes the URL's `sslmode` and optional `channel_binding` query parameters before constructing the pool and enables certificate verification (`rejectUnauthorized: true`). It never reads or falls back to `DATABASE_URL`.

Both modes verify the connected database identity and refuse to continue if the `public` schema already contains any base tables. The test applies migrations 001, 002, and 017 to that empty disposable database and leaves its test schema/data in place. A rerun therefore refuses; recreate only the disposable test database/branch before rerunning. Never point this harness at a database containing application data.

This test validates the provider-attempt repository and schema constraints only. It does not call Paystack, settle a real payment, validate the full application against Neon, enable PostgreSQL production readiness, or authorize any production migration or deployment. Keep migration 017 outside the automatic migration allowlist until the later PostgreSQL settlement, clearance, route, and end-to-end stages are implemented and separately approved.


## Stage 4 — atomic PostgreSQL settlement repository

The dedicated repository now exports `settleVerifiedPostgresPaystackAttempt`. It accepts only the normalized evidence fields from a server-verified Paystack response; it does not make a network request to Paystack. The caller remains responsible for server-to-server verification and validating the provider response before calling this method.

Within one PostgreSQL transaction, settlement:

1. Locks the provider attempt and validates student ownership, reference, stored amount, NGN currency, email, and payment mode against the supplied verified evidence.
2. Rejects FAILED or ABANDONED attempts and rejects non-matching replay evidence for an already VERIFIED attempt.
3. Locks the fee obligation, checks ownership and the exact remaining balance, and refuses stale or overpayment settlement.
4. Inserts one `student_payments` row with a provider-reference-scoped idempotency key and generated receipt number.
5. Updates the obligation's paid amount, balance, and status.
6. Inserts the matching fee allocation using the obligation's immutable fee snapshots.
7. Stores the provider transaction ID as a PostgreSQL BIGINT, links the payment, and marks the attempt VERIFIED.
8. Writes the `PAYSTACK_PAYMENT_SETTLED` audit event.
9. Commits only after every step succeeds; any failure rolls back all settlement writes.

Provider transaction IDs are validated as positive PostgreSQL BIGINT decimal strings and are never converted to JavaScript numbers. The database unique constraint on provider + transaction ID prevents one provider transaction from settling more than one attempt. The attempt row lock serializes concurrent settlement/replay requests; an exact repeat returns the already-linked payment and allocation without crediting the obligation again.

The Stage 3 opt-in disposable PostgreSQL/Neon integration harness now also tests settlement evidence mismatches, concurrent settlement, replay, duplicate provider transaction IDs, and a forced audit failure proving that the payment, allocation, obligation balance, and attempt status roll back together. The integration test remains excluded from `test:all`; run it only against a fresh disposable test database using the existing strict local or Neon safeguards.

### Stage 4 boundaries

This is repository-level settlement only. It does not change Paystack initialize/verify/webhook routes, does not call Paystack, does not wire PostgreSQL clearance or document-release gates, does not update document-request state, and does not enable PostgreSQL in `server/productionReadiness.ts`. It does not change MySQL/SQLite behavior, add migration 017 to the automatic migration allowlist, apply SQL to any database, or authorize production deployment. The migration continues to be applied only by the opt-in integration harness to its exact empty disposable database.

## Stage 5 — PostgreSQL Paystack route integration (guarded)

The Paystack routes now have a dedicated PostgreSQL adapter branch for student fee-obligation checkout and server-side verification:

- Checkout requires an authenticated STUDENT, an owned PostgreSQL fee obligation, a valid student email, and an Idempotency-Key.
- The provider reference is stable for the student + idempotency key, so a retry can find and reuse the same attempt.
- Attempt creation and audit are persisted through the PostgreSQL provider-attempt repository before the provider checkout is initialized.
- Paystack checkout details are persisted only after the provider returns a valid HTTPS checkout URL.
- Student verification calls Paystack's server-to-server verification endpoint, validates success/reference/amount/currency/customer email/mode, and then passes normalized evidence to the atomic PostgreSQL settlement repository.
- The signed webhook path independently re-verifies the transaction with Paystack before settlement; webhook payload fields are not trusted as settlement evidence.
- Failed/abandoned status changes from an authenticated student verification are recorded through the PostgreSQL attempt repository.
- A second pending attempt for the same fee obligation is rejected under the obligation row lock, even if a different idempotency key is supplied. This avoids creating multiple concurrent external checkouts for one outstanding balance.

### Stage 5 boundaries

This route path is adapter-gated to EDOCASTI_DATABASE_ADAPTER=postgres; existing MySQL and SQLite/JSON branches are retained. It is not enabled by production readiness: server/productionReadiness.ts still rejects PostgreSQL as the production application adapter. Migration 017 remains outside the automatic migration allowlist and is not applied by this change. No live Paystack transaction, production database, clearance gate, document-release gate, or full application-on-Neon end-to-end test is claimed. The new PostgreSQL route path must pass local lint, the complete existing test suite, and the isolated Neon repository integration suite before further stages are considered.
 
## Stage 6 — mocked HTTP route integration tests

The opt-in PostgreSQL/Neon integration harness now also starts the actual Express Paystack router against the same disposable test schema. It uses a mocked Paystack HTTP transport; it does not contact Paystack or charge money.

The route tests cover:

- Authentication required and STUDENT-only checkout authorization.
- Rejection of missing idempotency keys and legacy invoice checkout requests on the PostgreSQL path.
- Checkout initialization, stable idempotent retry, and rejection of a second pending checkout for the same obligation.
- Attempt ownership checks during student verification.
- Rejection of mismatched provider amount without changing the fee balance or attempt status.
- Successful server-side verification and atomic settlement, followed by safe verification replay.
- Webhook signature rejection, independent server-to-server provider verification, atomic settlement, and webhook replay.

The PostgreSQL webhook branch is now in the webhook handler. A signed webhook is treated only as a notification; the route retrieves the attempt and independently verifies the transaction with Paystack before invoking the settlement repository. It does not trust amount, currency, customer, or status fields from the webhook payload.

Run the route tests through the existing opt-in command, `npm run test:postgres-paystack-repository-integration`, against a freshly reset disposable `edocasti_paystack_test` database/branch only. The harness creates route fixtures after the repository tests, so it leaves a populated test schema and must be reset before another run.

### Stage 6 boundaries

These are mocked HTTP integration tests against a disposable PostgreSQL schema, not live Paystack, not a full deployed application test, and not a production-readiness approval. They do not enable PostgreSQL in `server/productionReadiness.ts`, add migration 017 to the automatic migration allowlist, alter the production database configuration, or wire PostgreSQL clearance/document-release gates. No production migration or deployment is authorized by this stage.