# PostgreSQL durable authentication storage — Stage 1

This stage adds storage foundations only. It does not wire login, JWT middleware,
logout, password-change, password-reset HTTP routes, or Vercel runtime behavior.

## Migration 018

Apply `database/migrations/018_postgres_auth_sessions_and_reset_tokens.sql`
manually to the dedicated disposable Neon authentication test database after
confirming its identity. Do not apply it to production as part of this stage.

- `auth_sessions` stores JWT session IDs (jti), user ownership, issue/expiry
  timestamps, revocation time, and optional impersonator identity.
- `password_reset_tokens` stores only SHA-256 token digests, never raw tokens.
- Foreign keys use RESTRICT; no user records are modified or imported.
- Existing sessions/reset tokens in JSON application state are not migrated.
- The migration is additive and does not alter fee/payment tables.

## Repository

`PostgresAuthRepository` provides transactional create/read/revoke session
operations and issue/consume password-reset operations. Consuming a reset token,
updating the password hash, clearing lockout state, and revoking all sessions
occur in one PostgreSQL transaction.

The repository does not send email, generate JWTs, or change existing routes.
Route integration must preserve existing staging-only reset-token behavior and
must be tested before PostgreSQL authentication can be considered ready.

## Required follow-up

1. Apply migration 018 only to the disposable Neon test database.
2. Run mocked repository contract tests.
3. Run a dedicated read-only Neon schema/lookup test (and isolated write tests
   only after the disposable test database is explicitly reset/confirmed).
4. Integrate login/session middleware and password management in a later stage.
