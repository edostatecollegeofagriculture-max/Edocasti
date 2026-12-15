# Paystack and MySQL relational fee ledger

## Implemented payment and document-fee flow

For the MySQL adapter, student Paystack checkout targets a row in `student_fee_obligations`, not the legacy JSON/application-state invoice ledger.

1. The authenticated student requests checkout for an obligation ID.
2. The backend resolves the obligation by both obligation ID and authenticated student ID.
3. The backend uses the current relational balance; the browser cannot choose the amount.
4. The backend creates a durable `payment_provider_attempts` row with unique provider reference and idempotency key before creating external checkout.
5. The backend stores the Paystack authorization URL and access code.
6. The authenticated verification route and signed webhook independently retrieve the transaction from Paystack.
7. The backend validates reference, amount, currency, customer email and test/live domain against the stored attempt.
8. A MySQL transaction locks the provider attempt and obligation, creates the payment and allocation, updates the obligation, marks the attempt verified, updates a linked document request when applicable, and writes the audit record.
9. Repeated verification returns the existing payment rather than allocating it again.

The Student Portal fee summary and payment history read MySQL obligations and allocations. Acceptance-fee checkout uses the unique catalog fee code `ACCEPTANCE_FEE`. Admission obligation generation rejects published schedules that omit this compulsory, one-time fee item. Student profile and ID-card eligibility derive acceptance status and compulsory balances from relational obligations.

### Transcript and final-certificate requests

The Bursary must designate active compulsory catalog items using:

- `TRANSCRIPT_PROCESSING_FEE`
- `FINAL_GRADUATION_CERTIFICATE_FEE`

The Registrar document-generation endpoint creates a durable `student_document_requests` row and a matching `DOCUMENT_REQUEST` fee obligation. The fee amount is read from the active Bursary catalog; the client cannot submit or override it. The generated document remains locked until its linked obligation is fully settled.

Each transcript request has its own obligation and provider payment reference, so a student may request another transcript after the previous request is paid and released. A final-certificate request is unique per student. Final-certificate generation additionally requires the Registrar graduation status and the relational acceptance-fee and compulsory-fee gates to pass.

The Student Portal displays the document-fee obligation in its normal fee ledger. Paystack checkout, verification and webhook settlement use the same backend obligation validation and atomic allocation path as other fees. A successful settlement releases only the matching document request; stale legacy invoice statuses do not unlock MySQL documents.

## MySQL schema changes

Apply the reviewed schema files manually, in order, only after a verified backup and explicit deployment approval:

1. `database/mysql/001_application_state.sql`
2. `database/mysql/002_fee_management_schema.sql`
3. `database/mysql/003_paystack_provider_attempts.sql`
4. `database/mysql/004_document_fee_requests.sql`

Migration 004 adds the per-request document ledger and extends the obligation source constraint to include `DOCUMENT_REQUEST`. It deliberately does not weaken the one-time fee uniqueness guard. Each document request uses a request-specific obligation session key and a per-request `PER_SESSION` snapshot so repeated transcript requests remain separately billable.

Startup migrations remain disabled. The application does not execute these SQL files automatically. Use `npm run db:fingerprint:mysql-schemas` to record the reviewed SHA-256 values before and after a deployment rehearsal.

## Required production controls

Production Paystack remains fail-closed unless all production configuration checks pass, including:

- `PAYSTACK_ENABLED=true`
- `PAYSTACK_MODE=live`
- `PAYSTACK_SECRET_KEY` is a live secret held only by the server
- `PAYSTACK_WEBHOOK_SECRET` is configured server-side
- `PAYSTACK_CALLBACK_URL` uses HTTPS
- `PAYSTACK_LIVE_PAYMENTS_APPROVED=true`
- `PAYSTACK_MYSQL_LEDGER_APPROVED=true`

The last approval must not be enabled until all four MySQL schema files are applied and verified, test-mode callbacks/webhooks are exercised against the target environment, document fee catalog items and acceptance schedules are configured, and institutional acceptance testing is complete.

## Operational boundaries

- Applicant-entered acceptance-fee transfer references cannot mark an application paid or activate a student.
- Legacy invoice checkout is rejected on the MySQL Paystack route.
- The Bursary must designate the compulsory, one-time `ACCEPTANCE_FEE` item and include it in every applicable published admission schedule.
- Document fees must be active and compulsory in the catalog. Missing, inactive or invalid catalog items fail closed.
- Fee-management administration remains subject to the production readiness control, which currently requires `FEE_MANAGEMENT_ENABLED=false`. Catalog and schedule setup must be completed through the approved controlled process before enabling payments.
- Local SQLite/JSON payment simulation is development/test-only and is not a Paystack transaction.
- No production database migration, live Paystack transaction, or deployment is performed by these code changes.
