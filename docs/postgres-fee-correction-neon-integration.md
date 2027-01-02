# Disposable Neon fee-correction integration test

This is a destructive-schema test harness by design, but it refuses to run unless the target is a separately confirmed, empty, disposable Neon database. It never reads `DATABASE_URL`, never targets the existing `edocasti_paystack_test` database, and must not be pointed at production.

## Prepare an isolated target

Create a **new disposable Neon branch** and an empty database named:

`edocasti_fee_correction_test`

Use a dedicated test role with permission to create the schema and test trigger/function. Do not reuse a production branch, production role, or the existing Paystack test database. Record the exact endpoint hostname and role name from Neon.

If the Neon password previously pasted into chat has not already been rotated, rotate it before creating the test connection string. Keep the new connection string in your local environment only; do not paste it into chat or commit it.

## PowerShell environment

Set these in the same PowerShell window. Replace the placeholders locally; never send their values here.

```powershell
$env:EDOCASTI_FEE_CORRECTION_NEON_TEST_ALLOW_REMOTE = "I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_TEST_BRANCH"
$env:EDOCASTI_FEE_CORRECTION_NEON_TEST_DATABASE_URL = "<new disposable Neon connection string with sslmode=require>"
$env:EDOCASTI_FEE_CORRECTION_NEON_TEST_EXPECTED_HOST = "<exact Neon endpoint hostname>"
$env:EDOCASTI_FEE_CORRECTION_NEON_TEST_EXPECTED_USER = "<exact dedicated test role>"
$env:EDOCASTI_FEE_CORRECTION_NEON_TEST_EXPECTED_DATABASE_NAME = "edocasti_fee_correction_test"
```

The script independently checks the expected host, database, role, TLS, writable session and that the database contains no public tables. It exits before creating schema if any check fails.

## Run

```powershell
npm run test:postgres-fee-correction-neon-integration
```

The test applies only these reviewed migrations to that confirmed empty disposable database: 001, 002, 010, 017, 019 and 020. It creates synthetic fee fixtures, verifies reset/attempt/correction/audit atomicity, confirms correction history rejects update/delete, and deliberately causes an audit failure to verify rollback.

Synthetic rows and test schema are intentionally left in this disposable database for inspection. Delete the entire disposable Neon branch after reviewing results if it is no longer needed.

This integration command is intentionally excluded from `test:all`; it requires an explicit remote database target and performs schema creation. No production database, production deployment, live Paystack transaction or production migration is involved.
