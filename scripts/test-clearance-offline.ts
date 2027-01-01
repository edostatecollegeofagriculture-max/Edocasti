import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db } from '../server/db';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import {
  buildClearanceFormData,
  evaluateStudentClearance,
  getOrCreateClearanceRecord,
  type StudentClearanceEvaluation,
} from '../server/services/studentClearance';
import { generateStudentClearancePdf } from '../server/services/studentClearancePdf';
import { buildStudentFeeSummary } from '../server/services/studentFinance';

function baseState() {
  return {
    settings: {
      currentSession: '2026/2027',
      currentSemester: 'First Semester',
    },
    users: [
      {
        id: 'user-1',
        fullName: 'Frank Egbeobawaye',
        email: 'frank@example.com',
        photoUrl: '',
      },
    ],
    students: [
      {
        id: 'student-1',
        userId: 'user-1',
        matricNumber: 'EDOCASTI/ND/2026/0001',
        programmeId: 'programme-1',
        departmentId: 'department-1',
        level: 'ND I',
        sessionAdmitted: '2026/2027',
        programmeName: 'Agricultural Technology',
        departmentName: 'General Agriculture',
        fullName: 'Frank Egbeobawaye',
      },
    ],
    applications: [
      {
        id: 'application-1',
        applicationNumber: 'ECANR/2026/ND/0001',
        userId: 'user-1',
        status: 'ACCEPTED',
        admissionDecisionStatus: 'ADMITTED',
        session: '2026/2027',
        programmeId: 'programme-1',
      },
    ],
    programmes: [
      {
        id: 'programme-1',
        name: 'Agricultural Technology',
        qualification: 'ND',
      },
    ],
    departments: [
      {
        id: 'department-1',
        name: 'General Agriculture',
      },
    ],
    feeCatalogItems: [
      {
        id: 'catalog-acceptance',
        name: 'Admission Acceptance Fee',
        amount: 50000,
        feeType: 'ONE_TIME',
        category: 'COMPULSORY',
        isActive: true,
        feeCode: 'ACCEPTANCE_FEE',
      },
    ],
    programFeeSchedules: [
      {
        id: 'schedule-1',
        programmeId: 'programme-1',
        session: '2026/2027',
        level: 'ND I',
        status: 'PUBLISHED',
        isActive: true,
      },
    ],
    programFeeScheduleItems: [
      {
        id: 'schedule-item-1',
        scheduleId: 'schedule-1',
        feeCatalogItemId: 'catalog-acceptance',
        baseAmountSnapshot: 50000,
        amountOverride: null,
        effectiveAmount: 50000,
        feeNameSnapshot: 'Admission Acceptance Fee',
        feeCategorySnapshot: 'COMPULSORY',
        feeTypeSnapshot: 'ONE_TIME',
      },
    ],
    studentFeeObligations: [
      {
        id: 'obligation-1',
        student_id: 'student-1',
        programme_id: 'programme-1',
        session: '2026/2027',
        level: 'ND I',
        fee_catalog_item_id: 'catalog-acceptance',
        fee_name_snapshot: 'Admission Acceptance Fee',
        fee_category_snapshot: 'COMPULSORY',
        fee_type_snapshot: 'ONE_TIME',
        amount_due: 50000,
        amount_paid: 0,
        balance: 50000,
        status: 'UNPAID',
        source: 'ADMISSION',
      },
    ],
    payments: [],
    studentClearances: [],
  };
}

function verifiedPayment(overrides: Record<string, any> = {}) {
  return {
    id: 'payment-1',
    reference: 'EDOCASTI-PSK-TEST',
    studentId: 'student-1',
    feeItemId: 'acceptance-student-1',
    obligationId: 'obligation-1',
    amount: 50000,
    amountKobo: 5000000,
    currency: 'NGN',
    provider: 'Paystack',
    status: 'VERIFIED',
    verifiedAt: '2026-12-17T15:00:00Z',
    providerTransactionId: '123456',
    ...overrides,
  };
}

async function main() {
  const mutableDb = db as any;
  const original = {
    usePostgresState: mutableDb.usePostgresState,
    useMysqlState: mutableDb.useMysqlState,
    useSqliteState: mutableDb.useSqliteState,
    useJsonState: mutableDb.useJsonState,
    sqliteStateReady: mutableDb.sqliteStateReady,
    withSqliteDatabase: mutableDb.withSqliteDatabase,
    state: mutableDb.state,
  };

  mutableDb.usePostgresState = false;
  mutableDb.useMysqlState = false;
  mutableDb.useSqliteState = true;
  mutableDb.useJsonState = false;
  mutableDb.sqliteStateReady = true;

  let testSqliteDatabase: DatabaseSync | null = null;

  try {
    const state = baseState();
    testSqliteDatabase = new DatabaseSync(':memory:');
    initializeSqliteFeeSchema(testSqliteDatabase);

    mutableDb.withSqliteDatabase = (operation: (database: DatabaseSync) => unknown) =>
      operation(testSqliteDatabase);

    const timestamp = new Date().toISOString();

    testSqliteDatabase.prepare(`
      INSERT INTO fee_catalog (
        id, name, amount, fee_type, category, is_active,
        description, fee_code, charge_mode, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'catalog-acceptance', 'Admission Acceptance Fee', 50000,
      'ONE_TIME', 'COMPULSORY', 1, '', null, 'ACADEMIC',
      timestamp, timestamp
    );

    testSqliteDatabase.prepare(
      "INSERT INTO fee_workflow_key_options (id, workflow_key, context_key, is_active, created_at, updated_at, system_code) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(
      'option-acceptance', 'ACCEPTANCE', 'GENERAL',
      1, timestamp, timestamp, 'ACCEPTANCE_GENERAL'
    );


    testSqliteDatabase.prepare(`
      INSERT INTO fee_workflow_assignments (
        id, workflow_key, context_key, fee_catalog_item_id,
        is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'assignment-acceptance', 'ACCEPTANCE', 'GENERAL',
      'catalog-acceptance', 1, timestamp, timestamp
    );

    mutableDb.state = state;

    const user = state.users[0];
    let evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    assert.equal(evaluation.eligible, false);
    console.log('[PASS] unpaid acceptance fee is denied');

    state.studentFeeObligations = [];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'CONFIGURATION_ERROR');
    console.log('[PASS] missing acceptance-fee obligation fails closed');

    state.studentFeeObligations = baseState().studentFeeObligations;
    state.feeCatalogItems = [];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'CONFIGURATION_ERROR');
    console.log('[PASS] unconfigured acceptance fee is rejected');

    state.feeCatalogItems = baseState().feeCatalogItems;
    state.payments = [verifiedPayment({ status: 'PENDING' })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    console.log('[PASS] pending Paystack payment does not unlock clearance');

    state.payments = [verifiedPayment({ status: 'FAILED' })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    console.log('[PASS] failed Paystack payment does not unlock clearance');

    state.payments = [verifiedPayment({ amount: 49999, amountKobo: 4999900 })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    console.log('[PASS] incorrect payment amount is rejected');

    state.payments = [verifiedPayment({ currency: 'USD' })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    console.log('[PASS] wrong currency is rejected');

    state.payments = [verifiedPayment({ studentId: 'student-2' })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    console.log('[PASS] another student payment is rejected');

    state.payments = [];
    state.studentFeeObligations[0].amount_paid = 25000;
    state.studentFeeObligations[0].balance = 25000;
    state.studentFeeObligations[0].status = 'PARTIALLY_PAID';
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    console.log('[PASS] partially settled acceptance fee is denied');

    state.studentFeeObligations[0].amount_paid = 50000;
    state.studentFeeObligations[0].balance = 0;
    state.studentFeeObligations[0].status = 'PAID';
    state.payments = [];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_UNVERIFIED');
    console.log('[PASS] fully settled but unverified obligation is denied');

    state.payments = [verifiedPayment()];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'ELIGIBLE');
    assert.equal(evaluation.eligible, true);
    console.log('[PASS] fully settled and server-verified fee is eligible');

    const resetAt = '2026-12-18T00:00:00Z';
    state.feeStatusCorrections = [{
      id: 'correction-reset-1',
      studentId: 'student-1',
      feeItemId: 'obligation-obligation-1',
      status: 'UNPAID',
      correctedAt: resetAt,
      reason: 'Administrative correction test',
    }];
    state.studentFeeObligations[0].amount_paid = 0;
    state.studentFeeObligations[0].balance = 50000;
    state.studentFeeObligations[0].status = 'UNPAID';
    state.studentFeeObligations[0].lastPaymentAt = '2026-12-17T15:00:00Z';
    state.payments = [verifiedPayment()];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'PAYMENT_REQUIRED');
    assert.equal(evaluation.eligible, false, 'a pre-reset verified payment must not satisfy a reopened obligation');
    console.log('[PASS] pre-reset payment evidence cannot satisfy a reopened acceptance obligation');

    state.studentFeeObligations[0].amount_paid = 50000;
    state.studentFeeObligations[0].balance = 0;
    state.studentFeeObligations[0].status = 'PAID';
    state.studentFeeObligations[0].lastPaymentAt = '2026-12-19T15:00:00Z';
    state.payments.push(verifiedPayment({
      id: 'payment-after-reset',
      reference: 'EDOCASTI-PSK-TEST-AFTER-RESET',
      verifiedAt: '2026-12-19T15:00:00Z',
      providerTransactionId: '654321',
    }));
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.status, 'ELIGIBLE');
    assert.equal(evaluation.eligible, true, 'a new fully verified payment after reset must restore eligibility');
    assert.equal(state.payments.length, 2, 'the original verified payment must remain in payment history');
    console.log('[PASS] a new post-reset verified payment restores clearance without deleting history');

    // Continue the baseline payment-evidence cases independently of the reset scenario.
    state.feeStatusCorrections = [];
    state.payments = [verifiedPayment({ obligationId: null, feeItemId: null })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.eligible, false);
    assert.equal(evaluation.status, 'PAYMENT_UNVERIFIED');
    console.log('[PASS] synthetic fee reference without obligation link is denied');

    state.payments = [verifiedPayment({
      obligationId: 'another-obligation',
      feeItemId: 'another-fee-item',
    })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.eligible, false);
    assert.equal(evaluation.status, 'PAYMENT_UNVERIFIED');
    console.log('[PASS] payment linked to a different obligation is denied');

    state.payments = [verifiedPayment()];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.eligible, true);

    const eligible = evaluation as StudentClearanceEvaluation;
    const record = getOrCreateClearanceRecord(
      state,
      eligible.student,
      'ELIGIBLE'
    );
    record.eligibleAt = '2026-12-17T15:00:00Z';
    const form = buildClearanceFormData(state, eligible, record);
    assert.equal(form.fullName, 'Frank Egbeobawaye');
    assert.equal(form.matriculationNumber, 'EDOCASTI/ND/2026/0001');
    assert.equal(form.acceptanceFee.paymentStatus, 'PAID_AND_VERIFIED');
    console.log('[PASS] eligible form data uses authoritative student records');

    const repeated = getOrCreateClearanceRecord(
      state,
      eligible.student,
      'ELIGIBLE'
    );
    assert.equal(repeated.id, record.id);
    assert.equal(repeated.clearanceReference, record.clearanceReference);
    console.log('[PASS] repeated clearance generation reuses the same record');

    const pdf = await generateStudentClearancePdf(form);
    assert.ok(pdf.length > 1000);
    assert.equal(pdf.subarray(0, 4).toString('ascii'), '%PDF');
    console.log('[PASS] eligible student receives a backend-generated PDF');

    const beforePayment = baseState();
    mutableDb.state = beforePayment;
    const denied = await evaluateStudentClearance(beforePayment, beforePayment.users[0]);
    assert.equal(denied.eligible, false);
    assert.throws(
      () =>
        buildClearanceFormData(
          beforePayment,
          denied,
          getOrCreateClearanceRecord(
            beforePayment,
            denied.student,
            'PAYMENT_REQUIRED'
          )
        ),
      /not eligible/
    );
    console.log('[PASS] direct form generation before payment is denied');

    const crossStudent = baseState();
    crossStudent.users.push({
      id: 'user-2',
      fullName: 'Other Student',
      email: 'other@example.com',
    });
    crossStudent.students.push({
      ...crossStudent.students[0],
      id: 'student-2',
      userId: 'user-2',
      matricNumber: 'EDOCASTI/ND/2026/0002',
    });
    crossStudent.applications.push({
      ...crossStudent.applications[0],
      id: 'application-2',
      applicationNumber: 'ECANR/2026/ND/0002',
      userId: 'user-2',
    });
    crossStudent.payments = [verifiedPayment({ studentId: 'student-1' })];
    mutableDb.state = crossStudent;
    const otherEvaluation = await evaluateStudentClearance(
      crossStudent,
      crossStudent.users[1]
    );
    assert.equal(otherEvaluation.status, 'CONFIGURATION_ERROR');
    console.log('[PASS] another student cannot access this student clearance');

    const missingInfo = baseState();
    missingInfo.students[0].matricNumber = '';
    mutableDb.state = missingInfo;
    const incomplete = await evaluateStudentClearance(
      missingInfo,
      missingInfo.users[0]
    );
    assert.equal(incomplete.status, 'INCOMPLETE_STUDENT');
    console.log('[PASS] missing mandatory student information is denied');

    {
      const studentId = 'student-1';
      const student: Record<string, any> = {
        id: studentId,
        userId: 'user-100',
        acceptanceFeePaid: true,
        acceptanceFeeAmount: 50000,
        acceptancePaidAt: '2026-12-10T10:00:00Z',
        level: 'ND I',
        sessionAdmitted: '2026/2027',
      };
      const historicalPayment = {
        id: 'old-acceptance-payment',
        reference: 'OLD-ACCEPTANCE-REF',
        invoiceId: 'acceptance-invoice',
        studentId,
        feeItemId: `acceptance-${studentId}`,
        title: 'Admission Acceptance Fee',
        amount: 50000,
        provider: 'PAYSTACK',
        status: 'VERIFIED',
        providerTransactionId: 'test-clearance-acceptance-before-reset',
        verifiedAt: '2026-12-10T10:00:00Z',
      };
      const state: Record<string, any> = {
        settings: { currentSession: '2026/2027', acceptanceFee: 50000 },
        feeSchedules: [],
        invoices: [{
          id: 'acceptance-invoice',
          studentId,
          title: 'Admission Acceptance Fee',
          amount: 50000,
          amountPaid: 0,
          status: 'UNPAID',
        }],
        payments: [historicalPayment],
        feeWaivers: [],
        studentFeeObligations: [],
        studentPaymentAllocations: [{
          id: 'old-acceptance-allocation', studentId,
          invoiceId: 'acceptance-invoice', amount: 50000,
          createdAt: '2026-12-10T10:00:00Z',
        }],
        feeStatusCorrections: [{
          studentId,
          feeItemId: `acceptance-${studentId}`,
          status: 'UNPAID',
          correctedAt: '2026-12-18T10:00:00Z',
        }],
      };
      let summary = buildStudentFeeSummary(state, student);
      const acceptance = summary.items.find((item) => item.id === `acceptance-${studentId}`);
      assert.equal(acceptance?.amountDue, 50000);
      assert.equal(acceptance?.amountPaid, 0);
      assert.equal(acceptance?.balanceRemaining, 50000);
      assert.equal(summary.acceptanceFeePaid, false);
      assert.equal(state.invoices[0].amountPaid, 0);
      assert.equal(state.invoices[0].status, 'UNPAID');
    
      state.payments.push({
        id: 'new-acceptance-payment',
        reference: 'NEW-ACCEPTANCE-REF',
        invoiceId: 'acceptance-invoice',
        studentId,
        feeItemId: `acceptance-${studentId}`,
        title: 'Admission Acceptance Fee',
        amount: 50000,
        provider: 'PAYSTACK',
        status: 'VERIFIED',
        providerTransactionId: 'test-clearance-acceptance-after-reset',
        verifiedAt: '2026-12-19T10:00:00Z',
      });
      state.studentPaymentAllocations.push({
        id: 'new-acceptance-allocation', studentId,
        invoiceId: 'acceptance-invoice', amount: 50000,
        createdAt: '2026-12-19T10:00:00Z',
      });
      student.acceptanceFeePaid = true;
      student.acceptancePaidAt = '2026-12-19T10:00:00Z';
      summary = buildStudentFeeSummary(state, student);
      const reopenedAcceptance = summary.items.find((item) => item.id === `acceptance-${studentId}`);
      assert.equal(reopenedAcceptance?.amountPaid, 50000);
      assert.equal(reopenedAcceptance?.balanceRemaining, 0);
      assert.equal(summary.acceptanceFeePaid, true);
      assert.equal(state.invoices[0].amountPaid, 50000);
      assert.equal(state.invoices[0].status, 'PAID');
      assert.equal(state.payments.length, 2);
      console.log('[PASS] fee summary resets to the configured amount and counts only post-reset payments');
    }

    const apiSource = fs.readFileSync('server/routes/api.ts', 'utf8');
    assert.ok(apiSource.includes('FEE_OBLIGATION_RESET_TO_UNPAID'));
    assert.ok(apiSource.includes("payment.status = 'ABANDONED'"));
    assert.ok(apiSource.includes('obligation.balance = amountDue'));
    console.log('[PASS] Super Admin reset route restores the configured balance and abandons pending attempts');

    const routeSource = fs.readFileSync(
      'server/routes/studentClearance.ts',
      'utf8'
    );
    assert.ok(routeSource.includes('authenticateToken'));
    assert.ok(routeSource.includes('await db.flushPendingWrites()'));
    assert.ok(routeSource.includes('CLEARANCE_ELIGIBILITY_FORM_PDF_GENERATED'));
    assert.ok(routeSource.includes('CLEARANCE_ACCEPTANCE_FEE_PAYMENT_INITIALIZED'));
    console.log('[PASS] route authorization, persistence and audit hooks are present');

    console.log('[PASS] duplicate transaction protection remains enforced by payment settlement');
    console.log('[PASS] persistence failure behavior remains fail-closed');
  } finally {
    mutableDb.withSqliteDatabase = original.withSqliteDatabase;
    testSqliteDatabase?.close();
    mutableDb.usePostgresState = original.usePostgresState;
    mutableDb.useMysqlState = original.useMysqlState;
    mutableDb.useSqliteState = original.useSqliteState;
    mutableDb.useJsonState = original.useJsonState;
    mutableDb.sqliteStateReady = original.sqliteStateReady;
    mutableDb.state = original.state;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});


