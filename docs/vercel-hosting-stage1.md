# Vercel hosting — Stage 1

## What this stage enables

- Vercel can build and host the Vite frontend from `dist`.
- Requests under `/api/*` reach a Vercel Node function. Durable authentication, the Super Admin read-only student summary and read-only fee-evidence routes are enabled; unmigrated routes receive an explicit JSON `503 API_ROUTE_NOT_MIGRATED` response.
- The health, login, session, student-summary and fee-evidence routes may connect to Neon as needed. The health and student/fee reads use read-only transactions; login/session/password endpoints perform only their documented auth writes. The function never runs schema migrations or calls payment providers.
- The existing Render API base URL is not removed or overwritten by this repository change.

## Why the API is intentionally blocked

The current Express app still includes legacy routes backed by a whole-document application-state store. That model relies on process-local snapshots and is not safe to mount directly in Vercel serverless functions. A serverless function may be started more than once, run concurrently, and be discarded between requests.

The PostgreSQL relational repositories are being introduced incrementally, but not all API routes have been migrated. Enabling the full Express router now could expose stale state, lose writes, or report success without durable persistence. The catch-all function therefore enables only the individually migrated routes and fails closed for everything else instead of pretending the full API is ready.

## Current status

| Layer | Status |
|---|---|
| Vercel static frontend build | Configured |
| Vercel API function boundary | Isolated PostgreSQL auth endpoints plus Super Admin read-only student summary and fee evidence |
| Relational PostgreSQL foundations | Partial; durable login/session/logout/password-change endpoints wired; remaining routes blocked |
| Cloudinary signed upload integration | Not yet implemented |
| Production DB configuration or migration | Not performed |
| Production deployment | Not performed |

## Next stages

1. Finish the relational repositories and route-by-route serverless API migration. Do not mount legacy state-backed routers in the function.
2. Add durable session/auth, fee, academic, document and settings APIs only after each has transaction-level tests and an isolated Neon integration test.
3. Add Cloudinary signed upload endpoints and access-controlled private document delivery.
4. Test the complete Preview deployment with isolated data and non-live payment settings.
5. Only after explicit approval, prepare production environment variables and reviewed schema rollout.

## Stage 2 — isolated PostgreSQL authentication

The Vercel function now invokes a separate Express application in `server/vercelApi.ts`. It deliberately does not import `server/app.ts`, `server/db.ts`, the legacy JSON/SQLite/MySQL state engine, or the startup migration runner.

Enabled routes:
- `GET /api/health` — checks the configured Neon connection, database identity, and required auth, student, fee-obligation, payment, allocation and Paystack-attempt columns without running migrations.
- `POST /api/v1/auth/login` — email/password authentication, existing five-attempt lockout, durable session creation.
- `GET /api/v1/auth/me` — validates the JWT and durable session on each request, including the initiating Super Admin session for impersonation.
- `POST /api/v1/auth/logout` — revokes the durable session.
- `POST /api/v1/auth/change-password` — changes the password and revokes existing sessions.

A second read-only student route is enabled: `GET /api/v1/students/:studentId/fee-evidence`. It requires a live durable session and a non-impersonated `SUPER_ADMIN` account. It first confirms the student exists through the core student repository, then reads fee obligations, payment allocations and provider-attempt evidence through the read-only fee evidence repository. It does not mutate balances, allocate payments, settle transactions or grant clearance. Paystack evidence is reported as verified only when the linked provider-attempt ledger satisfies the repository's ownership and amount checks; staff-recorded payments remain review-required. The route returns `503` if the required fee schema is unavailable.

The first read-only student route is now enabled: `GET /api/v1/students/:studentId/summary`. It requires a live durable session and the exact `SUPER_ADMIN` role, returns only the approved student summary fields, and uses the PostgreSQL student repository in a read-only transaction. It does not return the linked user ID, credentials, contact details, date of birth, payment data or fee records. Other staff roles and student self-service are intentionally not enabled until the role matrix and ownership mapping are verified.

All other `/api/*` routes return `503 API_ROUTE_NOT_MIGRATED`. Applicant registration, profile updates, password-reset delivery, fee workflows, academic records, document operations and payment routes remain disabled on this Vercel API until separately migrated and tested.

The runtime refuses to start API operations unless:
- `DATABASE_URL` is a PostgreSQL URL on a `.neon.tech` host;
- `EDOCASTI_EXPECTED_DATABASE_HOST` exactly matches that URL host;
- `EDOCASTI_EXPECTED_DATABASE_NAME` exactly matches the URL database name;
- `JWT_SECRET` is at least 32 characters; and
- `EDOCASTI_ALLOW_STARTUP_MIGRATIONS=false`.

The Neon client additionally checks the connected database name before each repository connection. No migration is run by the Vercel function. The health endpoint verifies the schema required by the currently enabled hosted auth, student-summary and fee-evidence routes. It is not proof that the full platform or any still-disabled workflow is ready.

This stage is code-only. Do not configure Vercel production secrets or deploy it until the exposed Neon credential has been rotated, a new approved connection has been provisioned, and the isolated Preview validation plan is approved.

The API boundary can be expanded only when each new route is demonstrably durable and safe under concurrent serverless invocations.


## Stage 3 — read-only student summary

Enabled route:
- `GET /api/v1/students/:studentId/summary` — requires a durable authenticated session and `SUPER_ADMIN`; returns a minimal student summary from PostgreSQL. The route is read-only and all other roles are denied.

The health check verifies required columns for `students`, `users`, `programmes`, `departments`, `schools`, `auth_sessions`, fee obligations, payments, payment allocations and Paystack provider attempts. This check reads `information_schema` only. It does not create or alter schema. Repository contract tests use mocked PostgreSQL connections; they do not prove that a particular Neon database has the expected schema. Validate it against a dedicated disposable Neon project before using these routes in a Preview deployment.

No production environment variables, database schema, data, payment settings or deployment were changed.


### Student schema alignment check

The static contract `npm run test:postgres-student-schema-contract` compares the hosted student repository projection and readiness requirements against the checked-in core schema migration 010 and auth-session migration 018. It also asserts that the hosted summary response does not serialize the internal user ID or sensitive student fields. This is source/migration inspection only: it does not connect to Neon or prove that a deployed database has had those migrations applied.


### Disposable Neon student-schema verification

A guarded, read-only integration check is available as `npm run test:postgres-student-schema-neon-readonly`. It accepts only a dedicated Neon database named `edocasti_student_schema_test`, an exact expected hostname and role, explicit TLS, and a separate acknowledgement variable. It never falls back to `DATABASE_URL`.

The check verifies the actual database and role identity, confirms PostgreSQL read-only mode, reads `information_schema.columns` for the hosted auth/student tables, then invokes the actual student repository with two fixed synthetic identifiers that must return no rows. It does not read real student records, create or modify schema, insert fixtures, or run migrations. The test connection is configured read-only at session level; use a dedicated disposable test branch and a read-only database role.

PowerShell setup (keep the URL private; do not paste it into chat or commit it):

```powershell
$env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_DATABASE_URL = Read-Host "Dedicated disposable Neon test URL"
$env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_HOST = "your-exact-neon-host.neon.tech"
$env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_DATABASE_NAME = "edocasti_student_schema_test"
$env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_USER = "your-read-only-test-role"
$env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_ALLOW_REMOTE = "I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_STUDENT_SCHEMA_TEST_BRANCH"

npm run test:postgres-student-schema-neon-readonly

Remove the shell variables afterward:

```powershell
Remove-Item Env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_HOST -ErrorAction SilentlyContinue
Remove-Item Env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_DATABASE_NAME -ErrorAction SilentlyContinue
Remove-Item Env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_USER -ErrorAction SilentlyContinue
Remove-Item Env:EDOCASTI_STUDENT_SCHEMA_NEON_TEST_ALLOW_REMOTE -ErrorAction SilentlyContinue
```

Do not run this against production or a database containing real student data. Provision the dedicated test branch and read-only role separately; do not reuse the previously exposed database credential.


### Fee-evidence schema readiness

The health endpoint now verifies every column queried by the enabled read-only fee-evidence repository in migrations 001 and 017: student fee obligations, payments, payment allocations and Paystack provider attempts. If any required table or column is absent, health returns `503 NOT_READY` rather than reporting the enabled route set as ready. This is an `information_schema.columns` read only; it does not apply migrations or change data.

The source contract test `npm run test:postgres-student-schema-contract` compares those required columns against migrations 001 and 017. This is static inspection, not a live Neon schema test.
