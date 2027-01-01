import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';


const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edocasti-payment-guard-'));
process.env.NODE_ENV = 'test';
process.env.EDOCASTI_DATABASE_ADAPTER = 'json';
process.env.EDOCASTI_DATA_FILE = path.join(tempDir, 'isolated-test-state.json');

try {
  const fixturePath = path.join(tempDir, 'isolated-test-state.json');
  fs.writeFileSync(fixturePath, '{}', 'utf8');
  process.env.EDOCASTI_DATA_FILE = fixturePath;

  const [{ settleStudentAcceptanceFeeMock }, finance] = await Promise.all([
    import('../server/services/acceptanceFee'),
    import('../server/services/studentFinance')
  ]);
  const state = {
    invoices: [{ id: 'inv-1', studentId: 'student-1', amount: 100, amountPaid: 0, status: 'UNPAID' }],
    payments: [],
    students: [{ id: 'student-1', acceptanceFeePaid: false }],
  };
  const student = state.students[0];
  const before = JSON.stringify(state);

  function assertUnavailable(operation: () => unknown) {
    let caught: any;
    try {
      operation();
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, 'Payment settlement must throw while no verified provider is configured.');
    assert.equal(caught.statusCode, 503);
    assert.equal(caught.code, 'PAYMENT_PROVIDER_NOT_CONFIGURED');
  }

  assertUnavailable(() => settleStudentAcceptanceFeeMock(state, student));
  assertUnavailable(() => finance.payIndividualFeeItem(state, student, 'fee-1', 'Remita', 'Test Student'));
  assertUnavailable(() => finance.payConsolidatedOutstanding(state, student, true, 'Remita', 'Test Student'));
  assert.equal(JSON.stringify(state), before, 'Unavailable payment services must not mutate invoices, payments or student access flags.');

  const ledgerStudent = {
    id: 'student-legacy-invoice',
    userId: 'user-legacy-invoice',
    programmeId: 'programme-1',
    level: 'ND I',
    progressionSession: '2026/2027',
  };
  const legacyInvoice = {
    id: 'legacy-paid-invoice',
    studentId: ledgerStudent.id,
    title: 'Transcript Processing Fee',
    amount: 100,
    amountPaid: 100,
    status: 'PAID',
    session: '2026/2027',
  };
  const ledgerState: Record<string, any> = {
    settings: { currentSession: '2026/2027', acceptanceFee: 15000 },
    feeSchedules: [],
    students: [ledgerStudent],
    invoices: [legacyInvoice],
    payments: [],
    studentFeeObligations: [],
    studentPaymentAllocations: [],
    feeWaivers: [],
    feeStatusCorrections: [],
  };
  let summary = finance.buildStudentFeeSummary(ledgerState, ledgerStudent);
  let item = summary.items.find((entry: any) => entry.invoiceId === legacyInvoice.id);
  assert.ok(item);
  assert.equal(item.amountPaid, 0, 'a legacy PAID label and amountPaid value without evidence must not count as payment');
  assert.equal(item.balanceRemaining, 100);
  assert.equal(legacyInvoice.status, 'UNPAID', 'reconciliation must correct stale client-controlled invoice status');

  ledgerState.payments.push({
    id: 'unconfirmed-payment',
    reference: 'UNCONFIRMED-REF',
    provider: 'Paystack',
    studentId: ledgerStudent.id,
    invoiceId: legacyInvoice.id,
    amount: 100,
    status: 'VERIFIED',
    verifiedAt: new Date().toISOString(),
  });
  summary = finance.buildStudentFeeSummary(ledgerState, ledgerStudent);
  item = summary.items.find((entry: any) => entry.invoiceId === legacyInvoice.id);
  assert.ok(item);
  assert.equal(item.amountPaid, 0, 'a VERIFIED label without a provider transaction ID is not sufficient');

  ledgerState.payments[0].providerTransactionId = 'provider-transaction-100';
  summary = finance.buildStudentFeeSummary(ledgerState, ledgerStudent);
  item = summary.items.find((entry: any) => entry.invoiceId === legacyInvoice.id);
  assert.ok(item);
  assert.equal(item.amountPaid, 100, 'provider-verified payment evidence must settle the invoice');
  assert.equal(item.balanceRemaining, 0);

  const apiSource = fs.readFileSync(new URL('../server/routes/api.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const acceptanceRouteStart = apiSource.indexOf("apiRouter.post(\n  '/admissions/:appId/pay-acceptance'");
  const acceptanceRouteEnd = apiSource.indexOf("apiRouter.post('/admissions/:appId/accept-offer'", acceptanceRouteStart);
  assert.ok(acceptanceRouteStart >= 0 && acceptanceRouteEnd > acceptanceRouteStart, 'Acceptance-fee route must remain present and bounded.');
  const acceptanceRouteSource = apiSource.slice(acceptanceRouteStart, acceptanceRouteEnd);
  assert.match(acceptanceRouteSource, /paymentProviderUnavailable/, 'Applicant-entered references must not activate the acceptance fee.');
    assert.doesNotMatch(acceptanceRouteSource, /acceptanceFeePaid\s*=\s*true|migrateApplicantToStudent/, 'Unverified acceptance payments must not unlock student access.');

} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

process.stdout.write('Unconfigured payment-provider services fail closed without changing financial state.\n');
