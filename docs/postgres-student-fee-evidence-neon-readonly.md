# PostgreSQL student fee evidence — Neon read-only integration test

This test executes the real `PostgresStudentFeeEvidenceRepository` SQL against the separately created Neon test database. It is deliberately separate from `test:all` because it requires an explicitly configured remote test endpoint.

## Safety properties

- Accepts only the Neon endpoint hostname explicitly supplied in `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_HOST`.
- Requires the exact database name `edocasti_paystack_test` and the exact role supplied in `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_USER`.
- Uses only `EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL`; it never falls back to `DATABASE_URL`.
- Requires explicit disposable-branch acknowledgement and certificate-verified TLS.
- Starts PostgreSQL sessions with `default_transaction_read_only=on`; it also checks that PostgreSQL reports read-only transactions.
- Checks the real table/column inventory before calling the repository.
- Uses only a synthetic student identifier beginning `integration-`, if one exists. Otherwise it uses a fixed schema-probe identifier that should return empty collections.
- Does not run migrations, create/drop objects, insert/update/delete records, reset schemas, call Paystack, or access production.
- Does not print the connection string, password, or selected student identifier.

## Required PowerShell environment

Use the same dedicated Neon test connection details previously used for the isolated Paystack repository integration test. Set these in the local PowerShell session only; never paste the connection string or password into chat:

- `EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL`: connection URL for the dedicated `edocasti_paystack_test` Neon database.
- `EDOCASTI_PAYSTACK_NEON_TEST_ALLOW_REMOTE`: exactly `I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_TEST_BRANCH`.
- `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_HOST`: exact Neon endpoint hostname, without a scheme or port.
- `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_DATABASE_NAME`: exactly `edocasti_paystack_test`.
- `EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_USER`: exact database role name.

The connection URL must include `sslmode=require` or `sslmode=verify-full`. If `channel_binding` is present, it must be `require`.

## Run

```powershell
npm run test:postgres-student-fee-evidence-neon-readonly
```

A successful result confirms that the current repository SELECT statements and row mapping execute against the actual disposable Neon schema. It does not certify the wider application for PostgreSQL production use, and it does not authorize a production migration or Vercel deployment.
