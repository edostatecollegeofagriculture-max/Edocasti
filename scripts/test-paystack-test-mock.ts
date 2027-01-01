import assert from 'node:assert/strict';
import {
  completePaystackTestMockCheckout,
  getPaystackTestMockCheckout,
  initializePaystackTestMock,
  isPaystackTestMockEnabled,
  validatePaystackTestMockEnvironment,
  verifyPaystackTestMockTransaction,
} from '../server/services/paystackTestMock';
import { validatePaystackTransaction } from '../server/services/paystack';

const validEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  EDOCASTI_DATABASE_ADAPTER: 'sqlite',
  EDOCASTI_PAYSTACK_TEST_MOCK: 'true',
  PAYSTACK_SECRET_KEY: '',
  PAYSTACK_ENABLED: 'false',
};
assert.equal(isPaystackTestMockEnabled(validEnv), true);
assert.equal(isPaystackTestMockEnabled({ ...validEnv, NODE_ENV: 'production' }), false);
assert.equal(isPaystackTestMockEnabled({ ...validEnv, EDOCASTI_DATABASE_ADAPTER: 'mysql' }), false);
assert.equal(isPaystackTestMockEnabled({ ...validEnv, PAYSTACK_SECRET_KEY: 'sk_test_do_not_use' }), false);
assert.equal(isPaystackTestMockEnabled({ ...validEnv, PAYSTACK_ENABLED: 'true' }), false);
assert.throws(() => validatePaystackTestMockEnvironment({ ...validEnv, NODE_ENV: 'production' }));

const keys = [
  'NODE_ENV',
  'EDOCASTI_DATABASE_ADAPTER',
  'EDOCASTI_PAYSTACK_TEST_MOCK',
  'PAYSTACK_SECRET_KEY',
  'PAYSTACK_ENABLED',
  'PORT',
];
const previous = new Map(keys.map((key) => [key, process.env[key]]));
try {
  Object.assign(process.env, validEnv);
  const reference = 'EDOCASTI-PSK-TEST-12345678';
  const checkout = initializePaystackTestMock({
    email: 'applicant@example.test',
    amountKobo: 125000,
    reference,
    studentId: 'test-applicant',
  });
  assert.match(checkout.authorizationUrl, /^http:\/\/127\.0\.0\.1:\d+\/__e2e\/paystack\/checkout\?/);
  assert.equal(getPaystackTestMockCheckout(reference)?.paid, false);

  const pending = verifyPaystackTestMockTransaction(reference);
  assert.equal(pending.status, 'pending');
  assert.equal(validatePaystackTransaction(pending, {
    reference,
    amountKobo: 125000,
    currency: 'NGN',
    email: 'applicant@example.test',
    mode: 'test',
  }).ok, false);

  assert.equal(completePaystackTestMockCheckout(reference), true);
  const verified = verifyPaystackTestMockTransaction(reference);
  assert.equal(verified.status, 'success');
  assert.match(String(verified.id), /^EDOCASTI-MOCK-/);
  assert.equal(validatePaystackTransaction(verified, {
    reference,
    amountKobo: 125000,
    currency: 'NGN',
    email: 'applicant@example.test',
    mode: 'test',
  }).ok, true);
  assert.equal(getPaystackTestMockCheckout(reference)?.paid, true);
} finally {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

console.log('Paystack test-mock isolation and transaction validation tests passed.');
