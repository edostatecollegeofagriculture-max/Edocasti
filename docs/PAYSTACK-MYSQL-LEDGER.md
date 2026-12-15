# Paystack and MySQL relational fee ledger

## Implemented flow

For the MySQL adapter, student Paystack checkout now targets a row in `student_fee_obligations` rather than the legacy JSON/application-state invoice ledger.

1. The authenticated student requests checkout for an obligation ID.
2. The backend loads the obligation by both obligation ID and authenticated student ID.
3. The backend uses the current database balance as the checkout amount; the browser cannot choose the amount.
4. The backend creates a durable `payment_provider_attempts` row with a unique provider reference and idempotency key before creating the external checkout.
5. The backend stores the Paystack authorization URL and access code.
6. The authenticated verification route and signed webhook both independently retrieve the transaction from Paystack.
7. The backend validates reference, amount, currency, customer email and test/live domain against the stored attempt.
8. A MySQL transaction locks the provider attempt and fee obligation, then creates the payment and allocation, updates the obligation, marks the attempt verified and writes the audit record.
9. A repeated verification returns the existing payment rather than allocating it again.

The Student Portal's `/finance/my-fee-summary` response reads MySQL obligations and payment allocations when the MySQL adapter is active. Acceptance-fee checkout uses the obligation identified by the unique catalog fee code `ACCEPTANCE_FEE`. Admission obligation generation now rejects published schedules that omit this compulsory, one-time fee item. The Student Portal profile and ID-card gate derive acceptance status and compulsory balances from relational obligations. Local SQLite/JSON payment simulation and the legacy ledger path remain separate.

## MySQL schema change

Review and apply `database/mysql/003_paystack_provider_attempts.sql` only after a verified backup and explicit deployment approval. Startup migrations remain disabled. The application does not run this SQL automatically.

The migration references the existing `student_fee_obligations` and `student_payments` tables from `002_fee_management_schema.sql`. Apply and verify the fee-management schema first.

## Required production controls

Production Paystack remains fail-closed unless all production configuration checks pass, including:

- `PAYSTACK_ENABLED=true`
- `PAYSTACK_MODE=live`
- `PAYSTACK_SECRET_KEY` is a live secret held only by the server
- `PAYSTACK_WEBHOOK_SECRET` is configured server-side
- `PAYSTACK_CALLBACK_URL` uses HTTPS
- `PAYSTACK_LIVE_PAYMENTS_APPROVED=true`
- `PAYSTACK_MYSQL_LEDGER_APPROVED=true`

The last approval must not be enabled until the deployment team has applied and verified the MySQL schema, tested real Paystack test-mode callbacks/webhooks against the target environment, and completed institutional acceptance testing.

## Current scope limitations

This integration covers individual MySQL fee obligations represented in `student_fee_obligations`. It does not automatically import legacy application-state invoices or CMS acceptance-fee settings into the relational catalog.

- Legacy invoice checkout is rejected on the MySQL Paystack route.
- The admissions applicant acceptance-fee action remains fail-closed; applicant-entered transfer references cannot mark it paid.
- The Bursary must create a compulsory, one-time catalog item with fee code `ACCEPTANCE_FEE` and include it in every applicable published admission schedule. Admission obligation generation rejects schedules that omit it.
- Student profile and ID-card eligibility now use relational acceptance-fee and compulsory-obligation balances.
- Transcript/final-certificate document fee obligations are not yet integrated. MySQL document eligibility, issued-document access, and document generation therefore fail closed rather than trusting legacy invoice status.
- Fee-management administration remains subject to the existing production readiness control, which currently requires `FEE_MANAGEMENT_ENABLED=false`; catalog and schedule setup must therefore be explicitly approved and completed through the controlled deployment process before enabling payments.
- No production database migration, live Paystack transaction, or deployment is performed by these code changes.

Do not remove the production approval gate until those remaining workflows are integrated and verified.
