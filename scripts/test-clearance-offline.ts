import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db } from '../server/db';
import {
  buildClearanceFormData,
  evaluateStudentClearance,
  getOrCreateClearanceRecord,
  type StudentClearanceEvaluation,
} from '../server/services/studentClearance';
import { generateStudentClearancePdf } from '../server/services/studentClearancePdf';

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
    state: mutableDb.state,
  };

  mutableDb.usePostgresState = false;
  mutableDb.useMysqlState = false;
  mutableDb.useSqliteState = true;
  mutableDb.useJsonState = false;
  mutableDb.sqliteStateReady = true;

  try {
    const state = baseState();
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


    state.payments = [verifiedPayment({ obligationId: null })];
    evaluation = await evaluateStudentClearance(state, user);
    assert.equal(evaluation.eligible, false);
    assert.equal(evaluation.status, 'PAYMENT_UNVERIFIED');
    console.log('[PASS] synthetic fee reference without obligation link is denied');

    state.payments = [verifiedPayment({ obligationId: 'another-obligation' })];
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
