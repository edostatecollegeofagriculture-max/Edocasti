import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createPaystackReference,
  getPaystackConfig,
  initializePaystackTransaction,
  toPaystackKobo,
  validatePaystackTransaction,
  verifyPaystackTransaction,
  verifyPaystackWebhookSignature,
} from '../server/services/paystack';

const secret = 'whsec_test_signing_secret';
const config = getPaystackConfig({
  NODE_ENV: 'test',
  PAYSTACK_ENABLED: 'true',
  PAYSTACK_MODE: 'test',
  PAYSTACK_SECRET_KEY: 'sk_test_edocasti123456',
  PAYSTACK_WEBHOOK_SECRET: secret,
} as NodeJS.ProcessEnv);

assert.equal(config.enabled, true);
assert.equal(config.mode, 'test');
assert.equal(toPaystackKobo(1250), 125000);
assert.equal(toPaystackKobo('99.95'), 9995);
assert.throws(() => toPaystackKobo(0));
assert.throws(() => toPaystackKobo(10.001));
assert.match(createPaystackReference(), /^EDOCASTI-PSK-\d+-[a-f0-9]{16}$/);

const now = Date.now();
const timestamp = String(Math.floor(now / 1000));
const rawBody = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: 'EDOCASTI-PSK-1-abcd' } }));
const digest = crypto.createHmac('sha512', secret).update(timestamp + '.').update(rawBody).digest('hex');
const header = `t=${timestamp},v1=whk_testkey:${digest}`;
assert.equal(verifyPaystackWebhookSignature(rawBody, header, secret, now), true);
assert.equal(verifyPaystackWebhookSignature(rawBody, header, secret, now + 6 * 60 * 1000), false);
assert.equal(verifyPaystackWebhookSignature(Buffer.from('tampered'), header, secret, now), false);
assert.equal(verifyPaystackWebhookSignature(rawBody, 'invalid', secret, now), false);

const verified = {
  id: 1234567890123,
  status: 'success',
  domain: 'test',
  reference: 'EDOCASTI-PSK-1-abcd',
  amount: 125000,
  currency: 'NGN',
  customer: { email: 'student@example.edu.ng' },
};
const expected = {
  reference: verified.reference,
  amountKobo: 125000,
  currency: 'NGN',
  email: 'student@example.edu.ng',
  mode: 'test' as const,
};
assert.deepEqual(validatePaystackTransaction(verified, expected), { ok: true });
assert.equal(validatePaystackTransaction({ ...verified, amount: 124999 }, expected).ok, false);
assert.equal(validatePaystackTransaction({ ...verified, currency: 'USD' }, expected).ok, false);
assert.equal(validatePaystackTransaction({ ...verified, reference: 'OTHER-REFERENCE' }, expected).ok, false);
assert.equal(validatePaystackTransaction({ ...verified, customer: { email: 'other@example.edu.ng' } }, expected).ok, false);
assert.equal(validatePaystackTransaction({ ...verified, status: 'pending' }, expected).ok, false);
assert.equal(validatePaystackTransaction({ ...verified, domain: 'live' }, expected).ok, false);

let initializeRequest: { url: string; init?: RequestInit } | undefined;
const initializeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  initializeRequest = { url: String(input), init };
  return new Response(JSON.stringify({
    status: true,
    message: 'Authorization URL created',
    data: {
      authorization_url: 'https://checkout.paystack.com/test-checkout',
      access_code: 'test-access-code',
      reference: 'EDOCASTI-PSK-1-abcd',
    },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}) as typeof fetch;

const checkout = await initializePaystackTransaction({
  email: 'student@example.edu.ng',
  amountKobo: 125000,
  reference: 'EDOCASTI-PSK-1-abcd',
  invoiceId: 'invoice-1',
  studentId: 'student-1',
}, config, initializeFetch);
assert.equal(checkout.authorizationUrl, 'https://checkout.paystack.com/test-checkout');
assert.equal(checkout.reference, 'EDOCASTI-PSK-1-abcd');
assert.equal(initializeRequest?.url, 'https://api.paystack.co/transaction/initialize');
assert.equal((initializeRequest?.init?.headers as Record<string, string>).Authorization, 'Bearer sk_test_edocasti123456');
const initializeBody = JSON.parse(String(initializeRequest?.init?.body));
assert.equal(initializeBody.amount, '125000');
assert.equal(initializeBody.currency, 'NGN');
assert.equal(initializeBody.metadata.invoice_id, 'invoice-1');
assert.equal(initializeBody.metadata.student_id, 'student-1');

let verifyUrl = '';
const verifyFetch = (async (input: RequestInfo | URL) => {
  verifyUrl = String(input);
  return new Response(JSON.stringify({ status: true, data: verified }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;
const result = await verifyPaystackTransaction('EDOCASTI-PSK-1-abcd', config, verifyFetch);
assert.equal(result.reference, verified.reference);
assert.equal(verifyUrl, 'https://api.paystack.co/transaction/verify/EDOCASTI-PSK-1-abcd');

assert.throws(() => getPaystackConfig({
  NODE_ENV: 'development',
  PAYSTACK_ENABLED: 'true',
  PAYSTACK_MODE: 'live',
  PAYSTACK_SECRET_KEY: 'sk_live_edocasti123456',
  PAYSTACK_WEBHOOK_SECRET: secret,
} as NodeJS.ProcessEnv), /test secret key/);

assert.throws(() => getPaystackConfig({
  NODE_ENV: 'production',
  PAYSTACK_ENABLED: 'true',
  PAYSTACK_MODE: 'test',
  PAYSTACK_SECRET_KEY: 'sk_test_edocasti123456',
  PAYSTACK_WEBHOOK_SECRET: secret,
} as NodeJS.ProcessEnv), /live secret key/);

process.stdout.write('Paystack service tests passed: configuration, NGN conversion, signatures, transaction matching, checkout initialization and server-side verification.\n');
