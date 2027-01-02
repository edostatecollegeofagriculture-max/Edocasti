# PostgreSQL impersonation compatibility

This change makes the existing Super Admin impersonation endpoint issue a durable PostgreSQL session when the request is authenticated by the PostgreSQL session middleware.

## Behaviour

- Only a currently authenticated `SUPER_ADMIN` may start impersonation.
- Nested impersonation is rejected.
- The target account is loaded from the PostgreSQL credential repository and must exist, be active, and be unlocked.
- A new `auth_sessions` row is created for the target user. Its `impersonated_by` value records the initiating administrator's user ID.
- Session creation verifies the initiating administrator's original session is still active and the administrator remains active, unlocked, and `SUPER_ADMIN`.
- The signed JWT contains the target user as `sub`, the target session as `jti`, and the administrator user/session IDs as impersonation claims.
- Every protected request validates both the target session and the initiating administrator session, including current account status and role.
- Logging out the initiating administrator, changing their password, or resetting their password revokes active impersonation sessions attributed to that administrator.
- Logging out the impersonated account revokes its own target session.
- The response contains a restricted public user projection; credential fields are never returned.

## Scope and safety

- No schema migration is required; this uses the existing `auth_sessions.impersonated_by` column from migration 018.
- No payment, fee, academic, document, or historical snapshot logic is changed.
- The legacy non-PostgreSQL impersonation path remains unchanged.
- Tests use synthetic users and mocked repositories. They do not connect to Neon or execute SQL.
- Production PostgreSQL readiness remains blocked by the existing production-readiness guard. This change does not enable PostgreSQL production mode or Vercel deployment.
