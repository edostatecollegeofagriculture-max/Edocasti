# Paystack integration and release controls

## Current implementation

EDOCASTI now has a Paystack-backed checkout path for student invoices and individual fee-ledger items.

- Checkout initialization is performed by the backend using the server-side Paystack secret key.
- The server calculates the outstanding balance from the student's current ledger and converts NGN to kobo.
- Students can only initiate or verify payments against their own student record.
- Each active fee item has one reusable pending checkout attempt to reduce duplicate charges.
- The student is redirected to Paystack-hosted checkout.
- The callback is not treated as proof of payment. The server calls Paystack's Verify Transaction endpoint and checks the reference, amount, NGN currency, and student email before marking the payment VERIFIED.
- Webhooks use the current `Paystack-Signature` format, validate the timestamp and HMAC against the raw request body, and then independently verify the transaction with Paystack.
- Verified payments are recorded in the existing durable application state and produce a finance audit event.
- Payment initialization and verification endpoints are rate-limited.
- The browser bundle contains no Paystack secret key.

The implementation uses the Paystack REST API directly and does not require a frontend Paystack SDK. The checkout URL is validated to ensure it is an HTTPS URL on `checkout.paystack.com`.

## Test-mode configuration

Configure these values privately in the local development or staging environment. Do not commit real key values to GitHub, paste them into chat, or put them in frontend variables.

```dotenv
PAYSTACK_ENABLED=true
PAYSTACK_MODE=test
PAYSTACK_SECRET_KEY=sk_test_REPLACE_WITH_TEST_SECRET
PAYSTACK_WEBHOOK_SECRET=whsec_REPLACE_WITH_TEST_WEBHOOK_SECRET
PAYSTACK_CALLBACK_URL=https://YOUR-STAGING-PORTAL-ORIGIN/
```

Use only a Paystack test secret key outside production. The app refuses a live key in non-production environments. The callback URL should be the portal's public SPA origin; the student portal reads Paystack's `reference` / `trxref` query parameter and asks the backend to verify it.

Configure the Paystack test webhook endpoint to:

```
https://YOUR-STAGING-PORTAL-ORIGIN/api/v1/paystack/webhook
```

The webhook signing secret is configured separately from the API secret key. The webhook endpoint requires the modern `Paystack-Signature` header and raw request body. A webhook event alone never settles an invoice; the backend performs a fresh server-to-server transaction verification.

When Paystack test keys are not configured, `PAYSTACK_ENABLED` must remain unset or false and checkout fails closed. No simulated browser response can mark a payment as successful.

## Backend endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/paystack/initialize` | Authenticated student initializes one invoice or fee item |
| GET | `/api/v1/paystack/verify/:reference` | Authenticated student requests server-side verification |
| POST | `/api/v1/paystack/webhook` | Validates signed Paystack webhook and independently verifies transaction |

The initialize request accepts exactly one of `invoiceId` or `feeItemId`. It does not accept an amount, student ID, paid status, or payment result from the browser.

## Production activation gate

Production payments remain disabled until the institution has completed payment UAT and formally approved live settlement. The production process requires all of the following:

- `PAYSTACK_ENABLED=true`
- `PAYSTACK_MODE=live`
- `PAYSTACK_SECRET_KEY` with the `sk_live_` prefix, stored only in the hosting environment
- `PAYSTACK_WEBHOOK_SECRET` with the `whsec_` prefix, stored only in the hosting environment
- `PAYSTACK_CALLBACK_URL` using HTTPS
- `PAYSTACK_LIVE_PAYMENTS_APPROVED=true`, set only after institutional approval

The production readiness validator rejects test keys in production and rejects live Paystack activation without the explicit approval flag. `FEE_MANAGEMENT_ENABLED=false` remains a separate control for the new relational fee-management subsystem and must not be changed as part of a key replacement.

Replacing a test key with a live key alone is not sufficient authorization to accept live payments. The mode, webhook endpoint, callback URL, approval flag, backups, reconciliation, and UAT must also be confirmed.

## Current limitations / remaining work

- Consolidated multi-item checkout is intentionally unavailable. Students pay individual outstanding fee items one transaction at a time.
- Refunds, reversals, chargebacks, and an authorized Bursary reconciliation UI are not implemented yet. Do not edit or delete a verified payment to simulate a refund.
- The request limiter is process-local. Before running multiple application processes or instances, add shared rate limiting and a database-enforced payment-reference/idempotency constraint.
- Pending attempts are reused until the provider reports a failed or abandoned status. Stuck pending attempts require a controlled reconciliation process.
- Automated tests cover key-mode checks, amount conversion, transaction field matching, webhook signature verification, initialization request construction, and verification request construction. CI must also run the TypeScript checks and production build.
- No real Paystack keys have been configured by this change. No live payment, live webhook, production database operation, deployment, or production migration has been performed.

## Test commands

```bash
npm run test:paystack
npm run test:production-readiness
npm run test:public-request-rate-limit
npm run lint
npm run build
```

Paystack documentation:
- API keys: https://paystack.com/docs/developer-tools/api-keys/
- Transactions API: https://paystack.com/docs/api/transaction/
- Webhooks: https://paystack.com/docs/payments/webhooks/
