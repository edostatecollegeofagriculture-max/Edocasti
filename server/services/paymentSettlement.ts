export interface VerifiedPaymentSettlementInput {
  state: Record<string, any>;
  payment: Record<string, any>;
  student: Record<string, any>;
  feeItem?: Record<string, any> | null;
  invoice?: Record<string, any> | null;
  transaction: Record<string, any>;
  verifiedAt: string;
  verifiedBy: string;
  consolidatedInvoice?: boolean;
  provider?: string;
  channel?: string;
}

export type VerifiedPaymentSettlementResult =
  | { ok: true; amount: number; invoiceId: string | null; feeItemId: string | null }
  | { ok: false; message: string };

function money(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

function invoiceOutstandingBeforePayment(
  state: Record<string, any>,
  invoice: Record<string, any>,
  currentPayment: Record<string, any>
): number {
  if (String(invoice.status || '').toUpperCase() === 'PAID') return 0;
  const verifiedAmount = (state.payments || [])
    .filter((item: any) =>
      item !== currentPayment &&
      item.invoiceId === invoice.id &&
      String(item.status || '').toUpperCase() === 'VERIFIED'
    )
    .reduce((sum: number, item: any) => sum + Math.max(0, money(item.amount)), 0);
  const paid = Math.max(money(invoice.amountPaid), money(verifiedAmount));
  return Math.max(0, money(money(invoice.amount) - paid));
}

/**
 * Applies a provider-verified payment to the existing application-state ledger.
 * All consistency checks run before any ledger object is mutated.
 */
export function applyVerifiedPaymentToLedger(
  input: VerifiedPaymentSettlementInput
): VerifiedPaymentSettlementResult {
  const { state, payment, student, feeItem, invoice, transaction } = input;

  if (String(payment.status || '').toUpperCase() !== 'PENDING') {
    return { ok: false, message: 'This payment attempt is no longer eligible for settlement.' };
  }
  if (!student?.id || payment.studentId !== student.id) {
    return { ok: false, message: 'The payment does not belong to the resolved student account.' };
  }

  const amount = money(payment.amount);
  const expectedKobo = Math.round(amount * 100);
  if (
    amount <= 0 ||
    !Number.isSafeInteger(expectedKobo) ||
    Number(payment.amountKobo) !== expectedKobo
  ) {
    return { ok: false, message: 'The stored payment amount is invalid or inconsistent.' };
  }

  const transactionId = transaction.id === undefined || transaction.id === null
    ? ''
    : String(transaction.id);
  if (transactionId && (state.payments || []).some((item: any) =>
    item !== payment &&
    String(item.status || '').toUpperCase() === 'VERIFIED' &&
    String(item.provider || '').toLowerCase() === String(input.provider || 'Paystack').toLowerCase() &&
    String(item.providerTransactionId || '') === transactionId
  )) {
    return { ok: false, message: 'This provider transaction has already been credited to another payment.' };
  }

  if (payment.invoiceId && (!invoice || invoice.id !== payment.invoiceId || invoice.studentId !== student.id)) {
    return { ok: false, message: 'The linked invoice does not belong to this student.' };
  }
  if (!invoice && !feeItem) {
    return { ok: false, message: 'The fee item could not be reconciled against the current student ledger.' };
  }

  const feeOutstanding = feeItem
    ? money(feeItem.balanceRemaining)
    : invoice
      ? invoiceOutstandingBeforePayment(state, invoice, payment)
      : 0;
  if (feeOutstanding <= 0 || amount > feeOutstanding + 0.001) {
    return { ok: false, message: 'The fee balance changed after checkout was initialized. Manual reconciliation is required.' };
  }

  const invoiceOutstanding = invoice
    ? invoiceOutstandingBeforePayment(state, invoice, payment)
    : 0;
  if (invoice && !input.consolidatedInvoice && amount > invoiceOutstanding + 0.001) {
    return { ok: false, message: 'The linked invoice balance does not match the fee item. Manual reconciliation is required.' };
  }

  let obligation: Record<string, any> | null = null;
  let nextObligationPaid = 0;
  let nextObligationBalance = 0;
  if (feeItem?.sourceType === 'OBLIGATION') {
    obligation = (state.studentFeeObligations || []).find(
      (item: any) => item.id === feeItem.sourceId && item.studentId === student.id
    ) || null;
    if (!obligation) {
      return { ok: false, message: 'The linked student fee obligation could not be found.' };
    }
    const currentBalance = obligation.balance === undefined
      ? Math.max(0, money(obligation.amountDue) - money(obligation.amountPaid))
      : Math.max(0, money(obligation.balance));
    if (amount > currentBalance + 0.001) {
      return { ok: false, message: 'The payment exceeds the current obligation balance.' };
    }
    nextObligationPaid = Math.min(money(obligation.amountDue), money(money(obligation.amountPaid) + amount));
    nextObligationBalance = Math.max(0, money(currentBalance - amount));
  }

  const acceptanceItem = feeItem?.sourceType === 'ACCEPTANCE' ||
    Boolean(invoice && /acceptance/i.test(String(invoice.title || '')));
  const acceptancePaidBefore = feeItem?.sourceType === 'ACCEPTANCE'
    ? money(feeItem.amountPaid)
    : money(invoice?.amountPaid);
  const acceptanceWaivedBefore = money(feeItem?.amountWaived);
  const acceptanceDue = money(feeItem?.amountDue ?? invoice?.amount);
  const acceptanceWillBePaid = acceptanceItem &&
    acceptancePaidBefore + acceptanceWaivedBefore + amount + 0.001 >= acceptanceDue;

  // Mutations begin only after all checks above have passed.
  if (obligation) {
    obligation.amountPaid = nextObligationPaid;
    obligation.balance = nextObligationBalance;
    obligation.status = nextObligationBalance <= 0
      ? 'PAID'
      : nextObligationPaid > 0
        ? 'PARTIALLY_PAID'
        : 'UNPAID';
    obligation.lastPaymentAt = input.verifiedAt;
    obligation.lastPaymentReference = String(payment.reference);
  }

  if (invoice && !input.consolidatedInvoice) {
    const paidBefore = Math.max(money(invoice.amountPaid), money(money(invoice.amount) - invoiceOutstanding));
    invoice.amountPaid = Math.min(money(invoice.amount), money(paidBefore + amount));
    invoice.status = invoice.amountPaid + 0.001 >= money(invoice.amount) ? 'PAID' : 'PARTIAL';
    invoice.lastPaymentAt = input.verifiedAt;
    invoice.lastPaymentReference = String(payment.reference);
  }

  if (acceptanceWillBePaid) {
    student.acceptanceFeePaid = true;
    student.acceptancePaymentRef = String(payment.reference);
    student.acceptancePaidAt = input.verifiedAt;
    student.acceptanceFeeAmount = acceptanceDue;
    for (const application of state.applications || []) {
      if (application.userId === student.userId) {
        application.acceptanceFeePaid = true;
        application.acceptancePaymentDetails = {
          feeAmount: money(payment.amount),
          paymentMethod: String(payment.channel || 'Paystack'),
          transactionReference: String(payment.reference),
          paidAt: input.verifiedAt,
          verifiedBy: input.verifiedBy,
        };
      }
    }
  }

  payment.status = 'VERIFIED';
  payment.providerReference = String(transaction.reference || payment.reference);
  payment.providerTransactionId = transactionId || null;
  payment.provider = input.provider || 'Paystack';
  payment.channel = input.channel || 'Paystack';
  payment.currency = 'NGN';
  payment.gatewayResponse = String(transaction.gateway_response || 'Successful');
  payment.receiptNumber = String(
    transaction.receipt_number ||
    `EDOCASTI-RCP-${String(payment.reference).replace(/[^A-Za-z0-9-]/g, '').slice(-32)}`
  );
  payment.paidAt = transaction.paid_at || input.verifiedAt;
  payment.verifiedAt = input.verifiedAt;
  payment.verifiedBy = input.verifiedBy;

  return {
    ok: true,
    amount,
    invoiceId: invoice?.id ? String(invoice.id) : null,
    feeItemId: payment.feeItemId ? String(payment.feeItemId) : null,
  };
}
