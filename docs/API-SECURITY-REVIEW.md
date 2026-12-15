# API Security Review — 2026-12-15

## Scope and method

Read-only source review of the feature branch `safety/production-readiness-guards` covering:

- `server.ts` middleware order and API router mounting
- `server/auth.ts` token verification and role authorization
- `server/routes/api.ts` legacy API routes
- `server/routes/fees.ts` fee-management router
- `server/routes/documentsV2.ts` document routes
- `server/routes/progression.ts` academic progression routes
- Frontend API base URL configuration

No database was connected, no application server was started, and no institutional data was accessed.

## Route exposure classification

### Intentionally public routes

The following endpoints are part of the public website/admissions experience. Their URLs are visible to browser clients by design; the security boundary is server-side validation and the data each endpoint returns.

- Authentication: `POST /api/v1/auth/login`, `POST /api/v1/auth/register-applicant`, `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password`.
- Public institution catalogue: `GET /api/v1/academics/schools`, `/academics/departments`, `/academics/programmes`, and `/academics/courses`.
- Public admissions configuration: `GET /api/v1/cms/supporting-documents`.
- Public admissions submission: `POST /api/v1/admissions/apply`.
- Guest supporting-document upload: `POST /api/v1/admissions/upload-guest-document`; document retrieval requires a valid authenticated owner/staff identity or the matching draft token.
- Public fee information: `GET /api/v1/finance/fee-schedules`.
- Public CMS content: `GET /api/v1/cms/news`, `/cms/news/:newsId`, `/cms/slides`, and `/cms/page-content`.
- Health: `GET /api/health`, limited to service readiness metadata.

### Restricted routes

The reviewed legacy API contains authentication middleware and role checks on administrative, student, finance, academic, attendance, results, audit and user-management operations, apart from the explicitly public endpoints above.

The separate `/api/v1/fees` router applies token authentication at router level and returns HTTP 503 unless `FEE_MANAGEMENT_ENABLED=true`. Individual catalog/schedule mutations require Bursary authority. Student fee/payment history routes resolve the requested student against the authenticated actor.

The document-v2 and academic-progression routers apply route-level authentication and role checks in the reviewed registrations.

## Implemented controls

### D1 — finance mutation integrity guard

- Client-supplied invoice settlement fields are rejected on invoice creation and update; invoice creation validates student ID, title and positive two-decimal amounts, and invoice amount updates reject invalid values.
- Invoices with any payment history, including a pending attempt, cannot have amount, student or session changed through ordinary invoice updates.
- Payment ledger records are immutable through the ordinary API.
- Invoice deletion is rejected when payment history exists.
- The guard fails closed if it cannot load state.
- Regression suite: `npm run test:finance-mutation-guard`.

### D2 — public settings allowlist

Unauthenticated users and authenticated non-institution-administrators receive only an explicit allowlist from `GET /api/v1/settings`. Bank account details, signatures and unrecognized/internal settings are not included. Only `SUPER_ADMIN` and `INSTITUTION_ADMIN` receive the full settings record.

Regression suite: `npm run test:public-api-guard`.

### D3 — public endpoint request limits

Process-local fixed-window limits are applied to login, password reset, applicant registration, admissions submission and guest document upload.

Regression suite: `npm run test:public-request-rate-limit`.

**Important limitation:** the in-process rate limiter is defence in depth for a single process. It is not a shared/distributed store and does not replace hosting-edge, reverse-proxy or shared-store rate limiting in production.

## Payment safety status

- Legacy online settlement routes remain blocked with HTTP 503 while verified provider integration is unavailable.
- The acceptance-fee mock settlement service fails closed.
- New fee-management routes remain disabled unless the feature flag is explicitly enabled.
- No payment gateway/provider has been verified or configured as part of this source review.
- Manual payment recording must remain an authorized Bursary reconciliation process with supporting evidence and an auditable record.
- Do not enable fee management or online settlement until provider verification, transaction idempotency, amount/currency/student/invoice matching, callback signature validation, replay rejection and end-to-end tests are complete.

## Remaining security work

1. Complete field-level review and automated authorization tests for every route, including object ownership and role-to-resource scope.
2. Add hosting-edge/shared rate limiting and production monitoring for authentication and admissions endpoints.
3. Review password policy, account recovery delivery, session revocation, token storage and credential rotation.
4. Review upload malware scanning, storage permissions, retention and backup policy; current upload validation checks file signatures and size but is not a malware-scanning control.
5. Complete CSRF/CORS/security-header and content-security-policy review for the actual hosting topology.
6. Complete the SQLite-local and MySQL-production persistence adapter work. SQLite and MySQL state-store components have isolated CI tests, and the main database engine now has adapter integration in progress. PostgreSQL-specific fee services remain disabled pending a MySQL port and full validation.
7. Complete independent penetration testing, functional UAT, backup/restore and institutional sign-off.

## Verification boundary

The database-free regression tests and CI build are evidence for the implemented source-level controls only. They do not establish production runtime security, payment gateway correctness, MySQL compatibility, operational monitoring, disaster recovery, or institutional approval.

The pull request must remain draft and unmerged until the outstanding work and release gates are completed.
