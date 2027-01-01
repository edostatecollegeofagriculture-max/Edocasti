import crypto from 'node:crypto';
import type { PaystackInitializeInput, PaystackTransaction } from './paystack';

interface MockAttempt {
  email: string;
  amountKobo: number;
  reference: string;
  transactionId: string;
  paid: boolean;
  createdAt: string;
}

const attempts = new Map<string, MockAttempt>();

export function isPaystackTestMockEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EDOCASTI_PAYSTACK_TEST_MOCK === 'true' &&
    env.NODE_ENV === 'test' &&
    String(env.EDOCASTI_DATABASE_ADAPTER || '').toLowerCase() === 'sqlite' &&
    !String(env.PAYSTACK_SECRET_KEY || '').trim() &&
    env.PAYSTACK_ENABLED !== 'true';
}

export function validatePaystackTestMockEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  if (env.EDOCASTI_PAYSTACK_TEST_MOCK !== 'true') return;
  if (!isPaystackTestMockEnabled(env)) {
    throw new Error(
      'EDOCASTI_PAYSTACK_TEST_MOCK is permitted only with NODE_ENV=test, SQLite, no Paystack secret key, and PAYSTACK_ENABLED not true.'
    );
  }
}

export function initializePaystackTestMock(input: PaystackInitializeInput): {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
} {
  if (!isPaystackTestMockEnabled()) {
    throw new Error('The isolated Paystack test mock is not enabled.');
  }
  if (input.email.trim() !== input.email || input.email.includes(' ') || input.email.split('@').length !== 2 || !input.email.split('@')[1].includes('.') ||
      !Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0 ||
      !/^[A-Za-z0-9.=-]{8,100}$/.test(input.reference)) {
    throw new Error('Invalid test checkout initialization input.');
  }

  attempts.set(input.reference, {
    email: input.email.trim().toLowerCase(),
    amountKobo: input.amountKobo,
    reference: input.reference,
    transactionId: `EDOCASTI-MOCK-${crypto.randomUUID()}`,
    paid: false,
    createdAt: new Date().toISOString(),
  });

  let baseUrl = process.env.EDOCASTI_PAYSTACK_TEST_MOCK_BASE_URL || `http://127.0.0.1:${process.env.PORT || '3000'}`;
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  return {
    authorizationUrl: `${baseUrl}/__e2e/paystack/checkout?reference=${encodeURIComponent(input.reference)}`,
    accessCode: `mock-access-${crypto.randomBytes(12).toString('hex')}`,
    reference: input.reference,
  };
}

export function getPaystackTestMockCheckout(reference: string): Omit<MockAttempt, 'transactionId'> | null {
  if (!isPaystackTestMockEnabled()) return null;
  const attempt = attempts.get(reference);
  if (!attempt) return null;
  const { transactionId: _transactionId, ...safeAttempt } = attempt;
  return safeAttempt;
}

export function completePaystackTestMockCheckout(reference: string): boolean {
  if (!isPaystackTestMockEnabled()) return false;
  const attempt = attempts.get(reference);
  if (!attempt) return false;
  attempt.paid = true;
  return true;
}

export function verifyPaystackTestMockTransaction(reference: string): PaystackTransaction {
  if (!isPaystackTestMockEnabled()) {
    throw new Error('The isolated Paystack test mock is not enabled.');
  }
  const attempt = attempts.get(reference);
  if (!attempt) throw new Error('No isolated test checkout exists for this reference.');
  return {
    id: attempt.transactionId,
    status: attempt.paid ? 'success' : 'pending',
    domain: 'test',
    reference: attempt.reference,
    amount: attempt.amountKobo,
    currency: 'NGN',
    customer: { email: attempt.email },
    channel: 'test-mock',
    paid_at: attempt.paid ? new Date().toISOString() : null,
    gateway_response: attempt.paid ? 'Isolated test checkout completed' : 'Awaiting test checkout completion',
  };
}
