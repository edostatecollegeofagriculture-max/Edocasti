import crypto from 'node:crypto';
import { getPgClient } from '../neon';

type PgClient = NonNullable<Awaited<ReturnType<typeof getPgClient>>>;

export type PostgresPaystackAttemptStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'FAILED'
  | 'ABANDONED';

export interface CreatePostgresPaystackAttemptParams {
  reference: string;
  idempotencyKey: string;
  studentId: string;
  actorUserId: string;
  obligationId: string;
  amount: number;
  email: string;
  mode: 'test' | 'live';
  ipAddress?: string | null;
}

export interface PostgresPaystackAttempt {
  id: string;
  provider: 'PAYSTACK';
  reference: string;
  idempotencyKey: string;
  studentId: string;
  obligationId: string;
  amount: number;
  currency: 'NGN';
  email: string;
  mode: 'test' | 'live';
  status: PostgresPaystackAttemptStatus;
  authorizationUrl: string | null;
  accessCode: string | null;
  providerTransactionId: string | null;
  paymentId: string | null;
  createdAt: string | null;
  verifiedAt: string | null;
}

export interface CreatePostgresPaystackAttemptResult {
  attempt: PostgresPaystackAttempt;
  reused: boolean;
}

function cleanText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') throw new Error(field + ' must be text.');
  const clean = value.trim();
  if (!clean) throw new Error(field + ' is required.');
  if (clean.length > maxLength) throw new Error(field + ' is too long.');
  return clean;
}

function cleanAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('Paystack amount must be a positive number.');
  }
  const rounded = Math.round(value * 100) / 100;
  if (Math.abs(value - rounded) > 1e-7) {
    throw new Error('Paystack amount cannot have more than two decimal places.');
  }
  return rounded;
}

function conflict(message: string): Error & { statusCode: number; code: string } {
  return Object.assign(new Error(message), {
    statusCode: 409,
    code: 'PAYSTACK_ATTEMPT_CONFLICT',
  });
}

function mapAttempt(row: Record<string, any>): PostgresPaystackAttempt {
  return {
    id: String(row.id),
    provider: 'PAYSTACK',
    reference: String(row.provider_reference),
    idempotencyKey: String(row.idempotency_key),
    studentId: String(row.student_id),
    obligationId: String(row.obligation_id),
    amount: Number(row.amount),
    currency: 'NGN',
    email: String(row.email),
    mode: row.payment_mode,
    status: row.status,
    authorizationUrl: row.authorization_url ?? null,
    accessCode: row.access_code ?? null,
    // Keep BIGINT identifiers as strings: JavaScript numbers may lose precision.
    providerTransactionId: row.provider_transaction_id == null
      ? null
      : String(row.provider_transaction_id),
    paymentId: row.payment_id == null ? null : String(row.payment_id),
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at == null ? null : String(row.created_at),
    verifiedAt: row.verified_at instanceof Date
      ? row.verified_at.toISOString()
      : row.verified_at == null ? null : String(row.verified_at),
  };
}

async function audit(
  client: PgClient,
  actorUserId: string,
  action: string,
  reference: string,
  details: Record<string, unknown>,
  ipAddress?: string | null
): Promise<void> {
  await client.query(
    `INSERT INTO fee_audit_logs
      (id, actor_user_id, action, resource_type, resource_id, details, ip_address)
     VALUES ($1, $2, $3, 'PAYSTACK_PROVIDER_ATTEMPT', $4, $5::jsonb, $6)`,
    [
      crypto.randomUUID(),
      actorUserId,
      action,
      reference,
      JSON.stringify(details),
      ipAddress?.trim() || null,
    ]
  );
}

async function findByIdempotencyKey(
  client: PgClient,
  idempotencyKey: string,
  lock: boolean
): Promise<PostgresPaystackAttempt | null> {
  const result = await client.query(
    `SELECT * FROM payment_provider_attempts
      WHERE provider = 'PAYSTACK' AND idempotency_key = $1
      ${lock ? 'FOR UPDATE' : ''}`,
    [idempotencyKey]
  );
  return result.rows[0] ? mapAttempt(result.rows[0]) : null;
}

function assertSameRequest(
  attempt: PostgresPaystackAttempt,
  params: Required<Omit<CreatePostgresPaystackAttemptParams, 'ipAddress'>> 
): void {
  if (
    attempt.reference !== params.reference ||
    attempt.studentId !== params.studentId ||
    attempt.obligationId !== params.obligationId ||
    attempt.amount !== params.amount ||
    attempt.email.toLowerCase() !== params.email.toLowerCase() ||
    attempt.mode !== params.mode
  ) {
    throw conflict('This Paystack idempotency key was already used for a different checkout request.');
  }
  if (attempt.status !== 'PENDING') {
    throw conflict('This Paystack checkout attempt is already closed.');
  }
}

/**
 * Creates or reuses a PostgreSQL Paystack attempt.
 * This module deliberately does not settle payments or alter fee balances.
 */
export async function createOrReusePostgresPaystackAttempt(
  input: CreatePostgresPaystackAttemptParams
): Promise<CreatePostgresPaystackAttemptResult> {
  const params = {
    reference: cleanText(input.reference, 'Paystack reference', 128),
    idempotencyKey: cleanText(input.idempotencyKey, 'Idempotency key', 128),
    studentId: cleanText(input.studentId, 'Student ID', 191),
    actorUserId: cleanText(input.actorUserId, 'Actor user ID', 191),
    obligationId: cleanText(input.obligationId, 'Obligation ID', 191),
    amount: cleanAmount(input.amount),
    email: cleanText(input.email, 'Email', 254).toLowerCase(),
    mode: input.mode,
  };
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(params.idempotencyKey)) {
    throw new Error('Invalid Paystack idempotency key.');
  }
  if (params.mode !== 'test' && params.mode !== 'live') {
    throw new Error('Invalid Paystack payment mode.');
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    await client.query('BEGIN');
    const existing = await findByIdempotencyKey(client, params.idempotencyKey, true);
    if (existing) {
      assertSameRequest(existing, params);
      await client.query('COMMIT');
      return { attempt: existing, reused: true };
    }

    const obligation = await client.query(
      `SELECT id, student_id, fee_catalog_item_id, balance::text AS balance,
              fee_name_snapshot, fee_category_snapshot
         FROM student_fee_obligations
        WHERE id = $1
        FOR UPDATE`,
      [params.obligationId]
    );
    const row = obligation.rows[0];
    if (!row || String(row.student_id) !== params.studentId) {
      throw conflict('The fee obligation does not belong to this student.');
    }
    const balance = Number(row.balance);
    if (!Number.isFinite(balance) || Math.round(balance * 100) !== Math.round(params.amount * 100)) {
      throw conflict('The Paystack amount no longer matches the outstanding fee obligation balance.');
    }

    const id = crypto.randomUUID();
    const inserted = await client.query(
      `INSERT INTO payment_provider_attempts (
          id, provider, provider_reference, idempotency_key, student_id,
          obligation_id, amount, currency, email, payment_mode, status, created_at
        )
        VALUES ($1, 'PAYSTACK', $2, $3, $4, $5, $6, 'NGN', $7, $8, 'PENDING', NOW())
        RETURNING *`,
      [
        id,
        params.reference,
        params.idempotencyKey,
        params.studentId,
        params.obligationId,
        params.amount,
        params.email,
        params.mode,
      ]
    );
    await audit(
      client,
      params.actorUserId,
      'PAYSTACK_ATTEMPT_CREATED',
      params.reference,
      {
        obligationId: params.obligationId,
        amount: params.amount,
        currency: 'NGN',
        mode: params.mode,
      },
      input.ipAddress
    );
    await client.query('COMMIT');
    return { attempt: mapAttempt(inserted.rows[0]), reused: false };
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (error?.code === '23505') {
      // Resolve a concurrent idempotency-key winner without weakening exact-match checks.
      const retryClient = await getPgClient();
      if (retryClient) {
        try {
          const winner = await findByIdempotencyKey(retryClient, params.idempotencyKey, false);
          if (winner) {
            assertSameRequest(winner, params);
            return { attempt: winner, reused: true };
          }
          const duplicateReference = await retryClient.query(
            `SELECT id FROM payment_provider_attempts
              WHERE provider = 'PAYSTACK' AND provider_reference = $1`,
            [params.reference]
          );
          if (duplicateReference.rows.length) {
            throw conflict('This Paystack reference is already assigned to another checkout attempt.');
          }
        } finally {
          retryClient.release();
        }
      }
    }
    throw error;
  } finally {
    client.release();
  }
}


export async function getPostgresPaystackAttempt(
  referenceInput: string
): Promise<PostgresPaystackAttempt | null> {
  const reference = cleanText(referenceInput, 'Paystack reference', 128);
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const result = await client.query(
      `SELECT * FROM payment_provider_attempts
        WHERE provider = 'PAYSTACK' AND provider_reference = $1`,
      [reference]
    );
    return result.rows[0] ? mapAttempt(result.rows[0]) : null;
  } finally {
    client.release();
  }
}

export async function updatePostgresPaystackAttemptCheckout(
  referenceInput: string,
  authorizationUrlInput: string,
  accessCodeInput: string | null
): Promise<PostgresPaystackAttempt> {
  const reference = cleanText(referenceInput, 'Paystack reference', 128);
  const authorizationUrl = cleanText(authorizationUrlInput, 'Paystack authorization URL', 2048);
  let parsed: URL;
  try {
    parsed = new URL(authorizationUrl);
  } catch {
    throw new Error('Paystack authorization URL is invalid.');
  }
  if (parsed.protocol !== 'https:') throw new Error('Paystack authorization URL must use HTTPS.');
  const accessCode = accessCodeInput == null ? null : cleanText(accessCodeInput, 'Paystack access code', 128);
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT * FROM payment_provider_attempts
        WHERE provider = 'PAYSTACK' AND provider_reference = $1
        FOR UPDATE`,
      [reference]
    );
    if (!found.rows[0]) throw new Error('Paystack attempt was not found.');
    const current = mapAttempt(found.rows[0]);
    if (current.status !== 'PENDING') throw conflict('Only pending Paystack attempts can receive checkout details.');
    if (current.authorizationUrl && current.authorizationUrl !== authorizationUrl) {
      throw conflict('A different Paystack authorization URL is already stored for this attempt.');
    }
    const result = await client.query(
      `UPDATE payment_provider_attempts
          SET authorization_url = $2, access_code = COALESCE(access_code, $3)
        WHERE id = $1 AND status = 'PENDING'
        RETURNING *`,
      [current.id, authorizationUrl, accessCode]
    );
    await client.query('COMMIT');
    return mapAttempt(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function closePostgresPaystackAttempt(
  referenceInput: string,
  status: 'FAILED' | 'ABANDONED',
  actorUserIdInput: string,
  ipAddress?: string | null
): Promise<PostgresPaystackAttempt> {
  const reference = cleanText(referenceInput, 'Paystack reference', 128);
  const actorUserId = cleanText(actorUserIdInput, 'Actor user ID', 191);
  if (status !== 'FAILED' && status !== 'ABANDONED') throw new Error('Invalid closed Paystack attempt status.');
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT * FROM payment_provider_attempts
        WHERE provider = 'PAYSTACK' AND provider_reference = $1
        FOR UPDATE`,
      [reference]
    );
    if (!found.rows[0]) throw new Error('Paystack attempt was not found.');
    const current = mapAttempt(found.rows[0]);
    if (current.status === status) {
      await client.query('COMMIT');
      return current;
    }
    if (current.status !== 'PENDING') {
      throw conflict('A non-pending Paystack attempt cannot be closed or downgraded.');
    }
    const result = await client.query(
      `UPDATE payment_provider_attempts
          SET status = $2
        WHERE id = $1 AND status = 'PENDING'
        RETURNING *`,
      [current.id, status]
    );
    if (!result.rows[0]) throw conflict('Paystack attempt status changed concurrently.');
    await audit(
      client,
      actorUserId,
      status === 'FAILED' ? 'PAYSTACK_ATTEMPT_FAILED' : 'PAYSTACK_ATTEMPT_ABANDONED',
      reference,
      { previousStatus: 'PENDING', status },
      ipAddress
    );
    await client.query('COMMIT');
    return mapAttempt(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
