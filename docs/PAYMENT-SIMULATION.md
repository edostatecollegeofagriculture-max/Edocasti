# EDOCASTI Local Payment Simulation

## Purpose

The local simulation provider allows the Student Portal payment workflow to be exercised without Paystack credentials or external funds. It is a development/test facility only. A simulated transaction is stored with provider `EDOCASTI_SIMULATION` and channel `SIMULATION`; it is not a Paystack payment, bank transfer, or evidence of money received.

## Local development configuration

Set these environment variables for a local development run:

```dotenv
NODE_ENV=development
EDOCASTI_PAYMENT_SIMULATION=true
PAYSTACK_ENABLED=false
```

Do not add secret keys for the simulation provider. It calculates the fee balance on the server, creates a pending simulation attempt, and then completes that attempt through the authenticated backend endpoint. The Student Portal labels the resulting action as a simulated payment.

## Safety controls

- Simulation requires the explicit `EDOCASTI_PAYMENT_SIMULATION=true` opt-in and is supported only with the local SQLite or JSON state adapter.
- Simulation is disabled whenever `NODE_ENV=production`.
- Production readiness validation rejects a production configuration that enables simulation.
- The simulation completion endpoint requires an authenticated Student account and a pending simulation reference belonging to that student.
- The server calculates the amount from the authoritative fee ledger; the browser cannot submit a success status or a payment amount.
- The backend applies the same invoice/obligation consistency checks and receipt/audit recording as provider-verified settlement.
- Simulated receipts are explicitly marked as simulation and must never be used as proof of external funds received.

## Moving to Paystack

For a Paystack test environment, disable `EDOCASTI_PAYMENT_SIMULATION`, configure `PAYSTACK_ENABLED=true`, set `PAYSTACK_MODE=test`, and use Paystack test credentials only in server-side environment variables. The MySQL relational fee ledger, durable provider attempts, idempotent verification/webhook settlement, acceptance-fee obligations, and per-request transcript/certificate obligations are implemented and covered by the automated MySQL integration tests. Production live payments nevertheless remain fail-closed until the target TelaHosting MySQL schema has been applied and verified, the Bursary fee catalog and admission schedules have been configured, test-mode checkout/verification/webhooks have passed on the target host, and the institution has formally approved activation. Only then may the server-side production variables `PAYSTACK_MODE=live`, `PAYSTACK_LIVE_PAYMENTS_APPROVED=true`, and `PAYSTACK_MYSQL_LEDGER_APPROVED=true` be set alongside valid live credentials and an HTTPS callback. Keep `PAYSTACK_ENABLED=false` during local SQLite simulation. Never place secret keys in `VITE_*` variables or frontend code.

## Acceptance fee workflow

The legacy admissions endpoint that accepted applicant-entered teller/reference values remains disabled. An applicant must accept the admission offer, be migrated to a Student account, and then settle the acceptance-fee ledger item from the authenticated Student Portal using the configured provider. The admissions endpoint must not be re-enabled as a manual reference shortcut.
