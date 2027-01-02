import crypto from 'node:crypto';
import { getPgClient } from '../neon';
import { db } from '../db';
import { postgresStudentFeeEvidenceRepository, type PostgresStudentFeeEvidence } from '../persistence/postgresStudentFeeEvidenceRepository';
import { postgresClearanceRepository } from '../persistence/postgresClearanceRepository';

import {
  getStudentFeesPg,
  getStudentPaymentHistoryPg,
  listFeeWorkflowAssignments,
  resolveSystemWorkflowFeeAmount,
} from './fees';
import {
  getMysqlPaystackAttempt,
  resolveMysqlAcceptanceFeeAndObligation,
} from './mysqlFeeRepository';

export type ClearanceStatus =
  | 'NOT_STARTED'
  | 'PAYMENT_REQUIRED'
  | 'ELIGIBLE'
  | 'ISSUED'
  | 'REVOKED';

export type ClearanceEvaluationStatus =
  | 'ELIGIBLE'
  | 'PAYMENT_REQUIRED'
  | 'PAYMENT_UNVERIFIED'
  | 'NOT_ACCEPTED'
  | 'INCOMPLETE_STUDENT'
  | 'CONFIGURATION_ERROR';

export interface AcceptanceFeeResolution {
  feeCatalogItemId: string;
  feeName: string;
  feeCode: string;
  amount: number;
  obligationId: string;
  obligationAmountDue: number;
  obligationAmountPaid: number;
  obligationBalance: number;
  obligationStatus: string;
  source: string;
}

export interface VerifiedClearancePayment {
  reference: string;
  provider: string;
  status: 'VERIFIED';
  amount: number;
  verifiedAt: string;
  providerTransactionId: string | null;
  source: 'STATE_PAYMENTS' | 'MYSQL_RELATIONAL_LEDGER' | 'POSTGRES_RELATIONAL_LEDGER';
}

export interface StudentClearanceEvaluation {
  status: ClearanceEvaluationStatus;
  eligible: boolean;
  clearanceStatus: ClearanceStatus;
  message: string;
  student: Record<string, any>;
  application: Record<string, any>;
  acceptanceFee: AcceptanceFeeResolution | null;
  payment: VerifiedClearancePayment | null;
  paymentStatus:
    | 'PAID_AND_VERIFIED'
    | 'PAYMENT_REQUIRED'
    | 'PAYMENT_UNVERIFIED';
  clearanceRecord: Record<string, any> | null;
  formContext?: {
    user: Record<string, any>;
    programme: Record<string, any>;
    department: Record<string, any>;
    settings: { currentSession: string | null; currentSemester: string | null };
  };
}

export interface ClearanceFormData {
  studentId: string;
  fullName: string;
  matriculationNumber: string;
  applicationNumber: string | null;
  programmeName: string;
  departmentName: string;
  qualificationLevel: string;
  admissionSession: string;
  currentAcademicSession: string;
  currentSemester: string;
  admissionStatus: string;
  photoUrl: string;
  acceptanceFee: {
    name: string;
    amount: number;
    paymentStatus: 'PAID_AND_VERIFIED';
    verificationStatus: 'SERVER_VERIFIED';
    paymentReference: string;
  };
  clearanceReference: string;
  clearanceDate: string;
  eligibilityStatus: 'ELIGIBLE';
  registryInstructions:
    'This form confirms acceptance-fee payment and eligibility for post-admission clearance. Registry document review remains separate.';
  documentReference: string;
}

export class ClearanceError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

function money(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function requireText(value: unknown, field: string): string {
  const clean = text(value);
  if (!clean) {
    throw new ClearanceError(
      `${field} is missing from the authoritative student record.`,
      'CLEARANCE_INCOMPLETE_STUDENT',
      422
    );
  }
  return clean;
}

function field(row: Record<string, any>, camel: string, snake: string): any {
  return row[camel] !== undefined ? row[camel] : row[snake];
}

function normalizeFeeCatalogItem(row: Record<string, any>): Record<string, any> {
  return {
    id: text(field(row, 'id', 'id')),
    name: text(field(row, 'name', 'name')),
    amount: money(field(row, 'amount', 'amount')),
    feeType: text(field(row, 'feeType', 'fee_type')),
    category: text(field(row, 'category', 'category')),
    isActive:
      field(row, 'isActive', 'is_active') === true ||
      String(field(row, 'isActive', 'is_active')).toLowerCase() === 'true' ||
      Number(field(row, 'isActive', 'is_active')) === 1,
    feeCode: text(field(row, 'feeCode', 'fee_code')),
  };
}

function latestAcceptanceReset(
  state: Record<string, any>,
  student: Record<string, any>,
  obligationId?: string
): Record<string, any> | null {
  const targets = new Set([
    `acceptance-${String(student.id)}`,
    obligationId ? `obligation-${String(obligationId)}` : '',
  ].filter(Boolean));
  const corrections = Array.isArray(state.feeStatusCorrections) ? state.feeStatusCorrections : [];
  const latest = corrections.find((entry: any) =>
    String(entry.studentId) === String(student.id) &&
    targets.has(String(entry.feeItemId))
  );
  return latest && String(latest.status || '').toUpperCase() === 'UNPAID' ? latest : null;
}

function paymentOccurredAfterReset(
  payment: Record<string, any>,
  reset: Record<string, any> | null
): boolean {
  if (!reset) return true;
  const verifiedAt = Date.parse(String(payment.verifiedAt || payment.paidAt || ''));
  const resetAt = Date.parse(String(reset.correctedAt || ''));
  return Number.isFinite(verifiedAt) && Number.isFinite(resetAt) && verifiedAt > resetAt;
}

function findLegacyVerifiedAcceptancePayment(
  state: Record<string, any>,
  student: Record<string, any>
): Record<string, any> | null {
  const expectedFeeItemId = `acceptance-${String(student.id)}`;
  const reset = latestAcceptanceReset(state, student);

  const matches = (state.payments || []).filter((payment: any) =>
    String(payment.status || '').toUpperCase() === 'VERIFIED' &&
    String(payment.provider || '').toUpperCase() === 'PAYSTACK' &&
    String(payment.studentId || '') === String(student.id) &&
    String(payment.feeItemId || '') === expectedFeeItemId &&
    String(payment.currency || '').toUpperCase() === 'NGN' &&
    /acceptance\s+fee/i.test(text(payment.title)) &&
    Boolean(text(payment.reference)) &&
    Boolean(text(payment.verifiedAt)) &&
    Boolean(text(payment.providerTransactionId)) &&
    money(payment.amount) > 0 &&
    paymentOccurredAfterReset(payment, reset)
  );

  if (matches.length > 1) {
    throw new ClearanceError(
      'Multiple verified legacy acceptance-fee payments require reconciliation.',
      'ACCEPTANCE_FEE_PAYMENT_AMBIGUOUS',
      409
    );
  }

  return matches[0] || null;
}
async function resolveStateAcceptanceFee(
  state: Record<string, any>,
  student: Record<string, any>
): Promise<AcceptanceFeeResolution> {
  const assignments = db.getDatabaseAdapter() === 'sqlite'
    ? await listFeeWorkflowAssignments()
    : [];

  const acceptanceAssignments = assignments.filter(
    (assignment: any) =>
      assignment.systemCode === 'ACCEPTANCE_GENERAL' &&
      assignment.isActive === true &&
      Boolean(assignment.feeCatalogItemId) &&
      assignment.feeItem?.isActive === true
  );

  if (acceptanceAssignments.length > 1) {
    throw new ClearanceError(
      'Multiple Fee Items are assigned to the acceptance workflow.',
      'ACCEPTANCE_FEE_ASSIGNMENT_AMBIGUOUS',
      409
    );
  }

  const assignedFeeItemId = acceptanceAssignments[0]?.feeCatalogItemId || null;

  const catalogItems = (state.feeCatalogItems || [])
    .map(normalizeFeeCatalogItem)
    .filter(
      (item: Record<string, any>) =>
        assignedFeeItemId !== null &&
        item.id === assignedFeeItemId &&
        item.isActive
    );

  // Recognise an existing, server-verified legacy acceptance payment.
  if (catalogItems.length === 0) {
    const reset = latestAcceptanceReset(state, student);
    const legacyPayment = findLegacyVerifiedAcceptancePayment(state, student);

    if (legacyPayment) {
      const verifiedAmount = money(legacyPayment.amount);
      return {
        feeCatalogItemId: text(legacyPayment.feeItemId),
        feeName: text(legacyPayment.title),
        feeCode: 'ACCEPTANCE_FEE',
        amount: verifiedAmount,
        obligationId: text(legacyPayment.feeItemId),
        obligationAmountDue: verifiedAmount,
        obligationAmountPaid: verifiedAmount,
        obligationBalance: 0,
        obligationStatus: 'PAID',
        source: 'LEGACY_VERIFIED_PAYMENT',
      };
    }
    if (reset) {
      const configuredAmount = money(
        (await resolveSystemWorkflowFeeAmount('ACCEPTANCE_GENERAL')) ?? 0
      );
      if (configuredAmount > 0) {
        return {
          feeCatalogItemId: `legacy-acceptance-${String(student.id)}`,
          feeName: 'Admission Acceptance Fee',
          feeCode: 'ACCEPTANCE_FEE',
          amount: configuredAmount,
          obligationId: `acceptance-${String(student.id)}`,
          obligationAmountDue: configuredAmount,
          obligationAmountPaid: 0,
          obligationBalance: configuredAmount,
          obligationStatus: 'UNPAID',
          source: 'LEGACY_VERIFIED_PAYMENT',
        };
      }
    }
  }
  if (catalogItems.length !== 1) {
    throw new ClearanceError(
      'A single active, compulsory, one-time ACCEPTANCE_FEE catalog item is required.',
      'ACCEPTANCE_FEE_NOT_CONFIGURED',
      409
    );
  }

  const catalogItem = catalogItems[0];
  if (!Number.isFinite(catalogItem.amount) || catalogItem.amount <= 0) {
    throw new ClearanceError(
      'The ACCEPTANCE_FEE catalog item has an invalid amount.',
      'ACCEPTANCE_FEE_INVALID_AMOUNT',
      409
    );
  }

  const programmeId = text(student.programmeId);
  const session = text(student.sessionAdmitted);
  const level = text(student.level);
  const schedules = (state.programFeeSchedules || []).filter((schedule: any) => {
    const scheduleLevel = text(field(schedule, 'level', 'level'));
    return (
      text(field(schedule, 'programmeId', 'programme_id')) === programmeId &&
      text(field(schedule, 'session', 'session')) === session &&
      (scheduleLevel === level || scheduleLevel.toUpperCase() === 'ALL') &&
      text(field(schedule, 'status', 'status')).toUpperCase() === 'PUBLISHED' &&
      (field(schedule, 'isActive', 'is_active') === true ||
        String(field(schedule, 'isActive', 'is_active')).toLowerCase() === 'true')
    );
  });

  if (schedules.length !== 1) {
    throw new ClearanceError(
      'A single active published fee schedule is required for this admitted student.',
      'ACCEPTANCE_FEE_SCHEDULE_NOT_CONFIGURED',
      409
    );
  }

  const scheduleId = text(field(schedules[0], 'id', 'id'));
  const scheduleItems = (state.programFeeScheduleItems || []).filter(
    (item: any) =>
      text(field(item, 'scheduleId', 'schedule_id')) === scheduleId &&
      text(field(item, 'feeCatalogItemId', 'fee_catalog_item_id')) === catalogItem.id &&
      text(field(item, 'feeCategorySnapshot', 'fee_category_snapshot')).toUpperCase() ===
        'COMPULSORY' &&
      text(field(item, 'feeTypeSnapshot', 'fee_type_snapshot')).toUpperCase() ===
        'ONE_TIME'
  );

  if (scheduleItems.length !== 1) {
    throw new ClearanceError(
      'The published schedule does not contain the required ACCEPTANCE_FEE item.',
      'ACCEPTANCE_FEE_SCHEDULE_ITEM_MISSING',
      409
    );
  }

  // The published schedule establishes applicability only.
  // The active Fee Item catalogue is the configured price source.
  const scheduleItem = scheduleItems[0];
  const obligations = (state.studentFeeObligations || []).filter(
    (obligation: any) =>
      text(field(obligation, 'studentId', 'student_id')) === text(student.id) &&
      text(field(obligation, 'feeCatalogItemId', 'fee_catalog_item_id')) ===
        catalogItem.id &&
      text(field(obligation, 'source', 'source')).toUpperCase() === 'ADMISSION'
  );

  if (obligations.length !== 1) {
    throw new ClearanceError(
      obligations.length === 0
        ? 'No admission acceptance-fee obligation exists for this student.'
        : 'Multiple admission acceptance-fee obligations exist for this student.',
      obligations.length === 0
        ? 'ACCEPTANCE_FEE_OBLIGATION_MISSING'
        : 'ACCEPTANCE_FEE_OBLIGATION_DUPLICATE',
      409
    );
  }

  const obligation = obligations[0];
  const amountDue = money(field(obligation, 'amountDue', 'amount_due'));
  if (!Number.isFinite(amountDue) || amountDue <= 0) {
    throw new ClearanceError(
      'The existing acceptance-fee obligation has an invalid amount.',
      'ACCEPTANCE_FEE_OBLIGATION_INVALID_AMOUNT',
      409
    );
  }
  const obligationId = text(field(obligation, 'id', 'id'));
  const reset = latestAcceptanceReset(state, student, obligationId);
  const storedPaid = money(field(obligation, 'amountPaid', 'amount_paid'));
  const lastPaymentAt = text(field(obligation, 'lastPaymentAt', 'last_payment_at'));
  const paidAfterReset = Boolean(
    reset && lastPaymentAt &&
    Date.parse(lastPaymentAt) > Date.parse(String(reset.correctedAt || ''))
  );
  const obligationAmountPaid = reset && !paidAfterReset ? 0 : storedPaid;
  const obligationBalance = reset
    ? Math.max(0, money(amountDue - obligationAmountPaid))
    : money(field(obligation, 'balance', 'balance'));
  const obligationStatus = reset
    ? obligationBalance <= 0
      ? 'PAID'
      : obligationAmountPaid > 0
        ? 'PARTIALLY_PAID'
        : 'UNPAID'
    : text(field(obligation, 'status', 'status')).toUpperCase();

  return {
    feeCatalogItemId: catalogItem.id,
    feeName: catalogItem.name,
    feeCode: 'ACCEPTANCE_FEE',
    amount: amountDue,
    obligationId,
    obligationAmountDue: amountDue,
    obligationAmountPaid,
    obligationBalance,
    obligationStatus,
    source: text(field(obligation, 'source', 'source')).toUpperCase(),
  };
}

async function resolveRelationalAcceptanceFee(
  student: Record<string, any>
): Promise<AcceptanceFeeResolution> {
  const adapter = db.getDatabaseAdapter();
  if (adapter === 'mysql') {
    const resolved = await resolveMysqlAcceptanceFeeAndObligation({
      studentId: String(student.id || ''),
      programmeId: String(student.programmeId || ''),
      session: String(student.sessionAdmitted || ''),
      level: String(student.level || ''),
      factory: (code, status, message) =>
        new ClearanceError(message, code, status)
    });

    const catalog = resolved.catalog;
    const obligation = resolved.obligation;
    const amountDue = money(obligation.amount_due);

    return {
      feeCatalogItemId: String(catalog.id),
      feeName: String(catalog.name),
      feeCode: 'ACCEPTANCE_FEE',
      amount: amountDue,
      obligationId: String(obligation.id),
      obligationAmountDue: amountDue,
      obligationAmountPaid: money(obligation.amount_paid),
      obligationBalance: money(obligation.balance),
      obligationStatus: String(obligation.status || '').toUpperCase(),
      source: String(obligation.source || '').toUpperCase(),
    };
  }
  if (adapter === 'postgres') {
    const client = await getPgClient();
    if (!client) {
      throw new ClearanceError(
        'PostgreSQL fee configuration is unavailable.',
        'ACCEPTANCE_FEE_CONFIGURATION_UNAVAILABLE',
        503
      );
    }
    try {
      const result = await client.query(
        `
        SELECT o.id, o.student_id, o.amount_due, o.amount_paid, o.balance,
               o.status, o.source, fc.id AS catalog_id, fc.name AS catalog_name,
               fc.amount AS catalog_amount, fc.fee_code,
               si.fee_category_snapshot, si.fee_type_snapshot,
               si.amount_override, si.base_amount_snapshot
          FROM student_fee_obligations o
          JOIN fee_catalog fc ON fc.id = o.fee_catalog_item_id
          JOIN program_fee_schedule_items si ON si.fee_catalog_item_id = fc.id
          JOIN program_fee_schedule ps ON ps.id = si.schedule_id
         WHERE o.student_id = $1
           AND o.source = 'ADMISSION'
           AND fc.fee_code = 'ACCEPTANCE_FEE'
           AND fc.is_active = TRUE
           AND ps.programme_id = $2
           AND ps.session = $3
           AND (ps.level = $4 OR ps.level = 'All')
           AND ps.status = 'PUBLISHED'
           AND ps.is_active = TRUE
           AND si.fee_category_snapshot = 'COMPULSORY'
           AND si.fee_type_snapshot = 'ONE_TIME'
        `,
        [
          String(student.id),
          String(student.programmeId || ''),
          String(student.sessionAdmitted || ''),
          String(student.level || ''),
        ]
      );
      if (result.rows.length !== 1) {
        throw new ClearanceError(
          result.rows.length === 0
            ? 'The published admission schedule does not contain the required ACCEPTANCE_FEE obligation.'
            : 'Multiple acceptance-fee obligations match the published schedule.',
          result.rows.length === 0
            ? 'ACCEPTANCE_FEE_OBLIGATION_MISSING'
            : 'ACCEPTANCE_FEE_OBLIGATION_DUPLICATE',
          409
        );
      }
      const row = result.rows[0];
      const catalogAmount = money(row.catalog_amount);
      const obligationAmount = money(row.amount_due);
      if (
        !Number.isFinite(catalogAmount) ||
        catalogAmount <= 0 ||
        !Number.isFinite(obligationAmount) ||
        obligationAmount <= 0
      ) {
        throw new ClearanceError(
          'The acceptance-fee catalogue or existing obligation amount is invalid.',
          'ACCEPTANCE_FEE_INVALID_AMOUNT',
          409
        );
      }
      const obligationId = String(row.id);
      const reset = await postgresClearanceRepository.findFeeStatusCorrection(
        String(student.id),
        ['acceptance-' + String(student.id), 'obligation-' + obligationId]
      );
      const resetApplies = String(reset?.status || reset?.newStatus || '').toUpperCase() === 'UNPAID';
      const amountPaid = resetApplies ? 0 : money(row.amount_paid);
      const balance = resetApplies ? obligationAmount : money(row.balance);
      const obligationStatus = resetApplies ? 'UNPAID' : String(row.status || '').toUpperCase();
      return {
        feeCatalogItemId: String(row.catalog_id),
        feeName: String(row.catalog_name),
        feeCode: 'ACCEPTANCE_FEE',
        amount: obligationAmount,
        obligationId,
        obligationAmountDue: obligationAmount,
        obligationAmountPaid: amountPaid,
        obligationBalance: balance,
        obligationStatus,
        source: String(row.source || '').toUpperCase(),
      };
    } finally {
      client.release();
    }
  }

  throw new ClearanceError(
    'The current database adapter does not support acceptance-fee clearance.',
    'CLEARANCE_ADAPTER_UNSUPPORTED',
    503
  );
}

export async function resolveAcceptanceFeeForStudent(
  state: Record<string, any>,
  student: Record<string, any>
): Promise<AcceptanceFeeResolution> {
  const adapter = db.getDatabaseAdapter();
  if (adapter === 'sqlite' || adapter === 'json') {
    return await resolveStateAcceptanceFee(state, student);
  }
  return resolveRelationalAcceptanceFee(student);
}

export function findPostgresVerifiedAcceptancePayment(
  evidence: PostgresStudentFeeEvidence,
  student: Record<string, any>,
  resolution: AcceptanceFeeResolution,
  reset: Record<string, any> | null
): VerifiedClearancePayment | null {
  if (String(evidence.studentId) !== String(student.id)) return null;
  const matches = evidence.payments.filter((payment) => {
    if (payment.studentId !== String(student.id) ||
        payment.evidenceStatus !== 'PAYSTACK_VERIFIED' ||
        payment.method.toUpperCase() !== 'PAYSTACK' ||
        !payment.providerReference ||
        !payment.providerTransactionId ||
        !payment.verifiedAt ||
        Math.abs(money(payment.amount) - resolution.obligationAmountDue) > 0.001 ||
        !paymentOccurredAfterReset({ verifiedAt: payment.verifiedAt }, reset)) {
      return false;
    }
    return payment.allocations.some((allocation) =>
      allocation.obligationId === resolution.obligationId &&
      allocation.feeCatalogItemId === resolution.feeCatalogItemId &&
      Math.abs(money(allocation.amountAllocated) - resolution.obligationAmountDue) <= 0.001
    );
  });
  if (matches.length > 1) {
    throw new ClearanceError(
      'Multiple verified PostgreSQL acceptance-fee payments require reconciliation.',
      'ACCEPTANCE_FEE_PAYMENT_AMBIGUOUS',
      409
    );
  }
  const payment = matches[0];
  if (!payment) return null;
  return {
    reference: payment.providerReference!,
    provider: 'Paystack',
    status: 'VERIFIED',
    amount: money(payment.amount),
    verifiedAt: payment.verifiedAt!,
    providerTransactionId: payment.providerTransactionId,
    source: 'POSTGRES_RELATIONAL_LEDGER',
  };
}

async function findVerifiedPayment(
  state: Record<string, any>,
  student: Record<string, any>,
  resolution: AcceptanceFeeResolution
): Promise<VerifiedClearancePayment | null> {
  const adapter = db.getDatabaseAdapter();

  if (resolution.source === 'LEGACY_VERIFIED_PAYMENT') {
    const legacyPayment = findLegacyVerifiedAcceptancePayment(state, student);
    if (!legacyPayment) return null;

    return {
      reference: text(legacyPayment.reference),
      provider: 'Paystack',
      status: 'VERIFIED',
      amount: money(legacyPayment.amount),
      verifiedAt: text(legacyPayment.verifiedAt),
      providerTransactionId: text(legacyPayment.providerTransactionId),
      source: 'STATE_PAYMENTS',
    };
  }
  if (adapter === 'postgres') {
    const evidence = await postgresStudentFeeEvidenceRepository.findByStudentId(String(student.id));
    const reset = await postgresClearanceRepository.findFeeStatusCorrection(
      String(student.id),
      ['acceptance-' + String(student.id), 'obligation-' + resolution.obligationId]
    );
    return findPostgresVerifiedAcceptancePayment(evidence, student, resolution, reset);
  }
  if (adapter === 'mysql') {
    const history = await getStudentPaymentHistoryPg(String(student.id));
    const allocations = (history as any).allocations || [];
    const payments = (history as any).payments || [];

    const allocation = allocations.find(
      (item: any) =>
        String(item.obligation_id) === resolution.obligationId &&
        String(item.fee_catalog_item_id) === resolution.feeCatalogItemId &&
        money(item.amount_allocated) >= resolution.amount - 0.001
    );
    if (!allocation) return null;

    const payment = payments.find(
      (item: any) =>
        String(item.id) === String(allocation.payment_id) &&
        String(item.student_id) === String(student.id) &&
        String(item.method || '').toUpperCase() === 'PAYSTACK' &&
        money(item.amount) >= resolution.amount - 0.001
    );
    if (!payment) return null;

    const referenceMatch = text(payment.notes).match(
      /^Paystack reference\s+(.+)$/i
    );
    if (!referenceMatch) return null;

    const reference = referenceMatch[1].trim();
    if (!reference) return null;

    const attempt = await getMysqlPaystackAttempt(reference);

    if (
      !attempt ||
      String(attempt.status || '').toUpperCase() !== 'VERIFIED' ||
      String(attempt.student_id) !== String(student.id) ||
      String(attempt.obligation_id) !== resolution.obligationId ||
      String(attempt.payment_id) !== String(payment.id) ||
      String(attempt.provider_reference) !== reference ||
      String(attempt.currency || '').toUpperCase() !== 'NGN' ||
      !text(attempt.provider_transaction_id) ||
      money(attempt.amount) < resolution.amount - 0.001 ||
      money(allocation.amount_allocated) < resolution.amount - 0.001
    ) {
      return null;
    }

    const verifiedAt =
      attempt.verified_at instanceof Date
        ? attempt.verified_at.toISOString()
        : text(attempt.verified_at);

    if (!verifiedAt) return null;

    return {
      reference,
      provider: 'Paystack',
      status: 'VERIFIED',
      amount: money(allocation.amount_allocated),
      verifiedAt,
      providerTransactionId: String(attempt.provider_transaction_id),
      source: 'MYSQL_RELATIONAL_LEDGER',
    };
  }

  const reset = latestAcceptanceReset(state, student, resolution.obligationId);
  const payment = (state.payments || []).find((item: any) => {
    if (
      String(item.status || '').toUpperCase() !== 'VERIFIED' ||
      String(item.provider || '').toLowerCase() !== 'paystack' ||
      String(item.studentId || '') !== String(student.id) ||
      text(item.currency).toUpperCase() !== 'NGN' ||
      !text(item.verifiedAt) ||
      !text(item.providerTransactionId) ||
      !paymentOccurredAfterReset(item, reset)
    ) {
      return false;
    }

    const exactObligationMatch =
      text(item.obligationId) === resolution.obligationId ||
      text(item.feeItemId) === `acceptance-${String(student.id)}`;

    return exactObligationMatch &&
      money(item.amount) >= resolution.amount - 0.001;
  });

  if (!payment) return null;

  return {
    reference: text(payment.reference),
    provider: 'Paystack',
    status: 'VERIFIED',
    amount: money(payment.amount),
    verifiedAt: text(payment.verifiedAt),
    providerTransactionId: text(payment.providerTransactionId),
    source: 'STATE_PAYMENTS',
  };
}
export async function evaluateStudentClearance(
  state: Record<string, any>,
  user: Record<string, any>
): Promise<StudentClearanceEvaluation> {
  let evaluationState = state;
  let student: Record<string, any> | undefined;
  let application: Record<string, any> | undefined;
  let formContext: StudentClearanceEvaluation['formContext'];
  let relationalClearanceRecord: Record<string, any> | null = null;

  if (db.getDatabaseAdapter() === 'postgres') {
    const context = await postgresClearanceRepository.findContextByUserId(String(user.id || ''));
    if (!context) {
      throw new ClearanceError('Student profile not found.', 'CLEARANCE_STUDENT_NOT_FOUND', 404);
    }
    student = context.student as Record<string, any>;
    application = (context.application || {}) as Record<string, any>;
    relationalClearanceRecord = context.clearanceRecord as Record<string, any> | null;
    formContext = {
      user: context.user as Record<string, any>,
      programme: context.programme as Record<string, any>,
      department: context.department as Record<string, any>,
      settings: context.settings,
    };
    evaluationState = {
      ...state,
      studentClearances: context.clearanceRecord ? [context.clearanceRecord] : [],
      feeStatusCorrections: context.latestFeeStatusCorrection ? [context.latestFeeStatusCorrection] : [],
    };
  } else {
    student = (state.students || []).find((item: any) => String(item.userId) === String(user.id));
    application = (state.applications || []).find((item: any) => String(item.userId) === String(user.id));
  }

  if (!student) {
    throw new ClearanceError('Student profile not found.', 'CLEARANCE_STUDENT_NOT_FOUND', 404);
  }
  if (!application || String(application.status || '').toUpperCase() !== 'ACCEPTED' ||
      String(application.admissionDecisionStatus || '').toUpperCase() !== 'ADMITTED') {
    return {
      status: 'NOT_ACCEPTED', eligible: false, clearanceStatus: 'NOT_STARTED',
      message: 'This account is not linked to an accepted admission.',
      student, application: application || {}, acceptanceFee: null, payment: null,
      paymentStatus: 'PAYMENT_REQUIRED', clearanceRecord: null, formContext,
    };
  }

  try {
    requireText(student.matricNumber, 'Matriculation number');
    requireText(student.programmeId, 'Programme');
    requireText(student.departmentId, 'Department');
    requireText(student.level, 'Qualification level');
    requireText(student.sessionAdmitted, 'Admission session');
  } catch (error) {
    if (error instanceof ClearanceError) {
      return {
        status: 'INCOMPLETE_STUDENT', eligible: false, clearanceStatus: 'NOT_STARTED',
        message: error.message, student, application, acceptanceFee: null, payment: null,
        paymentStatus: 'PAYMENT_REQUIRED', clearanceRecord: null, formContext,
      };
    }
    throw error;
  }

  let resolution: AcceptanceFeeResolution;
  try {
    resolution = await resolveAcceptanceFeeForStudent(evaluationState, student);
  } catch (error) {
    if (error instanceof ClearanceError) {
      return {
        status: 'CONFIGURATION_ERROR', eligible: false, clearanceStatus: 'NOT_STARTED',
        message: error.message, student, application, acceptanceFee: null, payment: null,
        paymentStatus: 'PAYMENT_REQUIRED', clearanceRecord: null, formContext,
      };
    }
    throw error;
  }

  const record = db.getDatabaseAdapter() === 'postgres'
    ? relationalClearanceRecord
    : (evaluationState.studentClearances || []).find((item: any) => String(item.studentId) === String(student!.id));
  if (record && text(record.status).toUpperCase() === 'REVOKED') {
    return {
      status: 'PAYMENT_UNVERIFIED', eligible: false, clearanceStatus: 'REVOKED',
      message: 'This clearance has been revoked.', student, application,
      acceptanceFee: resolution, payment: null, paymentStatus: 'PAYMENT_UNVERIFIED',
      clearanceRecord: record, formContext,
    };
  }

  const paid = resolution.obligationBalance <= 0.001 &&
    resolution.obligationStatus === 'PAID' &&
    resolution.obligationAmountPaid >= resolution.amount - 0.001;
  const payment = await findVerifiedPayment(evaluationState, student, resolution);
  if (!paid || !payment) {
    return {
      status: paid ? 'PAYMENT_UNVERIFIED' : 'PAYMENT_REQUIRED',
      eligible: false, clearanceStatus: 'PAYMENT_REQUIRED',
      message: paid
        ? 'The acceptance-fee obligation is settled but server-verified payment evidence is unavailable.'
        : 'The acceptance fee is not fully paid and server-verified.',
      student, application, acceptanceFee: resolution, payment,
      paymentStatus: paid ? 'PAYMENT_UNVERIFIED' : 'PAYMENT_REQUIRED',
      clearanceRecord: record || null, formContext,
    };
  }

  return {
    status: 'ELIGIBLE', eligible: true,
    clearanceStatus: record ? (text(record.status).toUpperCase() === 'ISSUED' ? 'ISSUED' : 'ELIGIBLE') : 'ELIGIBLE',
    message: 'The student is eligible for post-admission clearance.',
    student, application, acceptanceFee: resolution, payment,
    paymentStatus: 'PAID_AND_VERIFIED', clearanceRecord: record || null, formContext,
  };
}

export function getOrCreateClearanceRecord(
  state: Record<string, any>,
  student: Record<string, any>,
  status: ClearanceStatus
): Record<string, any> {
  if (!Array.isArray(state.studentClearances)) state.studentClearances = [];
  let record = state.studentClearances.find(
    (item: any) => String(item.studentId) === String(student.id)
  );
  if (record && text(record.status).toUpperCase() === 'REVOKED') {
    throw new ClearanceError(
      'This clearance has been revoked.',
      'CLEARANCE_REVOKED',
      409
    );
  }
  if (!record) {
    const now = new Date().toISOString();
    record = {
      id: `clr-${crypto.randomUUID()}`,
      studentId: String(student.id),
      status,
      clearanceReference: `CLR/EDOCASTI/${new Date().getUTCFullYear()}/${crypto
        .randomBytes(4)
        .toString('hex')
        .toUpperCase()}`,
      createdAt: now,
      updatedAt: now,
    };
    state.studentClearances.unshift(record);
  } else {
    const currentStatus = text(record.status).toUpperCase();
    if (currentStatus !== 'ISSUED' && !(currentStatus === 'ELIGIBLE' && status === 'PAYMENT_REQUIRED')) {
      record.status = status;
    }
    record.updatedAt = new Date().toISOString();
  }
  return record;
}

export function buildClearanceFormData(
  state: Record<string, any>,
  evaluation: StudentClearanceEvaluation,
  clearanceRecord: Record<string, any>
): ClearanceFormData {
  if (!evaluation.eligible || !evaluation.acceptanceFee || !evaluation.payment) {
    throw new ClearanceError(
      'The student is not eligible for the clearance form.',
      'CLEARANCE_NOT_ELIGIBLE',
      409
    );
  }
  const student = evaluation.student;
  const application = evaluation.application;
  const user = evaluation.formContext?.user || (state.users || []).find(
    (item: any) => String(item.id) === String(student.userId)
  );
  const programme = evaluation.formContext?.programme || (state.programmes || []).find(
    (item: any) => String(item.id) === String(student.programmeId)
  );
  const department = evaluation.formContext?.department || (state.departments || []).find(
    (item: any) => String(item.id) === String(student.departmentId)
  );
  const fullName = requireText(
    user?.fullName || student.fullName,
    'Student full name'
  );
  const matriculationNumber = requireText(
    student.matricNumber,
    'Matriculation number'
  );
  const programmeName = requireText(
    programme?.name || student.programmeName,
    'Programme'
  );
  const departmentName = requireText(
    department?.name || student.departmentName,
    'Department'
  );
  const qualificationLevel = requireText(
    programme?.qualification || programme?.certificationLevel || student.level,
    'Qualification level'
  );
  const admissionSession = requireText(
    application.session || student.sessionAdmitted,
    'Admission session'
  );
  const currentAcademicSession = requireText(
    evaluation.formContext?.settings.currentSession || state.settings?.currentSession,
    'Current academic session'
  );
  const currentSemester = requireText(
    evaluation.formContext?.settings.currentSemester || state.settings?.currentSemester,
    'Current semester'
  );
  const clearanceReference = requireText(
    clearanceRecord.clearanceReference,
    'Clearance reference'
  );
  const clearanceDate = text(clearanceRecord.eligibleAt) || new Date().toISOString();
  const documentReference =
    text(clearanceRecord.documentReference) ||
    `ELIG/EDOCASTI/${new Date().getUTCFullYear()}/${crypto
      .randomBytes(4)
      .toString('hex')
      .toUpperCase()}`;

  return {
    studentId: String(student.id),
    fullName,
    matriculationNumber,
    applicationNumber: text(application.applicationNumber) || null,
    programmeName,
    departmentName,
    qualificationLevel,
    admissionSession,
    currentAcademicSession,
    currentSemester,
    admissionStatus: text(application.status) || 'ACCEPTED',
    photoUrl:
      text(student.photoUrl) ||
      text(user?.photoUrl) ||
      text(application.photoUrl),
    acceptanceFee: {
      name: evaluation.acceptanceFee.feeName,
      amount: evaluation.acceptanceFee.amount,
      paymentStatus: 'PAID_AND_VERIFIED',
      verificationStatus: 'SERVER_VERIFIED',
      paymentReference: evaluation.payment.reference,
    },
    clearanceReference,
    clearanceDate,
    eligibilityStatus: 'ELIGIBLE',
    registryInstructions:
      'This form confirms acceptance-fee payment and eligibility for post-admission clearance. Registry document review remains separate.',
    documentReference,
  };
}
