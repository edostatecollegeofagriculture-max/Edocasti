# EDOCASTI Neon + Cloudinary migration

## Target architecture

- The complete EDOCASTI application uses Neon PostgreSQL as its primary structured-data store.
- Cloudinary stores uploaded binary media (images, scans, attachments, generated document files where appropriate).
- PostgreSQL stores relational records, authorization data, audit events, and Cloudinary asset metadata (provider, asset/public ID, resource type, format, byte size, checksum, ownership, visibility, and lifecycle status).
- The local SQLite database remains an immutable migration/rollback source until reconciliation and acceptance tests pass. It is not a second writable source of truth after cutover.
- Render is the eventual application host. This branch first targets safe local integration and repeatable staging validation.

## Safety boundaries

- Work only against the confirmed test Neon database `edocasti_paystack_test` and the restricted role `edocasti_preview_app`.
- Never embed database, JWT, or Cloudinary credentials in source, fixtures, logs, GitHub Actions output, or committed environment files.
- Do not broaden the restricted Neon role simply to make the legacy state-store work.
- No automatic startup migrations. Schema changes are explicit, reviewed, checksummed, and run as a separate operator action.
- No live Paystack activity. Keep payment simulation disabled unless a dedicated isolated mock/test suite explicitly enables it.
- Do not change Production environment variables, production databases, or the live Paystack configuration.
- Do not overwrite, delete, or rewrite the user's local SQLite database or local uncommitted files.

## Repository findings on `document-studio`

1. `server/db.ts` selects SQLite by default in development. Its PostgreSQL state adapter loads and writes one singleton `ecasti_application_state` JSONB document with a revision counter. That is durable PostgreSQL storage, but it is not a normalized relational model for the whole application.
2. `server/services/migrations.ts` has an explicit allowlist. Migrations 006-010 are documented as deferred pending migration of academic progression and other data paths. The current allowlist is not a complete schema rollout.
3. `database/migrations/010_core_entities_and_legacy_finance.sql` defines core relational entities including users, schools, departments, programmes, courses, admissions and students, with further finance structures in the migration.
4. `database/migrations/011_staging_durable_application_state.sql` adds the JSONB state envelope for staging compatibility. It must not be mistaken for completion of the relational migration.
5. `server/productionReadiness.ts` currently requires the MySQL adapter in production and rejects PostgreSQL state persistence. This policy must be redesigned only after the PostgreSQL implementation and acceptance coverage are complete.
6. `server.ts` invokes the migration runner on PostgreSQL startup before initializing the persistent store. This must not be used as an implicit migration mechanism for the test database.
7. `server/app.ts` mounts multiple API routers. The application contains stateful paths that still read and mutate `db.getState()`; changing only the connection string cannot move those modules to relational PostgreSQL.
8. The inspected server tree contains no Cloudinary SDK integration or dedicated Cloudinary media service. A secure media layer and upload route integration are required.

## Workstreams and exit criteria

### A. Complete domain/schema inventory
- Enumerate every persisted collection, nested entity, ID relationship, uniqueness rule, and authorization boundary in the current application state and route/service layer.
- Map each collection to a normalized PostgreSQL table or justified JSONB value with explicit ownership and validation.
- Identify existing relational migrations and reconcile duplicate/overlapping migration files before enabling any migration.
- Exit: reviewed data dictionary and migration dependency graph; no inferred or silently discarded fields.

### B. PostgreSQL schema and repository layer
- Build additive, versioned migrations for all required domains: identity/roles/permissions; institution hierarchy; admissions; student lifecycle; registration; curriculum; attendance where present; assessments/results/progression; fees/obligations/allocations; finance; payment provider attempts/settlement; document requests/issuance; settings; audit/history; and supporting workflow entities.
- Use transactions, foreign keys, unique constraints, indexes, and explicit deletion policies.
- Implement repository contracts and replace direct state mutations module by module.
- Enforce tenant/institution scope and role checks at the service/API boundary; database grants must be least-privilege.
- Exit: every production route uses PostgreSQL repositories, with no writable JSON/SQLite fallback in hosted mode.

### C. Data migration and reconciliation
- Build a read-only preflight first, then a separately invoked migration that takes a consistent SQLite snapshot and preserves source IDs.
- Make imports idempotent and transactional by domain; retain source-to-target mapping and an audit report.
- Reconcile per-table row counts, foreign-key orphans, unique collisions, financial totals, payment allocations, academic results, and file references.
- Exit: signed-off reconciliation report and tested rollback procedure. Never infer success from a successful SQL insert alone.

### D. Cloudinary media service
- Add the official Cloudinary SDK behind a server-only adapter.
- Upload through authenticated server endpoints; validate MIME type, size, allowed resource type, ownership, and role before upload.
- Use private/authenticated delivery or short-lived signed URLs for sensitive student documents; do not expose permanent public URLs for private records.
- Store Cloudinary asset identifiers and metadata in PostgreSQL; use signed deletion and cleanup workflows.
- Exit: upload, authorized retrieval, denied unauthorized retrieval, replacement, deletion, and orphan cleanup tests.

### E. Local integration and acceptance
- Keep local SQLite unchanged as the migration source.
- Configure local secrets through an ignored `.env` file or environment variables; commit only a placeholder example.
- Start local API with an explicit PostgreSQL adapter only after schema, repositories, and required data have been verified.
- Run the full existing suite plus PostgreSQL integration and Cloudinary mocked/integration tests.
- Exit: health check confirms the expected test database, all domain acceptance tests pass, and payment safeguards remain fail-closed.

## Current implementation status

This branch is an architecture and safety baseline only. It does not yet claim full relational PostgreSQL support, Cloudinary support, a completed SQLite import, or production readiness. No Neon schema, Neon data, local SQLite data, production setting, or payment provider configuration is modified by this document.


## Initial domain inventory (exported frontend domain types)

The shared domain model currently exports 46 types/interfaces. These are discovery inputs, not a final one-type-per-table schema. Several should become normalized child tables or lookup/reference tables; some are value objects or snapshots and may remain JSONB where justified.

- Identity and institution: `UserRole`, `User`, `School`, `Department`, `InstitutionSettings`.
- Programme and curriculum: `CertificationLevel`, `Programme`, `Course`, `AcademicPeriod`, `AcademicStage`, `ProgrammeAcademicStructure`.
- Admissions and applicant records: `AdmissionApplication`, `ApplicantDocument`, `SupportingDocumentConfig`, `ScreeningHistoryEntry`, `OLevelSitting`, `ApplicationAcademicDetails`, `ApplicationPaymentDetails`, `NextOfKinDetails`.
- Student lifecycle and academic records: `Student`, `CourseRegistration`, `AssessmentResult`, `ResultModerationEntry`, `ProgressionHistoryEntry`, `AdvancementRequest`, `AttendanceSession`, `ResultComplaint`, `ComplaintType`, `ComplaintStatus`.
- Finance and fees: `FeeSchedule`, `Invoice`, `PaymentTransaction`, `FeeWaiver`, `FeeLedgerItem`, `StudentFeeSummary`, `BulkAdvanceResultItem`, `BulkAdvanceSummary`.
- Documents, audit and support: `IssuedDocument`, `AuditLog`, `SupportTicket`.
- Public/institutional content: `NewsArticle`, `HeroSlide`, `CalendarHighlight`, `FaqItem`, `CustomPageSection`, `PageContent`.

The shared types are not a complete persistence inventory: server routes and services may persist additional fields or internal records. The next audit must inspect every property read/written by `db.getState()`, `db.saveState()`, and direct SQLite operations, then reconcile those findings with the migration SQL and the existing local SQLite schema.

## Existing migration files discovered

The migration directory contains:
- 001 fee management schema
- 002 fee audit logs
- 003 fee schedule amount snapshot
- 004 admission activation ledger
- 005 payment allocation scope
- 006 academic progression foundation
- 007 management-pass trigger correction
- 008 progression history actor
- 009 authoritative academic results
- 010 core entities and legacy finance
- 010 core entities and legacy finance rerun-safe review variant (must be reviewed as a duplicate/alternative, not automatically applied)
- 011 staging durable application-state JSONB envelope
- 012-016 document fee catalog and designation changes
- 017 Paystack provider attempts
- 018 PostgreSQL auth sessions and reset tokens
- 019 PostgreSQL clearance records and corrections
- 020 append-only fee status corrections

Migration 010's rerun-safe review variant must be reconciled with the canonical 010 before any full migration plan is executable. Migration 011 is a compatibility envelope and is not the target normalized schema.

## Route/service areas discovered

Current server route modules: `api`, `documentsV2`, `fees`, `paystack`, `postgresAuth`, `progression`, and `studentClearance`.

Current server service modules include admissions/reset, demo data, fee and payment workflows, payment provider mode/settlement, Paystack, progression, registration eligibility, student clearance/PDF, student finance, and MySQL/SQLite-specific fee repositories. Each must be mapped to a PostgreSQL repository or an explicitly stateless service before cutover.
