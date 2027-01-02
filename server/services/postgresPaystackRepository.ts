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
    // Serialize checkout creation with administrative resets for this exact
    // obligation. The reset repository takes the same advisory lock first.
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      [`fee-obligation:${params.obligationId}`]
    );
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

    // A concurrent request with the same idempotency key may have committed
    // while this transaction waited for the obligation row lock.
    const concurrentWinner = await findByIdempotencyKey(client, params.idempotencyKey, true);
    if (concurrentWinner) {
      assertSameRequest(concurrentWinner, params);
      await client.query('COMMIT');
      return { attempt: concurrentWinner, reused: true };
    }

    const balance = Number(row.balance);
    if (!Number.isFinite(balance) || Math.round(balance * 100) !== Math.round(params.amount * 100)) {
      throw conflict('The Paystack amount no longer matches the outstanding fee obligation balance.');
    }

    const duplicateReference = await client.query(
      `SELECT id FROM payment_provider_attempts
        WHERE provider = 'PAYSTACK' AND provider_reference = $1
        FOR UPDATE`,
      [params.reference]
    );
    if (duplicateReference.rows.length > 0) {
      throw conflict('This Paystack reference is already assigned to another checkout attempt.');
    }

    const openAttempt = await client.query(
      `SELECT id FROM payment_provider_attempts
        WHERE provider = 'PAYSTACK' AND obligation_id = $1 AND status = 'PENDING'
        FOR UPDATE`,
      [params.obligationId]
    );
    if (openAttempt.rows.length > 0) {
      throw conflict('A pending Paystack checkout already exists for this fee obligation. Verify or close it before starting another.');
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
      // The failed transaction has been rolled back, so reuse this connection
      // to resolve the uniqueness race without opening a second pool connection.
      const winner = await findByIdempotencyKey(client, params.idempotencyKey, false);
      if (winner) {
        assertSameRequest(winner, params);
        return { attempt: winner, reused: true };
      }
      const duplicateReference = await client.query(
        `SELECT id FROM payment_provider_attempts
          WHERE provider = 'PAYSTACK' AND provider_reference = $1`,
        [params.reference]
      );
      if (duplicateReference.rows.length) {
        throw conflict('This Paystack reference is already assigned to another checkout attempt.');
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


export interface SettleVerifiedPostgresPaystackAttemptParams {
  reference: string;
  studentId: string;
  providerTransactionId: string;
  amount: number;
  currency: 'NGN';
  email: string;
  mode: 'test' | 'live';
  verifiedAt: Date | string;
  ipAddress?: string | null;
}

export interface PostgresPaystackSettlementResult {
  alreadyProcessed: boolean;
  payment: {
    id: string;
    receiptNumber: string;
    studentId: string;
    amount: number;
    method: 'PAYSTACK';
    recordedBy: string;
    recordedAt: string;
  };
  allocations: Array<{
    obligationId: string;
    feeCatalogItemId: string;
    feeNameSnapshot: string;
    feeCategorySnapshot: string;
    amountAllocated: number;
  }>;
}

function moneyCents(value: unknown, field: string): bigint {
  const raw = String(value ?? '').trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) throw new Error(field + ' must be a valid amount with at most two decimal places.');
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0') || '0');
}

function cleanProviderTransactionId(value: unknown): string {
  const raw = cleanText(value, 'Paystack transaction ID', 19);
  if (!/^[1-9]\d{0,18}$/.test(raw)) throw new Error('Paystack transaction ID must be a positive PostgreSQL BIGINT string.');
  const parsed = BigInt(raw);
  if (parsed > 9223372036854775807n) throw new Error('Paystack transaction ID exceeds PostgreSQL BIGINT range.');
  return raw;
}

function mapSettlementPayment(row: Record<string, any>, allocationRows: Record<string, any>[]): PostgresPaystackSettlementResult {
  return {
    alreadyProcessed: true,
    payment: {
      id: String(row.id),
      receiptNumber: String(row.receipt_number),
      studentId: String(row.student_id),
      amount: Number(row.amount),
      method: 'PAYSTACK',
      recordedBy: String(row.recorded_by),
      recordedAt: row.recorded_at instanceof Date ? row.recorded_at.toISOString() : String(row.recorded_at),
    },
    allocations: allocationRows.map((allocation) => ({
      obligationId: String(allocation.obligation_id),
      feeCatalogItemId: String(allocation.fee_catalog_item_id),
      feeNameSnapshot: String(allocation.fee_name_snapshot),
      feeCategorySnapshot: String(allocation.fee_category_snapshot),
      amountAllocated: Number(allocation.amount_allocated),
    })),
  };
}

/**
 * Settles only a server-verified Paystack response. The caller must perform
 * Paystack's server-to-server verification and compare the provider response
 * before invoking this repository method. All ledger writes are atomic.
 */
export async function settleVerifiedPostgresPaystackAttempt(
  input: SettleVerifiedPostgresPaystackAttemptParams
): Promise<PostgresPaystackSettlementResult> {
  const reference = cleanText(input.reference, 'Paystack reference', 128);
  const studentId = cleanText(input.studentId, 'Student ID', 191);
  const providerTransactionId = cleanProviderTransactionId(input.providerTransactionId);
  const amountCents = moneyCents(input.amount, 'Verified Paystack amount');
  const email = cleanText(input.email, 'Verified Paystack email', 254).toLowerCase();
  if (input.currency !== 'NGN') throw conflict('Verified Paystack currency does not match NGN.');
  if (input.mode !== 'test' && input.mode !== 'live') throw conflict('Verified Paystack mode is invalid.');
  if (amountCents <= 0n) throw conflict('Verified Paystack amount must be positive.');
  const verifiedAt = input.verifiedAt instanceof Date ? new Date(input.verifiedAt) : new Date(input.verifiedAt);
  if (!Number.isFinite(verifiedAt.getTime())) throw new Error('Verified Paystack timestamp is invalid.');
  const verifiedAtIso = verifiedAt.toISOString();

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    await client.query('BEGIN');
    const attemptResult = await client.query(
      `SELECT * FROM payment_provider_attempts
        WHERE provider = 'PAYSTACK' AND provider_reference = $1
        FOR UPDATE`,
      [reference]
    );
    const attemptRow = attemptResult.rows[0];
    if (!attemptRow) {
      throw Object.assign(new Error('No matching Paystack payment attempt was found.'), {
        statusCode: 404,
        code: 'PAYSTACK_ATTEMPT_NOT_FOUND',
      });
    }
    const attempt = mapAttempt(attemptRow);
    if (attempt.studentId !== studentId) {
      throw Object.assign(new Error('This Paystack attempt does not belong to the authenticated student.'), {
        statusCode: 403,
        code: 'PAYSTACK_ATTEMPT_FORBIDDEN',
      });
    }
    if (
      attempt.reference !== reference ||
      String(attemptRow.currency).trim() !== input.currency ||
      attempt.mode !== input.mode ||
      attempt.email.toLowerCase() !== email ||
      moneyCents(attemptRow.amount, 'Stored Paystack amount') !== amountCents
    ) {
      throw conflict('Verified Paystack details do not exactly match the stored checkout attempt.');
    }

    if (
      attemptRow.provider_transaction_id != null &&
      String(attemptRow.provider_transaction_id) !== providerTransactionId
    ) {
      throw conflict('This Paystack attempt already carries different provider transaction evidence.');
    }

    if (attempt.status === 'VERIFIED') {
      if (attempt.providerTransactionId !== providerTransactionId || !attempt.paymentId) {
        throw conflict('This Paystack attempt was already settled with different provider evidence.');
      }
      const paymentResult = await client.query(
        `SELECT id, receipt_number, student_id, amount, method, recorded_by, recorded_at
           FROM student_payments WHERE id = $1`,
        [attempt.paymentId]
      );
      if (!paymentResult.rows[0]) throw new Error('Verified Paystack attempt has no linked payment record.');
      const linkedPayment = paymentResult.rows[0];
      if (
        String(linkedPayment.student_id) !== studentId ||
        String(linkedPayment.method) !== 'PAYSTACK' ||
        moneyCents(linkedPayment.amount, 'Linked payment amount') !== amountCents
      ) {
        throw new Error('Verified Paystack attempt is linked to an inconsistent payment record.');
      }
      const allocationResult = await client.query(
        `SELECT obligation_id, fee_catalog_item_id, fee_name_snapshot,
                fee_category_snapshot, amount_allocated
           FROM student_payment_allocations WHERE payment_id = $1 ORDER BY id`,
        [attempt.paymentId]
      );
      if (
        allocationResult.rows.length !== 1 ||
        String(allocationResult.rows[0].obligation_id) !== attempt.obligationId ||
        moneyCents(allocationResult.rows[0].amount_allocated, 'Linked allocation amount') !== amountCents
      ) {
        throw new Error('Verified Paystack attempt has inconsistent fee allocation evidence.');
      }
      const existing = mapSettlementPayment(paymentResult.rows[0], allocationResult.rows);
      await client.query('COMMIT');
      return existing;
    }
    if (attempt.status !== 'PENDING') {
      throw conflict('This Paystack payment attempt is not eligible for settlement.');
    }

    const obligationResult = await client.query(
      `SELECT id, student_id, fee_catalog_item_id, fee_name_snapshot,
              fee_category_snapshot, amount_due::text AS amount_due,
              amount_paid::text AS amount_paid, balance::text AS balance,
              status, session
         FROM student_fee_obligations
        WHERE id = $1
        FOR UPDATE`,
      [attempt.obligationId]
    );
    const obligation = obligationResult.rows[0];
    if (!obligation || String(obligation.student_id) !== studentId) {
      throw conflict('The fee obligation could not be reconciled to this student.');
    }
    if (moneyCents(obligation.balance, 'Outstanding fee balance') !== amountCents) {
      throw conflict('The outstanding fee balance changed after checkout. Manual reconciliation is required.');
    }
    if (!['UNPAID', 'PARTIALLY_PAID'].includes(String(obligation.status))) {
      throw conflict('The fee obligation is not in a payable state.');
    }
    if (moneyCents(obligation.amount_paid, 'Previously paid amount') + amountCents > moneyCents(obligation.amount_due, 'Fee amount due')) {
      throw conflict('Settlement would exceed the fee obligation amount due.');
    }

    const paymentId = crypto.randomUUID();
    const receiptNumber = 'EDO-PAY-' + verifiedAt.toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomUUID().slice(0, 8).toUpperCase();
    const idempotencyKey = 'PAYSTACK:' + reference;
    const recordedBy = 'system:paystack';
    const paymentResult = await client.query(
      `INSERT INTO student_payments
        (id, receipt_number, idempotency_key, student_id, amount, method,
         recorded_by, recorded_at, notes, session)
       VALUES ($1, $2, $3, $4, $5::numeric, 'PAYSTACK', $6, $7,
               $8, $9)
       RETURNING id, receipt_number, student_id, amount, method, recorded_by, recorded_at`,
      [
        paymentId,
        receiptNumber,
        idempotencyKey,
        studentId,
        String(attemptRow.amount),
        recordedBy,
        verifiedAtIso,
        'Paystack reference ' + reference,
        obligation.session == null ? null : String(obligation.session),
      ]
    );

    const obligationUpdate = await client.query(
      `UPDATE student_fee_obligations
          SET amount_paid = amount_paid + $2::numeric,
              balance = 0,
              status = 'PAID'
        WHERE id = $1 AND student_id = $3 AND balance = $2::numeric
        RETURNING id`,
      [attempt.obligationId, String(attemptRow.amount), studentId]
    );
    if (obligationUpdate.rowCount !== 1) {
      throw conflict('The fee obligation changed while settlement was being recorded.');
    }

    const allocationId = crypto.randomUUID();
    await client.query(
      `INSERT INTO student_payment_allocations
        (id, payment_id, obligation_id, fee_catalog_item_id,
         fee_name_snapshot, fee_category_snapshot, amount_allocated)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric)`,
      [
        allocationId,
        paymentId,
        attempt.obligationId,
        String(obligation.fee_catalog_item_id),
        String(obligation.fee_name_snapshot),
        String(obligation.fee_category_snapshot),
        String(attemptRow.amount),
      ]
    );

    const attemptUpdate = await client.query(
      `UPDATE payment_provider_attempts
          SET status = 'VERIFIED',
              provider_transaction_id = $2::bigint,
              payment_id = $3,
              verified_at = $4
        WHERE id = $1 AND status = 'PENDING'
        RETURNING id`,
      [attempt.id, providerTransactionId, paymentId, verifiedAtIso]
    );
    if (attemptUpdate.rowCount !== 1) {
      throw conflict('The Paystack attempt changed while settlement was being recorded.');
    }

    await client.query(
      `INSERT INTO fee_audit_logs
        (id, actor_user_id, action, resource_type, resource_id, details, ip_address)
       VALUES ($1, $2, 'PAYSTACK_PAYMENT_SETTLED', 'STUDENT_PAYMENT', $3, $4::jsonb, $5)`,
      [
        crypto.randomUUID(),
        recordedBy,
        paymentId,
        JSON.stringify({
          reference,
          providerTransactionId,
          studentId,
          obligationId: attempt.obligationId,
          amount: Number(attemptRow.amount),
          currency: 'NGN',
          receiptNumber,
        }),
        input.ipAddress?.trim() || null,
      ]
    );

    await client.query('COMMIT');
    const paymentRow = paymentResult.rows[0];
    return {
      alreadyProcessed: false,
      payment: {
        id: String(paymentRow.id),
        receiptNumber: String(paymentRow.receipt_number),
        studentId: String(paymentRow.student_id),
        amount: Number(paymentRow.amount),
        method: 'PAYSTACK',
        recordedBy: String(paymentRow.recorded_by),
        recordedAt: paymentRow.recorded_at instanceof Date
          ? paymentRow.recorded_at.toISOString()
          : String(paymentRow.recorded_at),
      },
      allocations: [{
        obligationId: attempt.obligationId,
        feeCatalogItemId: String(obligation.fee_catalog_item_id),
        feeNameSnapshot: String(obligation.fee_name_snapshot),
        feeCategorySnapshot: String(obligation.fee_category_snapshot),
        amountAllocated: Number(attemptRow.amount),
      }],
    };
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (error?.code === '23505') {
      throw conflict('A unique payment or provider transaction constraint prevented settlement.');
    }
    throw error;
  } finally {
    client.release();
  }
}
