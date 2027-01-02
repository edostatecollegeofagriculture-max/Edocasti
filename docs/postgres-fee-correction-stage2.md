# PostgreSQL fee correction persistence — hardening stage

This stage builds on the fee-reset repository in commit `c49843d`.

## Changes

- The reset updates pending Paystack attempts before locking the obligation, matching the settlement repository's attempt-then-obligation lock order.
- Obligation amount consistency is checked with exact integer cents rather than floating-point arithmetic.
- Correction rows use the canonical `obligation-<id>` fee-item key consumed by the PostgreSQL clearance evidence lookup.
- Migration 020 adds UPDATE, DELETE and TRUNCATE protection to `fee_status_corrections`.

## Manual database sequence

1. Confirm the dedicated Neon test project and its database identity.
2. Apply migration 019 manually to that disposable test database.
3. Apply migration 020 manually to the same disposable test database.
4. Inspect the resulting table, index and trigger definitions.
5. Run a controlled test using synthetic student, obligation and payment-attempt fixtures only.
6. Verify rollback, concurrent settlement/reset behavior, and post-reset payment eligibility before any production planning.

Neither migration is in the automatic migration allowlist. Do not apply either to production as part of this stage.

## Validation boundary

The repository contract test is static-only. It does not open a PostgreSQL connection, execute SQL, validate the migrations against Neon, or alter data. A real disposable-database test remains outstanding.
