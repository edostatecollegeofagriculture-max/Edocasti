# EDOCASTI local development and test guide

## Supported local setup

- Windows PowerShell, macOS, or Linux.
- Node.js **22.13 or newer** and npm.
- Local development uses **SQLite** by default.
- The default local database file is `data/edocasti.sqlite`. Use a separate filename for a fresh test clone.
- Local simulated payments are optional and are not real Paystack transactions.
- Do not use production MySQL credentials or a production database for local testing.

## Fresh Windows clone (recommended)

Run this in PowerShell. It creates a separate working copy and does not overwrite an existing EDOCASTI folder or database.

```powershell
$ErrorActionPreference = 'Stop'

$RepoUrl = 'https://github.com/edostatecollegeofagriculture-max/Edocasti.git'
$WorkRoot = Join-Path $env:USERPROFILE 'Documents\Apps\EDOCASTI-LOCAL-TEST'

if (Test-Path -LiteralPath $WorkRoot) {
    throw "The test folder already exists. Nothing was changed: $WorkRoot"
}

git clone --branch main $RepoUrl $WorkRoot
if ($LASTEXITCODE -ne 0) { throw 'Git clone failed.' }

Set-Location $WorkRoot

node --version
npm --version

npm ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }

# Explicit local-only configuration. These values apply to this PowerShell
# session and do not create or change production credentials.
$env:NODE_ENV = 'development'
$env:EDOCASTI_DATABASE_ADAPTER = 'sqlite'
$env:EDOCASTI_DATA_FILE = 'data/edocasti-local-test.sqlite'
$env:EDOCASTI_PAYMENT_SIMULATION = 'true'
$env:PAYSTACK_ENABLED = 'false'

Write-Host 'Local adapter:' $env:EDOCASTI_DATABASE_ADAPTER
Write-Host 'Local data file:' $env:EDOCASTI_DATA_FILE
Write-Host 'Payment simulation:' $env:EDOCASTI_PAYMENT_SIMULATION
Write-Host 'Paystack enabled:' $env:PAYSTACK_ENABLED
```

If the folder already exists, stop and inspect it rather than deleting it or cloning over it. Keep the existing working copy and any existing database separate until its contents have been backed up and reviewed.

## Run automated local checks

From the cloned repository, in the same PowerShell session with the local environment variables set:

```powershell
$ErrorActionPreference = 'Stop'

$Tests = @(
    'test:production-readiness',
    'test:sqlite-state-store',
    'test:migration-runner-safety',
    'test:finance-mutation-guard',
    'test:public-api-guard',
    'test:public-request-rate-limit',
    'test:payment-provider-fail-closed',
    'test:paystack',
    'test:payment-settlement',
    'test:payment-provider-mode',
    'test:document-fee-catalog'
)

foreach ($Test in $Tests) {
    Write-Host "`n=== $Test ===" -ForegroundColor Cyan
    npm run $Test
    if ($LASTEXITCODE -ne 0) {
        throw "Test failed: $Test"
    }
}

Write-Host "`n=== TypeScript validation ===" -ForegroundColor Cyan
npm run lint
if ($LASTEXITCODE -ne 0) { throw 'TypeScript validation failed.' }

Write-Host "`n=== Production build verification (does not start production mode) ===" -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Production build failed.' }

Write-Host "`n[PASS] Local automated checks completed."
```

The MySQL 8.4 and PostgreSQL integration tests run in isolated GitHub Actions services. The latest merged PR checks passed those database integration workflows as well as TypeScript validation and the production build.

## Start the local application

In the same PowerShell session, run:

```powershell
npm run dev
```

The development server listens on `http://127.0.0.1:3000`. Open that address in a browser. In a second PowerShell window, check readiness:

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/health'
```

A ready local SQLite service should report `status: UP`, `database: SQLITE_CONNECTED`, and `persistentStateReady: true`.

Stop the development server with **Ctrl+C**. Do not run `npm start` for local development: that command sets `NODE_ENV=production` and invokes the production MySQL configuration gates.

## Test the payment flow safely

With the local development environment above:

- Sign in using a local development/test account.
- Use the Student Portal payment flow.
- The simulation option exercises server-side balance calculation, pending-attempt ownership checks, settlement consistency, receipt creation and audit recording.
- A simulation receipt is **not** proof of funds received. Do not use it for real student accounts, reconciliation, or institutional finance records.
- No Paystack credentials are required. `PAYSTACK_ENABLED=false` must remain set for this simulation.

Test admission, student fee display, acceptance-fee gating, ID-card eligibility, transcript/certificate request behavior, authorization roles, and document access. Use synthetic test records only.

## Local data and backups

The test clone stores its SQLite data in `data/edocasti-local-test.sqlite`. Stop the application before copying or backing up this file. Do not point `EDOCASTI_DATA_FILE` at an existing institutional JSON, SQLite, or production database file during a fresh test.

The SQLite test database can be reset only after confirming it is the isolated test file and making any backup you need. Never reset or delete an existing EDOCASTI data file to solve a local startup issue.

## TelaHosting production is a separate controlled deployment

The merge to `main` does **not** deploy the application or authorize production payments. Before TelaHosting go-live:

1. Confirm the TelaHosting Node.js runtime supports Node 22.13+ and the selected deployment mode supports the app's Express server process.
2. Create and verify a backup of the approved MySQL database.
3. Review and manually apply the four MySQL schema files in order: `001_application_state.sql`, `002_fee_management_schema.sql`, `003_paystack_provider_attempts.sql`, and `004_document_fee_requests.sql`.
4. Import/initialize the approved application state using the documented controlled data-migration procedure. Schema creation alone does not migrate the local SQLite data.
5. Set production environment variables on the server only: `NODE_ENV=production`, `EDOCASTI_DATABASE_ADAPTER=mysql`, `DATABASE_URL`, `EDOCASTI_EXPECTED_DATABASE_NAME`, `EDOCASTI_EXPECTED_DATABASE_HOST`, `MYSQL_SSL=true` for remote TLS connections, a strong `JWT_SECRET` (at least 32 characters), approved HTTPS `CORS_ORIGIN`, `EDOCASTI_ALLOW_STARTUP_MIGRATIONS=false`, and `FEE_MANAGEMENT_ENABLED=false` until formally approved.
6. Keep `EDOCASTI_PAYMENT_SIMULATION=false` and `PAYSTACK_ENABLED=false` during initial hosting and database verification.
7. Verify health, authentication, roles, student records, fee obligations, audit history, document access and backup/restore procedures on the target host.
8. Configure the Bursary fee catalog and admission schedules through the approved controlled process. Verify the acceptance fee and the transcript/final-certificate fee codes.
9. Exercise Paystack test-mode checkout, server-side verification and signed webhooks on the target environment before any live activation.
10. Enable live Paystack only after institutional approval and successful acceptance testing. Production requires valid server-side live credentials, an HTTPS callback, `PAYSTACK_MODE=live`, `PAYSTACK_LIVE_PAYMENTS_APPROVED=true`, and `PAYSTACK_MYSQL_LEDGER_APPROVED=true`.

Never place database passwords, JWT secrets, Paystack secret keys, or webhook secrets in frontend variables, source files, GitHub commits, or browser code. Do not run SQL migrations or data imports against the TelaHosting database until the target database identity and backup have been independently verified.
