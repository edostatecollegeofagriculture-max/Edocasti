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

export interface PostgresStudentPaymentAllocationEvidence {
  obligationId: string;
  feeCatalogItemId: string;
  feeNameSnapshot: string;
  feeCategorySnapshot: string;
  amountAllocated: string;
}

export interface PostgresStudentPaymentEvidence {
  paymentId: string;
  receiptNumber: string;
  providerReference: string | null;
  studentId: string;
  amount: string;
  method: string;
  recordedAt: string | null;
  allocations: PostgresStudentPaymentAllocationEvidence[];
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

function decimalCents(value: string, field: string): bigint {
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error(`[EDOCASTI] PostgreSQL fee evidence row has an invalid ${field}.`);
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0') || '0');
}

function mapPaymentRows(rows: Row[], studentId: string): PostgresStudentPaymentEvidence {
  if (rows.length === 0) throw new Error('[EDOCASTI] PostgreSQL payment evidence group is empty.');
  const first = rows[0];
  const rowStudentId = requiredText(first.student_id, 'payment student id');
  if (rowStudentId !== studentId) {
    throw new Error('[EDOCASTI] PostgreSQL payment evidence crossed student ownership.');
  }

  const paymentId = requiredText(first.payment_id, 'payment id');
  const amount = decimalText(first.amount, 'payment amount');
  const method = requiredText(first.method, 'payment method');
  const receiptNumber = requiredText(first.receipt_number, 'receipt number');
  const providerReference = nullableText(first.provider_reference);
  const allocations: PostgresStudentPaymentAllocationEvidence[] = [];
  let allocatedCents = 0n;

  const providerStatus = nullableText(first.provider_status);
  const providerTransactionId = nullableText(first.provider_transaction_id);
  const verifiedAt = nullableText(first.provider_verified_at);
  const attemptStudentId = nullableText(first.provider_student_id);
  const attemptObligationId = nullableText(first.provider_obligation_id);
  const attemptAmount = first.provider_amount == null ? null : decimalText(first.provider_amount, 'provider attempt amount');
  const evidenceStatus: PostgresPaymentEvidenceStatus =
    method === 'PAYSTACK' && providerStatus === 'VERIFIED' && providerTransactionId && verifiedAt
      ? 'PAYSTACK_VERIFIED'
      : method === 'PAYSTACK'
        ? 'PAYSTACK_UNVERIFIED'
        : 'STAFF_RECORDED_REQUIRES_REVIEW';

  for (const row of rows) {
    if (requiredText(row.payment_id, 'payment id') !== paymentId ||
        requiredText(row.student_id, 'payment student id') !== studentId ||
        decimalText(row.amount, 'payment amount') !== amount ||
        requiredText(row.method, 'payment method') !== method ||
        requiredText(row.receipt_number, 'receipt number') !== receiptNumber) {
      throw new Error('[EDOCASTI] PostgreSQL payment rows disagree within an allocation group.');
    }

    const obligationId = nullableText(row.obligation_id);
    if (obligationId) {
      if (nullableText(row.joined_obligation_id) !== obligationId) {
        throw new Error('[EDOCASTI] PostgreSQL payment allocation does not belong to the payment student.');
      }
      const allocationAmount = decimalText(row.amount_allocated, 'allocated amount');
      allocations.push({
        obligationId,
        feeCatalogItemId: requiredText(row.fee_catalog_item_id, 'allocation fee catalog item id'),
        feeNameSnapshot: requiredText(row.fee_name_snapshot, 'allocation fee name snapshot'),
        feeCategorySnapshot: requiredText(row.fee_category_snapshot, 'allocation fee category snapshot'),
        amountAllocated: allocationAmount,
      });
      allocatedCents += decimalCents(allocationAmount, 'allocated amount');
    } else if (row.amount_allocated != null || row.fee_catalog_item_id != null) {
      throw new Error('[EDOCASTI] PostgreSQL payment allocation is missing its obligation link.');
    }
  }

  if (evidenceStatus === 'PAYSTACK_VERIFIED') {
    if (attemptStudentId !== studentId || !attemptObligationId ||
        !allocations.some((allocation) => allocation.obligationId === attemptObligationId)) {
      throw new Error('[EDOCASTI] Verified provider attempt ownership or obligation linkage is inconsistent.');
    }
    if (attemptAmount !== amount || allocatedCents !== decimalCents(amount, 'payment amount')) {
      throw new Error('[EDOCASTI] Verified provider, payment and total allocation amounts do not match.');
    }
  }

  return {
    paymentId,
    receiptNumber,
    providerReference: evidenceStatus === 'PAYSTACK_VERIFIED' ? requiredText(providerReference, 'provider reference') : null,
    studentId: rowStudentId,
    amount,
    method,
    recordedAt: nullableText(first.recorded_at),
    allocations,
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
 * Requires migrations 001_fee_management_schema.sql and
 * 017_paystack_provider_attempts.sql. It does not query the core users/students tables.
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
                attempt.provider_reference AS provider_reference,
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
        payments: [...paymentResult.rows.reduce((groups, row) => {
          const paymentId = requiredText(row.payment_id, 'payment id');
          const group = groups.get(paymentId) ?? [];
          group.push(row);
          groups.set(paymentId, group);
          return groups;
        }, new Map<string, Row[]>()).values()].map((rows) => mapPaymentRows(rows, studentId)),
      };
    });
  }
}

export const postgresStudentFeeEvidenceRepository = new PostgresStudentFeeEvidenceRepository();
