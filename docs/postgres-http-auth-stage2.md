# PostgreSQL HTTP Authentication — Stage 2

## Scope

This stage adds an opt-in HTTP authentication path backed by the PostgreSQL `users`, `auth_sessions`, and `password_reset_tokens` tables.

The path is mounted only when:

```text
EDOCASTI_POSTGRES_AUTH_ENABLED=true
```

The flag is intentionally absent from the default environment and is not enabled automatically by the presence of a Neon connection string.

## Routes

Mounted under `/api/v1/auth`:

- `POST /login`: email/password authentication, persistent failed-attempt counter, session row, JWT with `jti`.
- `GET /me`: returns the authenticated PostgreSQL user projection without the password hash.
- `POST /logout`: revokes the current session.
- `POST /change-password`: verifies the current password, updates the hash transactionally, and revokes all active sessions.
- `POST /forgot-password`: stores only a SHA-256 reset-token digest and invalidates prior tokens.
- `POST /reset-password`: consumes a one-time reset token, updates the password and lockout state, and revokes all sessions.
- `POST /register-applicant` and `PUT /profile`: return 503 in this mode because those workflows still write to the legacy application-state store and are not yet implemented against PostgreSQL.

## Session validation

New PostgreSQL-issued JWTs include a `jti` that matches `auth_sessions.id`. The shared `authenticateToken` middleware checks that session against PostgreSQL on every protected request and also checks the current account's active/locked state.

Optional-token admission routes were updated to perform the same durable session check. A database validation failure in those routes fails closed with 503 rather than silently treating the request as a guest.

Legacy JWTs without `jti` still use the old process-local user lookup for transition compatibility. Therefore legacy sessions are not yet centrally revocable. Do not treat this stage as the final production authentication cutover.

## Important limitations

1. The existing PostgreSQL schema does not contain a username column. This path accepts institutional email addresses only and rejects username-only login attempts.
2. There is no outbound password-reset email integration. In non-production environments, a reset token may be returned as a staging preview. Production does not expose the token and requires a separately configured helpdesk/email delivery process before password reset can be considered operational.
3. The `/auth/register-applicant` and `/auth/profile` endpoints are blocked in this mode. The separate public admissions-application workflow can still create legacy-state applicant records and issue legacy tokens; that path has not been migrated and must be reviewed before any broader cutover.
4. Several domain handlers still read or mutate the legacy JSON application state. The presence of a PostgreSQL-authenticated user does not certify those domains as PostgreSQL-ready.
5. Existing IP/request throttling remains process-local; distributed rate limiting across serverless instances is a separate requirement.
6. Authentication audit events are not yet written to a dedicated relational audit repository in this stage.
7. The production-readiness guard remains unchanged and continues to reject PostgreSQL as the production persistence adapter.

## Verification

`npm run test:postgres-auth-http` exercises the HTTP routes with synthetic in-memory repositories. It covers failed and successful login, session-backed JWT validation, logout, password reset one-time use and session revocation, password change and session revocation, and missing bearer tokens.

The test does not connect to Neon, write database records, send email, test Vercel deployment behavior, or test production authentication.

## Activation guidance

Do not set `EDOCASTI_POSTGRES_AUTH_ENABLED=true` in Production. A controlled Preview test requires the Neon test database with migrations 010 and 018, a stable JWT secret, and a separately verified deployment configuration. Production activation must wait until the remaining PostgreSQL domain persistence, applicant registration/profile paths, audit events, distributed throttling, email delivery, and legacy-token retirement are completed and tested.