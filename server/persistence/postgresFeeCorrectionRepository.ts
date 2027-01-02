import crypto from 'node:crypto';
import { withPostgresTransaction } from './postgresTransaction';

export interface ResetPostgresFeeObligationInput {
  studentId: string;
  obligationId: string;
  feeItemId: string;
  reason: string;
  actorUserId: string;
  correctedBy: string;
  ipAddress?: string | null;
}

export interface ResetPostgresFeeObligationResult {
  correction: Record<string, unknown>;
  obligation: {
    id: string;
    studentId: string;
    feeCatalogItemId: string;
    amountDue: string;
    amountPaid: '0';
    balance: string;
    status: 'UNPAID';
  };
  abandonedPaymentReferences: string[];
}

function decimalCents(value: unknown, field: string): bigint {
  const text = String(value ?? '');
  const match = /^(0|[1-9]\\d*)(?:\\.(\\d{1,2}))?$/.exec(text);
  if (!match) throw new Error(`[EDOCASTI] ${field} is not a valid exact decimal amount.`);
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0') || '0');
}

function required(value: unknown, field: string, max = 191): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new Error(`[EDOCASTI] Fee reset requires a valid ${field}.`);
  }
  return value.trim();
}

/**
 * Reopens one exact relational obligation. The obligation, pending Paystack
 * attempts, correction history and immutable audit event share one transaction.
 * Payment/allocation rows are never edited or deleted.
 */
export async function resetPostgresFeeObligation(
  input: ResetPostgresFeeObligationInput,
): Promise<ResetPostgresFeeObligationResult> {
  const studentId = required(input.studentId, 'student ID');
  const obligationId = required(input.obligationId, 'obligation ID');
  const feeItemId = required(input.feeItemId, 'fee item ID');
  const actorUserId = required(input.actorUserId, 'actor user ID');
  const correctedBy = required(input.correctedBy, 'actor display');
  const reason = required(input.reason, 'correction reason', 2000);
  if (reason.length < 3) throw new Error('[EDOCASTI] Fee reset reason must contain at least three characters.');

  return withPostgresTransaction(async (tx) => {
    // Serialize against checkout creation before locking pending attempts.
    await tx.query(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      [`fee-obligation:${obligationId}`],
    );
    // Match the settlement lock order (attempt first, obligation second) to
    // avoid a reset/settlement deadlock when both operations race.
    const pending = await tx.query(
      `UPDATE payment_provider_attempts
          SET status = 'ABANDONED'
        WHERE provider = 'PAYSTACK'
          AND student_id = $1
          AND obligation_id = $2
          AND status = 'PENDING'
        RETURNING provider_reference`,
      [studentId, obligationId],
    );
    const abandonedPaymentReferences = pending.rows.map((item) => String(item.provider_reference));

    const found = await tx.query(
      `SELECT id, student_id, fee_catalog_item_id, fee_name_snapshot,
              amount_due::text AS amount_due, amount_paid::text AS amount_paid,
              balance::text AS balance, status
         FROM student_fee_obligations
        WHERE id = $1 AND student_id = $2
        FOR UPDATE`,
      [obligationId, studentId],
    );
    const row = found.rows[0];
    if (!row) {
      const error = new Error('The exact fee obligation was not found for this student.') as Error & { statusCode?: number; code?: string };
      error.statusCode = 404;
      error.code = 'FEE_OBLIGATION_NOT_FOUND';
      throw error;
    }
    if (String(row.fee_catalog_item_id) !== feeItemId && String(row.id) !== feeItemId) {
      const error = new Error('The supplied fee item does not match the selected obligation.') as Error & { statusCode?: number; code?: string };
      error.statusCode = 409;
      error.code = 'FEE_OBLIGATION_ITEM_MISMATCH';
      throw error;
    }

    const amountDue = String(row.amount_due ?? '');
    const amountPaid = String(row.amount_paid ?? '');
    const balance = String(row.balance ?? '');
    const amountDueCents = decimalCents(amountDue, 'Fee amount due');
    const amountPaidCents = decimalCents(amountPaid, 'Fee amount paid');
    const balanceCents = decimalCents(balance, 'Fee balance');
    if (amountDueCents <= 0n || amountPaidCents < 0n || balanceCents < 0n ||
        amountPaidCents + balanceCents !== amountDueCents) {
      throw new Error('[EDOCASTI] Fee obligation amounts are inconsistent; no reset was applied.');
    }
    if (String(row.status) === 'UNPAID' && Number(amountPaid) === 0 && Number(balance) === Number(amountDue)) {
      const error = new Error('This fee obligation is already fully unpaid; no duplicate correction was created.') as Error & { statusCode?: number; code?: string };
      error.statusCode = 409;
      error.code = 'FEE_OBLIGATION_ALREADY_UNPAID';
      throw error;
    }

    const correctedAt = new Date().toISOString();
    const correctionId = `fsc-${crypto.randomUUID()}`;
    const updated = await tx.query(
      `UPDATE student_fee_obligations
          SET amount_paid = 0,
              balance = amount_due,
              status = 'UNPAID'
        WHERE id = $1 AND student_id = $2
        RETURNING id, student_id, fee_catalog_item_id, amount_due::text AS amount_due,
                  amount_paid::text AS amount_paid, balance::text AS balance, status`,
      [obligationId, studentId],
    );
    if (!updated.rows[0]) throw new Error('[EDOCASTI] Fee obligation changed during reset; transaction rolled back.');

    const correctionFeeItemId = `obligation-${obligationId}`;
    const correction = {
      id: correctionId,
      studentId,
      feeItemId: correctionFeeItemId,
      obligationId,
      feeTitle: String(row.fee_name_snapshot),
      sourceType: 'OBLIGATION',
      sourceId: obligationId,
      previousStatus: String(row.status),
      newStatus: 'UNPAID',
      status: 'UNPAID',
      previousAmountPaid: Number(amountPaid),
      newAmountPaid: 0,
      previousAmountWaived: 0,
      newAmountWaived: 0,
      previousBalance: Number(balance),
      newBalance: Number(amountDue),
      reason,
      correctedBy,
      correctedByUserId: actorUserId,
      correctedAt,
      abandonedPaymentReferences,
    };

    await tx.query(
      `INSERT INTO fee_status_corrections
        (id, student_id, fee_item_id, status, corrected_at, payload)
       VALUES ($1, $2, $3, 'UNPAID', $4::timestamptz, $5::jsonb)`,
      [correctionId, studentId, correctionFeeItemId, correctedAt, JSON.stringify(correction)],
    );
    await tx.query(
      `INSERT INTO fee_audit_logs
        (id, actor_user_id, action, resource_type, resource_id, details, ip_address)
       VALUES ($1, $2, 'FEE_OBLIGATION_RESET_TO_UNPAID', 'FINANCE', $3, $4::jsonb, $5)`,
      [
        crypto.randomUUID(),
        actorUserId,
        obligationId,
        JSON.stringify({
          correctionId, studentId, feeItemId: correctionFeeItemId, obligationId,
          previousStatus: String(row.status), newStatus: 'UNPAID',
          previousAmountPaid: Number(amountPaid), newAmountPaid: 0,
          previousBalance: Number(balance), newBalance: Number(amountDue),
          abandonedPaymentReferences, reason, correctedAt,
        }),
        input.ipAddress?.trim() || null,
      ],
    );

    const saved = updated.rows[0];
    return {
      correction,
      obligation: {
        id: String(saved.id),
        studentId: String(saved.student_id),
        feeCatalogItemId: String(saved.fee_catalog_item_id),
        amountDue: String(saved.amount_due),
        amountPaid: '0',
        balance: String(saved.balance),
        status: 'UNPAID',
      },
      abandonedPaymentReferences,
    };
  });
}
