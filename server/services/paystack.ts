import crypto from 'node:crypto';

export interface PaystackConfig {
  enabled: boolean;
  secretKey: string;
  mode: 'test' | 'live';
  webhookSecret: string;
  callbackUrl: string;
  currency: 'NGN';
}

export interface PaystackInitializeInput {
  email: string;
  amountKobo: number;
  reference: string;
  invoiceId?: string;
  studentId: string;
  callbackUrl?: string;
}

export interface PaystackTransaction {
  id?: string | number;
  status?: string;
  domain?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  customer?: { email?: string };
  channel?: string;
  paid_at?: string | null;
  gateway_response?: string;
  receipt_number?: string | null;
}

export interface PaystackApiResult<T> {
  status: boolean;
  message?: string;
  data?: T;
}

export function getPaystackConfig(env: NodeJS.ProcessEnv = process.env): PaystackConfig {
  const secretKey = (env.PAYSTACK_SECRET_KEY || '').trim();
  const enabled = env.PAYSTACK_ENABLED === 'true';
  const mode = secretKey.startsWith('sk_live_') ? 'live' : 'test';
  const declaredMode = (env.PAYSTACK_MODE || mode).trim().toLowerCase();

  if (enabled && !secretKey) {
    throw new Error('PAYSTACK_SECRET_KEY is required when Paystack is enabled.');
  }
  if (enabled && !/^sk_(test|live)_[A-Za-z0-9]+$/.test(secretKey)) {
    throw new Error('PAYSTACK_SECRET_KEY must be a valid Paystack test or live secret-key value.');
  }
  if (enabled && declaredMode !== mode) {
    throw new Error('PAYSTACK_MODE does not match the Paystack secret-key prefix.');
  }
  if (enabled && env.NODE_ENV === 'production' && mode !== 'live') {
    throw new Error('Production Paystack payments require a live secret key.');
  }
  if (enabled && env.NODE_ENV !== 'production' && mode !== 'test') {
    throw new Error('Non-production Paystack environments must use a test secret key.');
  }

  const callbackUrl = (env.PAYSTACK_CALLBACK_URL || '').trim();
  if (enabled && callbackUrl) {
    let parsed: URL;
    try {
      parsed = new URL(callbackUrl);
    } catch {
      throw new Error('PAYSTACK_CALLBACK_URL must be a valid absolute URL.');
    }
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      throw new Error('PAYSTACK_CALLBACK_URL must use HTTP or HTTPS.');
    }
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new Error('Production PAYSTACK_CALLBACK_URL must use HTTPS.');
    }
  }

  return {
    enabled,
    secretKey,
    mode,
    webhookSecret: (env.PAYSTACK_WEBHOOK_SECRET || '').trim(),
    callbackUrl,
    currency: 'NGN',
  };
}

export function toPaystackKobo(amountNaira: unknown): number {
  if (typeof amountNaira !== 'number' && typeof amountNaira !== 'string') {
    throw new Error('Payment amount must be numeric.');
  }
  const amount = Number(amountNaira);
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) {
    throw new Error('Payment amount must be positive and have no more than two decimal places.');
  }
  const kobo = Math.round(amount * 100);
  if (!Number.isSafeInteger(kobo) || kobo <= 0) {
    throw new Error('Payment amount is outside the supported range.');
  }
  return kobo;
}

export function createPaystackReference(now = Date.now()): string {
  return `EDOCASTI-PSK-${now}-${crypto.randomBytes(8).toString('hex')}`;
}

export function createIdempotentPaystackReference(studentId: string, idempotencyKey: string): string {
  const student = String(studentId || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!student || !key) throw new Error('Student ID and idempotency key are required.');
  const digest = crypto.createHash('sha256').update(student).update(':').update(key).digest('hex').slice(0, 40);
  return `EDOCASTI-PSK-${digest}`;
}

export function verifyPaystackWebhookSignature(
  rawBody: Buffer | undefined,
  headerValue: string | undefined,
  webhookSecret: string,
  nowMs = Date.now()
): boolean {
  if (!rawBody || !Buffer.isBuffer(rawBody) || !headerValue || !webhookSecret.startsWith('whsec_')) {
    return false;
  }

  const fields = headerValue.split(',').map((part) => part.trim());
  const timestampField = fields.find((part) => part.startsWith('t='));
  const timestamp = timestampField?.slice(2) || '';
  if (!/^\d{10}$/.test(timestamp)) return false;

  const timestampMs = Number(timestamp) * 1000;
  if (!Number.isSafeInteger(timestampMs) || Math.abs(nowMs - timestampMs) > 5 * 60 * 1000) {
    return false;
  }

  const signatures = fields
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(3).split(':', 2)[1] || '')
    .filter((value) => /^[a-f0-9]{128}$/i.test(value));
  if (!signatures.length) return false;

  const expected = crypto
    .createHmac('sha512', webhookSecret)
    .update(timestamp + '.')
    .update(rawBody)
    .digest();

  return signatures.some((signature) => {
    const supplied = Buffer.from(signature, 'hex');
    return supplied.length === expected.length && crypto.timingSafeEqual(expected, supplied);
  });
}

export function validatePaystackTransaction(
  transaction: PaystackTransaction,
  expected: { reference: string; amountKobo: number; currency: string; email: string; mode?: 'test' | 'live' }
): { ok: true } | { ok: false; reason: string } {
  if (String(transaction.status || '').toLowerCase() !== 'success') {
    return { ok: false, reason: 'Paystack has not confirmed a successful transaction.' };
  }
  if (expected.mode && String(transaction.domain || '').toLowerCase() !== expected.mode) {
    return { ok: false, reason: 'The verified Paystack transaction belongs to a different environment.' };
  }
  if (transaction.reference !== expected.reference) {
    return { ok: false, reason: 'The verified Paystack reference does not match the payment attempt.' };
  }
  if (Number(transaction.amount) !== expected.amountKobo) {
    return { ok: false, reason: 'The verified Paystack amount does not match the invoice balance.' };
  }
  if (String(transaction.currency || '').toUpperCase() !== expected.currency.toUpperCase()) {
    return { ok: false, reason: 'The verified Paystack currency does not match the invoice currency.' };
  }
  if (String(transaction.customer?.email || '').trim().toLowerCase() !== expected.email.trim().toLowerCase()) {
    return { ok: false, reason: 'The verified Paystack customer email does not match the student account.' };
  }
  return { ok: true };
}

async function paystackRequest<T>(
  path: string,
  method: 'GET' | 'POST',
  config: PaystackConfig,
  body?: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<T> {
  if (!config.enabled || !config.secretKey) {
    throw new Error('Paystack is not enabled for this environment.');
  }

  const response = await fetchImpl(`https://api.paystack.co${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.secretKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });

  let payload: PaystackApiResult<T>;
  try {
    payload = await response.json() as PaystackApiResult<T>;
  } catch {
    throw new Error('Paystack returned an unreadable response.');
  }
  if (!response.ok || payload.status !== true || payload.data === undefined) {
    throw new Error(`Paystack request failed: ${String(payload.message || response.statusText || 'Provider error')}`);
  }
  return payload.data;
}

export async function initializePaystackTransaction(
  input: PaystackInitializeInput,
  config = getPaystackConfig(),
  fetchImpl: typeof fetch = fetch
): Promise<{ authorizationUrl: string; accessCode: string; reference: string }> {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
    throw new Error('A valid student email address is required for Paystack checkout.');
  }
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
    throw new Error('A valid server-calculated amount in kobo is required.');
  }
  if (!/^[A-Za-z0-9.=-]{8,100}$/.test(input.reference)) {
    throw new Error('A valid Paystack transaction reference is required.');
  }

  const data = await paystackRequest<{
    authorization_url: string;
    access_code: string;
    reference: string;
  }>('/transaction/initialize', 'POST', config, {
    email: input.email,
    amount: String(input.amountKobo),
    currency: 'NGN',
    reference: input.reference,
    callback_url: input.callbackUrl || config.callbackUrl || undefined,
    metadata: {
      application: 'EDOCASTI',
      ...(input.invoiceId ? { invoice_id: input.invoiceId } : {}),
      student_id: input.studentId,
    },
  }, fetchImpl);

  const checkout = new URL(data.authorization_url);
  if (checkout.protocol !== 'https:' || checkout.hostname !== 'checkout.paystack.com') {
    throw new Error('Paystack returned an unexpected checkout URL.');
  }
  if (data.reference !== input.reference || !data.access_code) {
    throw new Error('Paystack returned an invalid transaction initialization response.');
  }
  return {
    authorizationUrl: checkout.toString(),
    accessCode: data.access_code,
    reference: data.reference,
  };
}

export async function verifyPaystackTransaction(
  reference: string,
  config = getPaystackConfig(),
  fetchImpl: typeof fetch = fetch
): Promise<PaystackTransaction> {
  if (!/^[A-Za-z0-9.=-]{8,100}$/.test(reference)) {
    throw new Error('Invalid Paystack transaction reference.');
  }
  return paystackRequest<PaystackTransaction>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    'GET',
    config,
    undefined,
    fetchImpl
  );
}
