import assert from 'node:assert/strict';
import { applyVerifiedPaymentToLedger } from '../server/services/paymentSettlement';
import { buildStudentFeeSummary } from '../server/services/studentFinance';

function fixture(amount = 100, paymentAmount = 100) {
  const student = { id: 'student-1', userId: 'user-1', acceptanceFeePaid: false };
  const invoice = { id: 'invoice-1', studentId: student.id, amount, amountPaid: 0, status: 'UNPAID' };
  const payment = {
    id: 'payment-1',
    reference: 'EDOCASTI-PSK-1-test',
    provider: 'Paystack',
    providerTransactionId: null,
    studentId: student.id,
    invoiceId: invoice.id,
    feeItemId: 'invoice-invoice-1',
    amount: paymentAmount,
    amountKobo: Math.round(paymentAmount * 100),
    status: 'PENDING',
  };
  const state: Record<string, any> = { students: [student], invoices: [invoice], payments: [payment], applications: [], studentFeeObligations: [] };
  const feeItem = { id: payment.feeItemId, sourceType: 'INVOICE', sourceId: invoice.id, balanceRemaining: amount };
  return { state, student, invoice, payment, feeItem };
}

const verified = { id: 123456, reference: 'EDOCASTI-PSK-1-test', gateway_response: 'Successful' };
const now = '2026-12-15T12:00:00Z';

{
  const f = fixture(100, 100);
  const result = applyVerifiedPaymentToLedger({
    ...f, transaction: verified, verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, true);
  assert.equal(f.payment.status, 'VERIFIED');
  assert.equal(f.invoice.amountPaid, 100);
  assert.equal(f.invoice.status, 'PAID');
  assert.ok(f.payment.receiptNumber.startsWith('EDOCASTI-RCP-'));
}

{
  const f = fixture(100, 30);
  f.feeItem.balanceRemaining = 100;
  const result = applyVerifiedPaymentToLedger({
    ...f, transaction: verified, verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, true);
  assert.equal(f.invoice.amountPaid, 30);
  assert.equal(f.invoice.status, 'PARTIAL');
}

{
  const f = fixture(100, 30);
  f.state.payments.push({
    id: 'payment-other', provider: 'Paystack', providerTransactionId: '123456',
    status: 'VERIFIED', amount: 30, studentId: 'student-2',
  });
  const before = JSON.stringify(f.state);
  const result = applyVerifiedPaymentToLedger({
    ...f, transaction: verified, verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /already been credited/i);
  assert.equal(JSON.stringify(f.state), before, 'Rejected duplicate transactions must not mutate financial state.');
}

{
  const student = { id: 'student-2', userId: 'user-2' };
  const obligation = {
    id: 'obligation-1', studentId: student.id, amountDue: 100, amountPaid: 20,
    balance: 80, status: 'PARTIALLY_PAID',
  };
  const payment = {
    id: 'payment-2', reference: 'EDOCASTI-PSK-2-test', provider: 'Paystack',
    studentId: student.id, feeItemId: 'obligation-obligation-1', amount: 30,
    amountKobo: 3000, status: 'PENDING',
  };
  const state: Record<string, any> = { students: [student], invoices: [], payments: [payment], applications: [], studentFeeObligations: [obligation] };
  const feeItem = { id: payment.feeItemId, sourceType: 'OBLIGATION', sourceId: obligation.id, amountPaid: 20, amountDue: 100, balanceRemaining: 80 };
  const result = applyVerifiedPaymentToLedger({
    state, payment, student, feeItem, invoice: null,
    transaction: { ...verified, reference: payment.reference },
    verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, true);
  assert.equal(obligation.amountPaid, 50);
  assert.equal(obligation.balance, 50);
  assert.equal(obligation.status, 'PARTIALLY_PAID');
}

{
  const student = { id: 'student-3', userId: 'user-3', acceptanceFeePaid: false };
  const payment = {
    id: 'payment-3', reference: 'EDOCASTI-PSK-3-test', provider: 'Paystack',
    studentId: student.id, feeItemId: 'acceptance-student-3', amount: 15000,
    amountKobo: 1500000, status: 'PENDING', channel: 'Paystack',
  };
  const state: Record<string, any> = { students: [student], invoices: [], payments: [payment], applications: [], studentFeeObligations: [] };
  const feeItem = { id: payment.feeItemId, sourceType: 'ACCEPTANCE', sourceId: student.id, amountDue: 15000, amountPaid: 0, amountWaived: 0, balanceRemaining: 15000 };
  const result = applyVerifiedPaymentToLedger({
    state, payment, student, feeItem, invoice: null,
    transaction: { ...verified, reference: payment.reference },
    verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, true);
  assert.equal(student.acceptanceFeePaid, true);
  assert.equal(student.acceptancePaymentRef, payment.reference);
  assert.equal(student.acceptanceFeeAmount, 15000);
}

{
  const f = fixture(100, 101);
  const before = JSON.stringify(f.state);
  const result = applyVerifiedPaymentToLedger({
    ...f, transaction: verified, verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(f.state), before, 'Overpayments must be rejected without mutation.');
}

{
  const student = { id: 'student-4', userId: 'user-4', acceptanceFeePaid: false };
  const invoice = { id: 'acceptance-invoice', studentId: student.id, amount: 15000, amountPaid: 5000, status: 'PARTIAL', title: 'Admission Acceptance Fee' };
  const payment = {
    id: 'payment-4', reference: 'EDOCASTI-PSK-4-test', provider: 'Paystack',
    studentId: student.id, invoiceId: invoice.id, feeItemId: 'acceptance-student-4',
    amount: 10000, amountKobo: 1000000, status: 'PENDING',
  };
  const state: Record<string, any> = { students: [student], invoices: [invoice], payments: [payment], applications: [], studentFeeObligations: [] };
  const feeItem = { id: payment.feeItemId, sourceType: 'ACCEPTANCE', sourceId: student.id, amountDue: 15000, amountPaid: 5000, amountWaived: 0, balanceRemaining: 10000 };
  const result = applyVerifiedPaymentToLedger({
    state, payment, student, feeItem, invoice,
    transaction: { ...verified, reference: payment.reference },
    verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, true);
  assert.equal(invoice.amountPaid, 15000);
  assert.equal(invoice.status, 'PAID');
  assert.equal(student.acceptanceFeePaid, true, 'A partially paid acceptance invoice must unlock only after its final verified balance is settled.');
}

{
  const student = { id: 'student-6', userId: 'user-6', acceptanceFeePaid: false };
  const invoice = { id: 'consolidated-acceptance', studentId: student.id, amount: 60000, amountPaid: 50000, status: 'PARTIAL', title: 'Consolidated Session Fees' };
  const payment = {
    id: 'payment-6', reference: 'EDOCASTI-PSK-6-test', provider: 'Paystack',
    studentId: student.id, invoiceId: invoice.id, feeItemId: 'acceptance-student-6',
    amount: 5000, amountKobo: 500000, status: 'PENDING',
  };
  const state: Record<string, any> = { students: [student], invoices: [invoice], payments: [payment], applications: [], studentFeeObligations: [] };
  const feeItem = { id: payment.feeItemId, sourceType: 'ACCEPTANCE', sourceId: student.id, amountDue: 15000, amountPaid: 5000, amountWaived: 0, balanceRemaining: 10000 };
  const result = applyVerifiedPaymentToLedger({
    state, payment, student, feeItem, invoice,
    transaction: { ...verified, reference: payment.reference },
    verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
    consolidatedInvoice: true,
  });
  assert.equal(result.ok, true);
  assert.equal(student.acceptanceFeePaid, false, 'A consolidated invoice payment must not use unrelated invoice credit to unlock the acceptance fee.');
}

{
  const student = { id: 'student-5', userId: 'user-5', acceptanceFeePaid: false };
  const payment = {
    id: 'payment-5', reference: 'EDOCASTI-PSK-5-test', provider: 'Paystack',
    studentId: student.id, feeItemId: 'acceptance-student-5', amount: 5000,
    amountKobo: 500000, status: 'PENDING',
  };
  const state: Record<string, any> = { students: [student], invoices: [], payments: [payment], applications: [], studentFeeObligations: [] };
  const feeItem = { id: payment.feeItemId, sourceType: 'ACCEPTANCE', sourceId: student.id, amountDue: 15000, amountPaid: 0, amountWaived: 0, balanceRemaining: 15000 };
  const result = applyVerifiedPaymentToLedger({
    state, payment, student, feeItem, invoice: null,
    transaction: { ...verified, reference: payment.reference },
    verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, true);
  assert.equal(student.acceptanceFeePaid, false, 'A partial acceptance-fee payment must not unlock the Student Portal.');
}

{
  const student = { id: 'student-reset', userId: 'user-reset' };
  const obligation = {
    id: 'obligation-reset', studentId: student.id, amountDue: 100,
    amountPaid: 0, balance: 100, status: 'UNPAID',
  };
  const oldVerifiedPayment = {
    id: 'historical-payment', reference: 'OLD-REF', provider: 'Paystack',
    studentId: student.id, feeItemId: 'obligation-obligation-reset',
    amount: 100, status: 'VERIFIED', verifiedAt: '2026-12-10T10:00:00Z',
  };
  const payment = {
    id: 'new-payment', reference: 'NEW-REF', provider: 'Paystack',
    studentId: student.id, feeItemId: 'obligation-obligation-reset',
    amount: 40, amountKobo: 4000, status: 'PENDING',
  };
  const state: Record<string, any> = {
    students: [student], invoices: [], payments: [payment, oldVerifiedPayment],
    applications: [], studentFeeObligations: [obligation],
  };
  const feeItem = {
    id: payment.feeItemId, sourceType: 'OBLIGATION', sourceId: obligation.id,
    amountDue: 100, amountPaid: 0, amountWaived: 0, balanceRemaining: 100,
  };
  const result = applyVerifiedPaymentToLedger({
    state, payment, student, feeItem, invoice: null,
    transaction: { ...verified, reference: payment.reference },
    verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, true, 'a genuine payment after a reset must settle against the reopened balance');
  assert.equal(obligation.amountPaid, 40);
  assert.equal(obligation.balance, 60);
  assert.equal(oldVerifiedPayment.status, 'VERIFIED', 'historical payment evidence must remain unchanged');
  assert.equal(state.payments.length, 2, 'reset and settlement must not delete historical payments');
}

{
  const f = fixture(100, 100);
  f.payment.status = 'ABANDONED';
  const before = JSON.stringify(f.state);
  const result = applyVerifiedPaymentToLedger({
    ...f, transaction: verified, verifiedAt: now, verifiedBy: 'Paystack server-to-server verification',
  });
  assert.equal(result.ok, false, 'an abandoned checkout must never settle');
  assert.match(result.message, /no longer eligible/i);
  assert.equal(JSON.stringify(f.state), before, 'abandoned attempts must be rejected without mutation');
}

{
  const student = {
    id: 'student-legacy-invoice',
    userId: 'user-legacy-invoice',
    programmeId: 'programme-1',
    level: 'ND I',
    progressionSession: '2026/2027',
  };
  const invoice = {
    id: 'legacy-paid-invoice',
    studentId: student.id,
    title: 'Transcript Processing Fee',
    amount: 100,
    amountPaid: 100,
    status: 'PAID',
    session: '2026/2027',
  };
  const state: Record<string, any> = {
    settings: { currentSession: '2026/2027', acceptanceFee: 15000 },
    feeSchedules: [],
    students: [student],
    invoices: [invoice],
    payments: [],
    studentFeeObligations: [],
    studentPaymentAllocations: [],
    feeWaivers: [],
    feeStatusCorrections: [],
  };
  let summary = buildStudentFeeSummary(state, student);
  let item = summary.items.find((entry) => entry.invoiceId === invoice.id);
  assert.ok(item);
  assert.equal(item.amountPaid, 0, 'a legacy PAID label and amountPaid value without evidence must not count as payment');
  assert.equal(item.balanceRemaining, 100);
  assert.equal(invoice.status, 'UNPAID', 'reconciliation must correct stale client-controlled invoice status');

  state.payments.push({
    id: 'unconfirmed-payment',
    reference: 'UNCONFIRMED-REF',
    provider: 'Paystack',
    studentId: student.id,
    invoiceId: invoice.id,
    amount: 100,
    status: 'VERIFIED',
    verifiedAt: now,
  });
  summary = buildStudentFeeSummary(state, student);
  item = summary.items.find((entry) => entry.invoiceId === invoice.id);
  assert.ok(item);
  assert.equal(item.amountPaid, 0, 'a VERIFIED label without a provider transaction ID is not sufficient');

  state.payments[0].providerTransactionId = 'provider-transaction-100';
  summary = buildStudentFeeSummary(state, student);
  item = summary.items.find((entry) => entry.invoiceId === invoice.id);
  assert.ok(item);
  assert.equal(item.amountPaid, 100, 'provider-verified payment evidence must settle the invoice');
  assert.equal(item.balanceRemaining, 0);
}

process.stdout.write('Payment settlement tests passed: full/partial invoice settlement, duplicate transaction rejection, obligation allocation, post-reset settlement, abandoned-attempt rejection, acceptance-fee gating and overpayment protection.\n');
