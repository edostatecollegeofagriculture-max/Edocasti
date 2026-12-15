# EDOCASTI B7 — Migration-by-migration SQL source review

Review date: 2026-12-15  
Review type: Read-only repository/source review  
Disposition: REVIEW COMPLETED — DBA / institutional approval PENDING  
Execution status: No SQL executed; no database connected.

## 1. Scope and boundaries

Reviewed the current migration runner, all numbered SQL migration files 001–012, the Migration 010 rerun-safe review draft, the Migration 010 static review record, and the institutional handover/sign-off records.

The current startup allowlist in `server/services/migrations.ts` contains:

- 001 fee management schema
- 002 fee audit logs
- 003 fee schedule amount snapshot
- 004 admission activation ledger
- 005 payment allocation scope
- 011 staging durable application state
- 012 document fee catalog codes

Migrations 006–010 are explicitly deferred by the runner. This review does not recommend changing that allowlist.

No application was started. No database, Neon service, Render environment, local disposable database, institutional data, or production resource was accessed. No SQL was executed and no deployment or merge was performed.

## 2. Executive disposition

| Migration / component | Static review disposition | Main condition before approval |
|---|---|---|
| Runner | CHANGES REQUIRED | Add startup migration serialization; strengthen legacy-schema backfill validation; correct unsafe checksum-recovery guidance |
| 001 | CONDITIONAL | Confirm allocation totals/overpayment are enforced transactionally and tested under concurrency |
| 002 | CONDITIONAL | Confirm DB role/ownership and operational controls around audit-trigger bypass |
| 003 | CONDITIONAL | Approve lock/duration and backup plan for the full-table backfill; document one-time execution |
| 004 | CONDITIONAL | Confirm retry/attempt semantics and timestamps in service workflow |
| 005 | CONDITIONAL | Confirm nullable scope semantics and application validation |
| 006 | DEFERRED — NOT APPROVED | Independent academic policy, authorization, concurrency, and full workflow review |
| 007 | DEFERRED — NOT APPROVED | Verify dependency on 006 and regression coverage of the corrected trigger |
| 008 | DEFERRED — NOT APPROVED | Confirm legacy rows and actor attribution policy |
| 009 | DEFERRED — NOT APPROVED | Fix/resolve result-view freshness exposure and concurrent event sequencing |
| 010 original | DEFERRED — NOT APPROVED | Preserve original; use only separately approved reviewed artifact after institutional sign-off |
| 010 review draft | CONDITIONAL STATIC / DISPOSABLE TEST EVIDENCE | Full schema-definition comparison and outstanding institutional source-data/destination approvals |
| 011 | CONDITIONAL | Consider JSON object-type constraint; confirm singleton initialization and recovery procedure |
| 012 | CONDITIONAL | Confirm invoice/catalog identity semantics and fee-code ownership/uniqueness policy |

This is a source-level engineering review, not a signed DBA review, data-protection assessment, academic policy approval, or release authorization.

## 3. Cross-cutting migration-runner findings

### B7-F1 — concurrent startup migration race (HIGH)

The runner reads the migration ledger, computes pending migrations, and applies them without an evident PostgreSQL advisory lock or equivalent cross-process serialization. Two application instances starting together can both observe the same migration as pending. The first may commit; the second may then fail on duplicate DDL or the ledger primary key. This can produce a failed startup even where the first instance successfully applied the migration.

**Required action:** implement a database-scoped migration lock held for the complete ledger-read/backfill/apply sequence, with guaranteed release; add a two-runner integration test proving one serialized application and a clean no-op second runner. Do not enable multi-instance startup migrations before this is addressed and tested.

### B7-F2 — backfill evidence is shallow for migrations 001–005 and 012 (HIGH)

For most allowlisted migrations, `BACKFILL_EVIDENCE` checks only selected table/column existence. It does not verify the complete expected columns, types, constraints, indexes, triggers, or definitions before recording the migration as backfilled. A partial or incompatible schema could therefore be marked as applied based on a small amount of evidence. Migration 011 has a stronger structural validation path, but that stronger standard is not applied consistently to the other migrations.

**Required action:** define per-migration structural fingerprints or comprehensive catalog assertions and test both matching and deliberately incompatible partial schemas. A table-name match alone must not be accepted as proof of a complete migration.

### B7-F3 — checksum-drift recovery text is unsafe (HIGH)

On checksum mismatch, the runner's error message suggests manually removing the `schema_migrations` row. Removing a ledger record can cause a previously applied, non-idempotent migration to be treated as pending and run again.

**Required action:** replace this suggestion with a fail-closed instruction requiring a reviewed reconciliation/repair plan. Never delete a migration ledger row as a routine checksum-drift remedy.

### B7-F4 — ledger bootstrap and backfill are not one atomic operation (MEDIUM)

The ledger table is created before migration application, and backfill records are written separately from the schema inspection that justified them. A failure can leave the ledger table present or leave partial ledger progress. Individual migration DDL and its applied ledger row are transactionally coupled in `applyMigration`, which is positive, but ledger bootstrap/backfill have a different boundary.

**Required action:** document and test recovery from interrupted bootstrap/backfill. Coordinate this with the migration lock and structural validation work.

### B7-F5 — transaction wrapper handling requires regression coverage (MEDIUM)

The runner strips only an outer standalone BEGIN/COMMIT wrapper so it can keep migration DDL and its ledger insert in one transaction. This is a useful control, but it is a custom SQL text transformation.

**Required action:** retain tests for leading comments/whitespace, missing or duplicate wrappers, and nested procedural blocks; verify that no internal transaction boundary can escape the runner's transaction.

## 4. Migration-by-migration findings

### 001 — fee management schema

Positive controls:
- Positive-amount and non-negative balance checks.
- Obligation amount/balance/status consistency checks.
- Unique student/fee/session and one-time fee constraints.
- Foreign keys use RESTRICT for fee/payment relationships.
- Payment idempotency key and receipt number are unique.

Findings:
- The schema does not itself enforce that the sum of allocations for a payment is no greater than the payment amount, or that cumulative allocations do not exceed an obligation's remaining balance. These are cross-row invariants and need transactionally safe service logic or database-side enforcement.
- The migration intentionally leaves student/programme identifiers without foreign keys while those entities remain in the JSON store; this dependency must be revisited during relational cutover.
- The SQL is not rerun-safe as written; it relies on the migration ledger and transaction.

Required evidence: concurrent allocation/overpayment tests, service transaction review, and a documented reconciliation rule.

### 002 — fee audit logs

Positive controls:
- Structured JSONB details constrained to objects.
- Action/resource fields cannot be blank.
- UPDATE, DELETE and TRUNCATE protection triggers are installed.

Findings:
- Trigger-based immutability is not an absolute security boundary against table owners, superusers, or privileged operators able to disable triggers or alter schema. Access roles and privileged-operation auditing remain necessary.
- The migration does not itself define a restricted application role or grants.

Required evidence: least-privilege grants/ownership review, privileged-operation monitoring, and audit retention policy approval.

### 003 — fee schedule amount snapshot

Positive controls:
- Existing schedule item amounts are backfilled from the fee catalog.
- The migration aborts if any snapshot remains NULL.
- The final column is NOT NULL and positive.

Findings:
- The UPDATE can touch the full schedule-items table, and the ALTER operations require locks. Execution duration and lock impact are unknown without representative staging-scale evidence.
- It is a one-time migration, not rerun-safe; duplicate column/constraint creation will fail if ledger state is lost or manually altered.

Required evidence: approved maintenance window, backup/restore checkpoint, table-size/lock assessment, and tested failure recovery.

### 004 — admission activation ledger

Positive controls:
- Application ID is the primary key.
- Attempts cannot be negative.
- Status/completion timestamp consistency is constrained.

Findings:
- Student/application/programme IDs intentionally have no foreign keys while their authoritative records remain in the JSON store.
- Retry ownership, duplicate activation behavior, and whether FAILED rows can safely be retried are service-level semantics, not fully established by this DDL.
- `activated_at` defaults at row creation, including PENDING rows; confirm that the field name and downstream meaning match actual activation semantics.

Required evidence: retry/idempotency tests and approved operational semantics for PENDING/FAILED/COMPLETED.

### 005 — payment allocation scope

Positive controls:
- Adds nullable allocation category and fee catalog reference.
- Prevents both scope fields being populated simultaneously.

Findings:
- Both fields may be NULL. Confirm that this is an intentional legacy/unscoped state and that new payment paths validate the required scope.
- The new fee catalog reference uses RESTRICT; no data backfill is performed.

Required evidence: API validation tests for all allowed/forbidden scope combinations and legacy-record handling.

### 006 — academic progression foundation (DEFERRED)

Positive controls:
- Extensive CHECK constraints, foreign keys, append-only triggers, controlled transition functions, and history linkage.
- SQL comments correctly state that the backend must independently enforce Rector authorization.

Findings:
- This is a large, tightly coupled migration with many tables, functions, triggers and later ALTER TABLE constraints. It is not rerun-safe as written.
- Database constraints validate the shape of a management-pass decision but cannot authenticate that `approved_by` is the Rector. The backend must bind the actor to a trusted authenticated identity and enforce role authorization; client-supplied identity values are insufficient.
- Academic eligibility depends on authoritative results and application workflows. The migration itself cannot establish that those business rules are correctly implemented or that historical records satisfy them.
- Append-only triggers do not replace privileged-role separation and privileged DDL auditing.
- The progression/history deferred constraint triggers and multi-step transition logic require concurrency and transaction-order tests.

Required evidence: academic policy owner approval, independent SQL and backend authorization review, migration dependency map, synthetic transition tests, concurrency tests, and rollback/restore proof. Keep deferred.

### 007 — management-pass trigger correction (DEFERRED)

Positive controls:
- Replaces the function with an explicit progression lookup and history-match check.
- Uses a row lock while reading the progression record.

Findings:
- Depends on tables and the trigger function context created by 006; it is not a standalone migration.
- Its behavior must be tested against all management-pass paths, including concurrent approval and progression updates.
- It is not in the startup allowlist.

Required evidence: apply-order proof after 006, regression tests for the original ambiguity, and Rector authorization tests at the service boundary. Keep deferred.

### 008 — progression history actor (DEFERRED)

Positive controls:
- Adds actor attribution without rewriting existing history.
- Enforces a nonblank actor for new history events.
- Requires the management-pass actor to match the approver.

Findings:
- Existing history rows remain without a required actor; this is intentional for compatibility but means historical actor completeness is not established.
- The trigger's DROP/CREATE replacement must be applied transactionally and in the correct dependency order after 006.
- The database still cannot prove that the supplied actor ID belongs to an authenticated, authorized session.

Required evidence: historical null policy, actor authentication/authorization tests, and migration-order tests. Keep deferred.

### 009 — authoritative academic results (DEFERRED)

Positive controls:
- Separates result attempts from append-only events.
- Constrains event names, event reason for invalidation/cancellation, and published score mutation.
- Provides a sync-status record and an authoritative-results view.

Findings:
- **Freshness gate gap:** the view `academic_authoritative_published_results` returns published rows without joining/checking `academic_result_source_sync.is_complete` or a freshness threshold. The comment tells consumers to check freshness, but the view itself does not enforce it. A consumer that queries the view directly could treat results as authoritative while synchronization is incomplete or stale.
- **Concurrent event sequencing:** the transition trigger reads the latest event without an explicit per-attempt lock or a uniqueness rule that serializes the next event. Concurrent inserts for one attempt may both observe the same prior event and attempt the same next transition.
- Score arithmetic/range consistency (for example, total score relative to CA and exam components and institutional score limits) is not enforced by these table constraints; confirm the authoritative validation layer and tests.
- The initial sync-row INSERT is not idempotent if the SQL is manually rerun; normal one-time ledger execution is assumed.
- The migration depends on the append-only trigger function created in 006 and therefore cannot be enabled independently.

Required action: design and test a freshness-enforcing access path, serialize per-attempt event transitions, define score validation rules, and prove the dependency chain. Keep deferred.

### 010 — core entities and legacy finance (DEFERRED)

Positive controls:
- Creates additive tables and uses RESTRICT foreign keys.
- Retains legacy invoice/payment records separately from the new itemized fee subsystem.
- Uses TEXT for legacy date/time strings to avoid lossy conversion during initial import.

Findings:
- The original migration is not rerun-safe. The separate review draft adds guarded checks for five circular foreign keys but does not make every table, constraint and index definition fully idempotent.
- `CREATE TABLE IF NOT EXISTS` alone does not prove an existing same-named table has the expected columns/constraints.
- Legacy invoice checks do not enforce `amount_paid <= amount`; verify that historical data validation and application logic cover this.
- The handover tracker and sign-off remain REVIEW_REQUIRED / AWAITING REVIEW. Two source-data items, destination identification, collision review, independent approvals and explicit import authorization remain pending.
- Existing B5/B6 disposable evidence is limited to the review draft and object counts; it is not a complete schema-definition diff or an institutional authorization.

Required evidence: close the institutional tracker, independently verify source-data issues, review destination and collisions under separate authorization, compare full schema definitions on repeat, and obtain signed approvals. Keep deferred.

### 011 — staging durable application state

Positive controls:
- Singleton key constrained to 1.
- Revision must be positive.
- The runner has dedicated structural validation for an existing table before backfilling migration 011.

Finding:
- The `state` column is JSONB NOT NULL but does not constrain the top-level JSON value to an object. If the application contract requires a DatabaseState object, consider a CHECK using `jsonb_typeof(state) = 'object'` and test compatibility before any schema change.

Required evidence: validate singleton initialization, object-shape assumptions, revision behavior, and recovery/restore procedures in isolated staging-like tests.

### 012 — document fee catalog codes

Positive controls:
- Additive nullable fee_code field.
- Format check and partial unique index allow multiple NULL values while preventing duplicate assigned codes.
- Legacy invoice metadata is added only when the legacy invoice table exists.
- Does not seed fee prices.

Findings:
- No foreign key is added from legacy invoice snapshot identity to fee_catalog; confirm this is intentional for historical retention and that application validation verifies catalog identity when issuing new invoices.
- The migration assumes fee_catalog exists, which is satisfied by the current allowlist ordering after 001 but should be documented as a hard dependency.
- Confirm who owns assignment/change of stable fee codes and whether codes become immutable after invoice issuance.

Required evidence: catalog-code governance, invoice issuance tests, and migration dependency checks.

## 5. Migration 010 institutional handover status

The reviewed institutional tracker states REVIEW_REQUIRED. The sign-off document remains AWAITING REVIEW. It records pending source-data verification, destination review, collision review, independent approvals, and authorizing-officer decision. It explicitly says that the handover does not authorize database connection, destination inspection, SQL execution, or import.

The static review JSON for the Migration 010 draft reports no detected destructive statements, nine table declarations, fourteen index declarations, five guarded foreign-key blocks, and no database connection or SQL execution. This is useful static evidence, not institutional approval.

## 6. Required actions before B7 can be closed

1. Resolve B7-F1 through B7-F3 in the migration runner and add isolated integration tests.
2. Obtain independent DBA review of all migrations in the intended target scope, including full schema-definition comparison and dependency/order review.
3. Keep 006–010 out of the startup allowlist until academic/data migration work and explicit approvals are complete.
4. For 009, resolve the freshness-gate and concurrent-event-sequencing findings before any activation.
5. Confirm application-level transactional safeguards for payment allocations and the management-pass authorization boundary.
6. Complete the Migration 010 institutional handover tracker and signed authorization records before any destination inspection or import.
7. Record reviewer identity, role, date, findings disposition, and signed DBA/institutional approval in the assurance evidence.

## 7. Source references reviewed

| File | Git blob SHA |
|---|---|
| `server/services/migrations.ts` | `9786ae8a066d8ae867e44bd444f5152fed3e3875` |
| `database/migrations/001_fee_management_schema.sql` | `c672aaeb8656b9fc92f02e31083f6565c786e58f` |
| `database/migrations/002_fee_audit_logs.sql` | `7771b3f4b608e5c2aa2adf4a082e729bd8b066a7` |
| `database/migrations/003_fee_schedule_amount_snapshot.sql` | `3967c1f18bff7243aa006c90be7b8a9b30092348` |
| `database/migrations/004_admission_activation_ledger.sql` | `e85202cbaefecbbd7cf3ca64b026812be6fd2e51` |
| `database/migrations/005_payment_allocation_scope.sql` | `82af9e2ee027721fe43b9957ccb40fd9b73770e1` |
| `database/migrations/006_academic_progression_foundation.sql` | `bb546ca023d62d480384af805ceef248238f6e9b` |
| `database/migrations/007_fix_management_pass_trigger_ambiguity.sql` | `a7a4bcbc921fe764de300be92e3ca77b6a824336` |
| `database/migrations/008_progression_history_actor.sql` | `167d5b8be999e4fb9441881432a24fef57a1b083` |
| `database/migrations/009_authoritative_academic_results.sql` | `d6e808a80c1692d8d56ec1116edf51f802c38112` |
| `database/migrations/010_core_entities_and_legacy_finance.sql` | `0c2539f66b496f514ee921021b665f131f7529e3` |
| `database/migrations/010_core_entities_and_legacy_finance_RERUN_SAFE_REVIEW.sql` | `4b9489752ac2c8b9f99feee437c05a4e3bafc428` |
| `database/migrations/011_staging_durable_application_state.sql` | `2b216ae30cf40b16f1451689f7a2260ff4dc5a62` |
| `database/migrations/012_document_fee_catalog_codes.sql` | `a27868ec67ba1ad519be9b4c3966bf3ddc1a8a8f` |

## 8. Final B7 decision

**B7 source review: COMPLETED. B7 approval: PENDING.**

No migration is approved for production execution by this document. The current allowlist must remain unchanged until the runner findings are addressed, the relevant DBA and institutional reviews are signed, and the target database/environment is separately authorized.
