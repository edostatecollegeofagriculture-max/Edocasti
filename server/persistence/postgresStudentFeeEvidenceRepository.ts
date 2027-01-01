import { withPostgresTransaction } from './postgresTransaction';

export type PostgresPaymentEvidenceStatus =
  | 'PAYSTACK_VERIFIED'
  | 'PAYSTACK_UNVERIFIED'
  | 'STAFF_RECORDED_REQUIRES_REVIEW';

export interface PostgresStudentFeeObligation {
  id: string;
  studentId: string;
  programmeId: string;
  session: string;
  level: string;
  feeCatalogItemId: string;
  feeNameSnapshot: string;
  feeCategorySnapshot: string;
  feeTypeSnapshot: string;
  amountDue: string;
  amountPaid: string;
  balance: string;
  status: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
  dueDate: string | null;
  source: string;
  generatedAt: string | null;
}

export interface PostgresStudentPaymentEvidence {
  paymentId: string;
  receiptNumber: string;
  studentId: string;
  amount: string;
  method: string;
  recordedAt: string | null;
  obligationId: string | null;
  feeCatalogItemId: string | null;
  feeNameSnapshot: string | null;
  feeCategorySnapshot: string | null;
  amountAllocated: string | null;
  evidenceStatus: PostgresPaymentEvidenceStatus;
  providerTransactionId: string | null;
  verifiedAt: string | null;
}

export interface PostgresStudentFeeEvidence {
  studentId: string;
  obligations: PostgresStudentFeeObligation[];
  payments: PostgresStudentPaymentEvidence[];
}

type Row = Record<string, unknown>;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`[EDOCASTI] PostgreSQL fee evidence row has an invalid ${field}.`);
  }
  return value;
}

function nullableText(value: unknown): string | null {
  return value == null ? null : value instanceof Date ? value.toISOString() : String(value);
}

function decimalText(value: unknown, field: string): string {
  const raw = String(value ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw)) {
    throw new Error(`[EDOCASTI] PostgreSQL fee evidence row has an invalid ${field}.`);
  }
  return raw;
}

function mapObligation(row: Row): PostgresStudentFeeObligation {
  const status = requiredText(row.status, 'obligation status');
  if (!['UNPAID', 'PARTIALLY_PAID', 'PAID'].includes(status)) {
    throw new Error('[EDOCASTI] PostgreSQL fee obligation has an unknown status.');
  }
  return {
    id: requiredText(row.id, 'obligation id'),
    studentId: requiredText(row.student_id, 'student id'),
    programmeId: requiredText(row.programme_id, 'programme id'),
    session: requiredText(row.session, 'session'),
    level: requiredText(row.level, 'level'),
    feeCatalogItemId: requiredText(row.fee_catalog_item_id, 'fee catalog item id'),
    feeNameSnapshot: requiredText(row.fee_name_snapshot, 'fee name snapshot'),
    feeCategorySnapshot: requiredText(row.fee_category_snapshot, 'fee category snapshot'),
    feeTypeSnapshot: requiredText(row.fee_type_snapshot, 'fee type snapshot'),
    amountDue: decimalText(row.amount_due, 'amount due'),
    amountPaid: decimalText(row.amount_paid, 'amount paid'),
    balance: decimalText(row.balance, 'balance'),
    status: status as PostgresStudentFeeObligation['status'],
    dueDate: nullableText(row.due_date),
    source: requiredText(row.source, 'obligation source'),
    generatedAt: nullableText(row.generated_at),
  };
}

function mapPayment(row: Row, studentId: string): PostgresStudentPaymentEvidence {
  const rowStudentId = requiredText(row.student_id, 'payment student id');
  if (rowStudentId !== studentId) {
    throw new Error('[EDOCASTI] PostgreSQL payment evidence crossed student ownership.');
  }
  const obligationId = nullableText(row.obligation_id);
  if (obligationId && nullableText(row.joined_obligation_id) !== obligationId) {
    throw new Error('[EDOCASTI] PostgreSQL payment allocation does not belong to the payment student.');
  }

  const method = requiredText(row.method, 'payment method');
  const providerStatus = nullableText(row.provider_status);
  const providerTransactionId = nullableText(row.provider_transaction_id);
  const verifiedAt = nullableText(row.provider_verified_at);
  const attemptStudentId = nullableText(row.provider_student_id);
  const attemptObligationId = nullableText(row.provider_obligation_id);
  const attemptAmount = row.provider_amount == null ? null : decimalText(row.provider_amount, 'provider attempt amount');
  const evidenceStatus: PostgresPaymentEvidenceStatus =
    method === 'PAYSTACK' && providerStatus === 'VERIFIED' && providerTransactionId && verifiedAt
      ? 'PAYSTACK_VERIFIED'
      : method === 'PAYSTACK'
        ? 'PAYSTACK_UNVERIFIED'
        : 'STAFF_RECORDED_REQUIRES_REVIEW';

  if (evidenceStatus === 'PAYSTACK_VERIFIED') {
    if (attemptStudentId !== studentId || !obligationId || attemptObligationId !== obligationId) {
      throw new Error('[EDOCASTI] Verified provider attempt ownership or obligation linkage is inconsistent.');
    }
    if (attemptAmount !== decimalText(row.amount, 'payment amount') ||
        attemptAmount !== decimalText(row.amount_allocated, 'allocated amount')) {
      throw new Error('[EDOCASTI] Verified provider attempt, payment and allocation amounts do not match.');
    }
  }

  return {
    paymentId: requiredText(row.payment_id, 'payment id'),
    receiptNumber: requiredText(row.receipt_number, 'receipt number'),
    studentId: rowStudentId,
    amount: decimalText(row.amount, 'payment amount'),
    method,
    recordedAt: nullableText(row.recorded_at),
    obligationId,
    feeCatalogItemId: nullableText(row.fee_catalog_item_id),
    feeNameSnapshot: nullableText(row.fee_name_snapshot),
    feeCategorySnapshot: nullableText(row.fee_category_snapshot),
    amountAllocated: row.amount_allocated == null ? null : decimalText(row.amount_allocated, 'allocated amount'),
    evidenceStatus,
    providerTransactionId: evidenceStatus === 'PAYSTACK_VERIFIED' ? providerTransactionId : null,
    verifiedAt: evidenceStatus === 'PAYSTACK_VERIFIED' ? verifiedAt : null,
  };
}

/**
 * Read-only PostgreSQL view of a student's fee obligations and payment evidence.
 * It never changes balances, allocates funds, or decides whether a document or
 * registration gate should pass. Paystack verification is recognized only
 * through the linked VERIFIED provider-attempt ledger row.
 *
 * Requires migrations 001_fee_management_schema.sql, 010_core_entities_and_legacy_finance.sql
 * and 017_paystack_provider_attempts.sql to have been applied to the target schema.
 */
export class PostgresStudentFeeEvidenceRepository {
  async findByStudentId(studentIdInput: string): Promise<PostgresStudentFeeEvidence> {
    const studentId = requiredText(studentIdInput, 'student id');
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');

      const obligationResult = await transaction.query(
        `SELECT id, student_id, programme_id, session, level,
                fee_catalog_item_id, fee_name_snapshot, fee_category_snapshot,
                fee_type_snapshot, amount_due::text AS amount_due,
                amount_paid::text AS amount_paid, balance::text AS balance,
                status, due_date, source, generated_at
           FROM student_fee_obligations
          WHERE student_id = $1
          ORDER BY session DESC, generated_at DESC, id ASC`,
        [studentId],
      );

      const paymentResult = await transaction.query(
        `SELECT p.id AS payment_id, p.receipt_number, p.student_id,
                p.amount::text AS amount, p.method, p.recorded_at,
                a.obligation_id, o.id AS joined_obligation_id,
                a.fee_catalog_item_id, a.fee_name_snapshot,
                a.fee_category_snapshot, a.amount_allocated::text AS amount_allocated,
                attempt.status AS provider_status,
                attempt.student_id AS provider_student_id,
                attempt.obligation_id AS provider_obligation_id,
                attempt.amount::text AS provider_amount,
                attempt.provider_transaction_id::text AS provider_transaction_id,
                attempt.verified_at AS provider_verified_at
           FROM student_payments p
           LEFT JOIN student_payment_allocations a ON a.payment_id = p.id
           LEFT JOIN student_fee_obligations o
             ON o.id = a.obligation_id AND o.student_id = p.student_id
           LEFT JOIN payment_provider_attempts attempt
             ON attempt.payment_id = p.id AND attempt.provider = 'PAYSTACK'
          WHERE p.student_id = $1
          ORDER BY p.recorded_at DESC, p.id ASC, a.id ASC`,
        [studentId],
      );

      return {
        studentId,
        obligations: obligationResult.rows.map(mapObligation),
        payments: paymentResult.rows.map((row) => mapPayment(row, studentId)),
      };
    });
  }
}

export const postgresStudentFeeEvidenceRepository = new PostgresStudentFeeEvidenceRepository();
