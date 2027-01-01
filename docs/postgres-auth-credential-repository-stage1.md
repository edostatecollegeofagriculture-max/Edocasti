# PostgreSQL authentication credential repository — Stage 1

## Scope

This stage adds an isolated PostgreSQL credential repository foundation only.

- Reads credentials by normalized email address.
- Uses the existing email alias behavior for `@edocasti.edu.ng` and `@edocas.edu.ng`.
- Keeps `password_hash` inside a restricted server-side credential projection.
- Atomically increments the existing failed-login counter and locks at five failed attempts.
- Clears the counter and updates `last_login` after successful password verification, only if the password hash and account status have not changed in the meantime.
- Rejects duplicate email matches instead of selecting an arbitrary account.

## Schema audit

The source of truth reviewed is `database/migrations/010_core_entities_and_legacy_finance.sql`. Its `users` table defines the columns used by this repository:

- `id`, `email`, `password_hash`, `full_name`, `role`
- `is_active`, `is_locked`, `failed_login_attempts`
- `department_id`, `school_id`, `created_at`, `last_login`

Important existing-schema limitations:

1. There is no `username` column in this PostgreSQL users table. The existing application login also accepts usernames from its application-state model. This repository intentionally supports email and the existing email alias only; it does not claim PostgreSQL username-login compatibility.
2. Migration 010 creates a non-unique index on `LOWER(email)`, not a unique constraint. The repository therefore reads at most two matches and fails closed if the email is ambiguous. A future uniqueness migration requires a separate duplicate-data audit and approval.
3. Password-reset tokens are currently stored in application state. No PostgreSQL password-reset token table was found in migrations 001–017.
4. No durable PostgreSQL session/revocation table was found in migrations 001–017.

No migration or database schema change is included in this stage.

## Concurrency behavior

Failed-login updates are a single conditional SQL UPDATE. PostgreSQL serializes concurrent updates to the same user row; the counter is incremented atomically and the fifth attempt locks the account. The update includes the password hash observed during verification, so a concurrent password change prevents a stale failed attempt from modifying the new credential.

Successful-login updates likewise require the observed password hash and an active, unlocked account. A concurrent password change, deactivation or lock prevents the stale login update from succeeding.

The repository does not verify passwords, issue tokens, change routes, update password-reset state, create sessions, or alter role authorization. Callers must still verify the password hash before calling the success/failure update methods.

## Tests

- `npm run test:postgres-auth-credential-repository`: mocked connection contract tests plus static checks against migration 010. No database connection or SQL execution.
- `npm run test:postgres-auth-credential-neon-readonly`: optional actual Neon schema/query check. It requires a separately provisioned disposable Neon test database containing the migration-010 `public.users` table. It uses a dedicated AUTH-specific connection variable, checks database/role/host/TLS identity, opens read-only transactions, checks the actual schema, and runs a synthetic email lookup that must return no user. It never falls back to `DATABASE_URL`, writes rows, or selects real user credentials.

The existing disposable Paystack Neon test database was previously provisioned for fee/payment tables and did not contain the core `users` table at the time of the schema audit. Therefore, the Neon authentication integration test is a prerequisite check and must not be described as passed until a disposable branch with the required core schema is available and the user reports a successful run.

## Explicitly unchanged

- Existing login, authentication middleware, password reset and password change routes.
- JWT generation, token lifetime, browser token storage and role policy.
- SQLite/MySQL persistence and behavior.
- User records, password hashes, failed-login counters and account status.
- Payment, fee, academic and document workflows.
- Production environment settings, Vercel configuration and deployment.

Do not apply migration 010 to the existing Paystack test database as part of this stage. Provision a separate disposable branch for core-schema integration testing and obtain explicit approval before applying SQL.
