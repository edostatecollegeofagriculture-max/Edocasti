import assert from 'node:assert/strict';
import { evaluateFinanceMutationGuard } from '../server/financeMutationGuard';

const emptyState = { invoices: [], payments: [] };

function check(
  method: string,
  path: string,
  body: unknown = {},
  state: { invoices?: Array<Record<string, any>>; payments?: Array<Record<string, any>> } = emptyState
) {
  return evaluateFinanceMutationGuard(method, path, body, state);
}

// Express routes are case-insensitive and non-strict; guards must normalize paths.
assert.equal(check('POST', '/API/V1/FINANCE/INVOICES/', { studentId: 's1', title: 'Tuition', amount: 100, status: 'PAID' })?.code, 'INVOICE_SETTLEMENT_FIELDS_SERVER_CONTROLLED');
assert.equal(check('DELETE', '/API/V1/FINANCE/PAYMENTS/pay-1/'), null);

// A new invoice cannot be created with a client-supplied paid status or balance.
assert.equal(
  check('POST', '/api/v1/finance/invoices', { studentId: 's1', title: 'Tuition', amount: 100, status: 'PAID' })?.code,
  'INVOICE_SETTLEMENT_FIELDS_SERVER_CONTROLLED'
);
assert.equal(
  check('POST', '/api/v1/finance/invoices', { studentId: 's1', title: 'Tuition', amount: 100, amountPaid: 100 })?.code,
  'INVOICE_SETTLEMENT_FIELDS_SERVER_CONTROLLED'
);
assert.equal(
  check('POST', '/api/v1/finance/invoices', { studentId: 's1', title: 'Tuition', amount: 100 }),
  null
);

// Invoice amounts and identity are validated by the backend.
for (const amount of [-1, 0, 1.234, 'NaN']) {
  assert.equal(
    check('POST', '/api/v1/finance/invoices', { studentId: 's1', title: 'Tuition', amount })?.code,
    'INVOICE_DATA_INVALID'
  );
}
assert.equal(
  check('POST', '/api/v1/finance/invoices', { studentId: 's1', title: 'Tuition', amount: '100.50' }),
  null
);
assert.equal(
  check('PUT', '/api/v1/finance/invoices/inv-1', { amount: -5 })?.code,
  'INVOICE_AMOUNT_INVALID'
);

// An invoice update cannot forge settlement or provider confirmation fields.
for (const field of ['status', 'amountPaid', 'paidAt', 'paymentReference', 'providerReference']) {
  assert.equal(
    check('PUT', '/API/V1/FINANCE/INVOICES/inv-1/', { [field]: field === 'status' ? 'PAID' : 'forged' })?.code,
    'INVOICE_SETTLEMENT_FIELDS_SERVER_CONTROLLED',
    field
  );
}

// A verified payment locks the invoice's amount and ownership/session identity.
const paidState = {
  invoices: [{ id: 'inv-1', studentId: 's1', amount: 100, session: '2026/2027' }],
  payments: [{ id: 'pay-1', invoiceId: 'inv-1', status: 'VERIFIED', amount: 100 }],
};
for (const field of ['amount', 'studentId', 'session']) {
  assert.equal(
    check('PUT', '/api/v1/finance/invoices/inv-1', { [field]: field === 'amount' ? 200 : 'changed' }, paidState)?.code,
    'INVOICE_WITH_PAYMENT_HISTORY_LOCKED',
    field
  );
}

// A pending payment attempt also freezes invoice identity to preserve the original transaction context.
assert.equal(
  check('PUT', '/api/v1/finance/invoices/inv-pending', { amount: 150 }, {
    invoices: [{ id: 'inv-pending', studentId: 's1', amount: 100 }],
    payments: [{ id: 'pay-pending', invoiceId: 'inv-pending', status: 'PENDING', amount: 100 }],
  })?.code,
  'INVOICE_WITH_PAYMENT_HISTORY_LOCKED'
);

// Payment history is immutable; invoice deletion is blocked whenever payment history exists.
assert.equal(
  check('DELETE', '/api/v1/finance/payments/pay-1', {}, {
    invoices: [],
    payments: [{ id: 'pay-1', status: 'VERIFIED', providerTransactionId: 'provider-tx-1' }],
  })?.code,
  'PAYMENT_HISTORY_IMMUTABLE'
);
assert.equal(
  check('DELETE', '/api/v1/finance/payments/missing', {}, { invoices: [], payments: [] }),
  null
);
assert.equal(
  check('DELETE', '/api/v1/finance/invoices/inv-1', {}, paidState)?.code,
  'INVOICE_HAS_PAYMENT_HISTORY'
);

// An unpaid invoice with no payment history can still be deleted through the authorized route.
assert.equal(
  check('DELETE', '/api/v1/finance/invoices/inv-2', {}, { invoices: [{ id: 'inv-2' }], payments: [] }),
  null
);

// Non-finance paths are outside this guard.
assert.equal(check('PUT', '/api/v1/settings', { status: 'anything' }), null);

process.stdout.write('Finance mutation integrity tests passed.\n');
