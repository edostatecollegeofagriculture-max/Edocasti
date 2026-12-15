import { Router, type Response } from 'express';
import {
  authenticateToken,
  type AuthenticatedRequest,
} from '../auth';
import { db, utcNowIso } from '../db';
import { buildStudentFeeSummary, isConsolidatedGroupingInvoice } from '../services/studentFinance';
import {
  createPaystackReference,
  getPaystackConfig,
  initializePaystackTransaction,
  toPaystackKobo,
  validatePaystackTransaction,
  verifyPaystackTransaction,
  verifyPaystackWebhookSignature,
  type PaystackTransaction,
} from '../services/paystack';

const paystackRouter = Router();
const settlementLocks = new Set<string>();

function unavailable(res: Response, message = 'Paystack test payments are not enabled for this environment.') {
  return res.status(503).json({
    success: false,
    code: 'PAYSTACK_NOT_AVAILABLE',
    message,
    paymentRecorded: false,
  });
}

function getStudentForUser(state: Record<string, any>, userId: string) {
  return (state.students || []).find((student: any) => student.userId === userId);
}

function getUserForStudent(state: Record<string, any>, student: Record<string, any>) {
  return (state.users || []).find((user: any) => user.id === student.userId);
}

function publicPaymentReceipt(payment: Record<string, any>) {
  return {
    id: payment.id,
    reference: payment.reference,
    invoiceId: payment.invoiceId || null,
    feeItemId: payment.feeItemId || null,
    title: payment.title || 'Student Fee Payment',
    amount: payment.amount,
    currency: payment.currency || 'NGN',
    channel: 'Paystack',
    providerReference: payment.providerReference || payment.reference,
    providerTransactionId: payment.providerTransactionId || null,
    receiptNumber: payment.receiptNumber || null,
    status: payment.status,
    paidAt: payment.paidAt || null,
    verifiedAt: payment.verifiedAt || null,
  };
}

function getInvoiceOutstanding(state: Record<string, any>, invoice: Record<string, any>): number {
  if (String(invoice.status || '').toUpperCase() === 'PAID') return 0;
  const verifiedPayments = (state.payments || [])
    .filter((payment: any) =>
      payment.invoiceId === invoice.id &&
      String(payment.status || '').toUpperCase() === 'VERIFIED'
    )
    .reduce((sum: number, payment: any) => sum + Math.max(0, Number(payment.amount) || 0), 0);
  const alreadyPaid = Math.max(Number(invoice.amountPaid) || 0, verifiedPayments);
  return Math.max(0, Math.round((Number(invoice.amount) - alreadyPaid) * 100) / 100);
}

async function settleVerifiedPayment(
  reference: string,
  transaction: PaystackTransaction,
  expectedMode: 'test' | 'live'
): Promise<{ ok: boolean; alreadyProcessed?: boolean; message: string }> {
  if (settlementLocks.has(reference)) {
    return { ok: false, message: 'This payment reference is already being processed.' };
  }

  settlementLocks.add(reference);
  try {
    const state = db.getState();
    const payment = (state.payments || []).find((item: any) =>
      item.reference === reference && item.provider === 'Paystack'
    );
    if (!payment) {
      return { ok: false, message: 'No matching EDOCASTI payment attempt was found.' };
    }
    if (String(payment.status || '').toUpperCase() === 'VERIFIED') {
      return { ok: true, alreadyProcessed: true, message: 'Payment was already verified.' };
    }
    if (String(payment.status || '').toUpperCase() !== 'PENDING') {
      return { ok: false, message: 'This payment attempt is no longer eligible for settlement.' };
    }

    const invoice = payment.invoiceId
      ? (state.invoices || []).find((item: any) =>
          item.id === payment.invoiceId && item.studentId === payment.studentId
        )
      : null;
    const student = (state.students || []).find((item: any) => item.id === payment.studentId);
    const studentUser = student ? getUserForStudent(state, student) : null;
    if (!student || !studentUser?.email || (payment.invoiceId && !invoice)) {
      return { ok: false, message: 'The invoice or student account could not be reconciled.' };
    }

    const validation = validatePaystackTransaction(transaction, {
      reference,
      amountKobo: Number(payment.amountKobo),
      currency: 'NGN',
      email: String(payment.email || studentUser.email),
      mode: expectedMode,
    });
    if (!validation.ok) {
      return { ok: false, message: validation.reason };
    }

    const summary = buildStudentFeeSummary(state, student);
    const feeItem = payment.feeItemId
      ? summary.items.find((item) => item.id === payment.feeItemId)
      : null;
    if (!invoice && !feeItem) {
      return { ok: false, message: 'The fee item could not be reconciled against the current student ledger.' };
    }
    const outstanding = feeItem
      ? Number(feeItem.balanceRemaining || 0)
      : invoice
        ? getInvoiceOutstanding(state, invoice)
        : 0;
    const paymentAmount = Math.round(Number(payment.amount) * 100) / 100;
    if (paymentAmount <= 0 || paymentAmount > outstanding + 0.001) {
      return { ok: false, message: 'The fee balance changed after checkout was initialized. Manual reconciliation is required.' };
    }

    payment.status = 'VERIFIED';
    payment.providerReference = String(transaction.reference);
    payment.providerTransactionId = transaction.id === undefined ? null : String(transaction.id);
    payment.channel = 'Paystack';
    payment.currency = 'NGN';
    payment.gatewayResponse = String(transaction.gateway_response || 'Successful');
    payment.receiptNumber = transaction.receipt_number || null;
    payment.paidAt = transaction.paid_at || utcNowIso();
    payment.verifiedAt = utcNowIso();
    payment.verifiedBy = 'Paystack server-to-server verification';

    if (invoice && !isConsolidatedGroupingInvoice(invoice)) {
      const invoiceOutstanding = getInvoiceOutstanding(state, invoice);
      if (paymentAmount > invoiceOutstanding + 0.001) {
        return { ok: false, message: 'The linked invoice balance does not match the fee item. Manual reconciliation is required.' };
      }
      const paidBefore = Number(invoice.amountPaid) || 0;
      invoice.amountPaid = Math.min(Number(invoice.amount), Math.round((Math.max(paidBefore, Number(invoice.amount) - invoiceOutstanding) + paymentAmount) * 100) / 100);
      invoice.status = invoice.amountPaid + 0.001 >= Number(invoice.amount) ? 'PAID' : 'PARTIAL';
      invoice.lastPaymentAt = payment.paidAt;
      invoice.lastPaymentReference = reference;
    }

    db.saveState();
    db.logAudit({
      action: 'PAYSTACK_PAYMENT_VERIFIED',
      resource: 'FINANCE',
      userId: student.userId,
      userEmail: studentUser.email,
      details: {
        reference,
        invoiceId: invoice?.id || null,
        feeItemId: payment.feeItemId || null,
        studentId: student.id,
        amount: paymentAmount,
        currency: 'NGN',
        providerTransactionId: payment.providerTransactionId,
      },
    });
    await db.flushPendingWrites();
    return { ok: true, message: 'Paystack payment verified and recorded.' };
  } finally {
    settlementLocks.delete(reference);
  }
}

paystackRouter.post('/initialize', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const config = getPaystackConfig();
    if (!config.enabled) return unavailable(res);
    if (req.user?.role !== 'STUDENT') {
      return res.status(403).json({ success: false, message: 'Only the student account holder may initiate payment for their invoice.' });
    }

    const invoiceId = String(req.body?.invoiceId || '').trim();
    const feeItemId = String(req.body?.feeItemId || '').trim();
    if ((!invoiceId && !feeItemId) || (invoiceId && feeItemId) || invoiceId.length > 120 || feeItemId.length > 160) {
      return res.status(400).json({ success: false, message: 'Supply exactly one valid invoice ID or fee item ID.' });
    }

    const state = db.getState();
    const student = getStudentForUser(state, req.user.id);
    if (!student) return res.status(404).json({ success: false, message: 'Student profile not found.' });
    const user = getUserForStudent(state, student);
    if (!user?.email) return res.status(400).json({ success: false, message: 'A valid email address is required on the student account.' });

    const invoice = invoiceId
      ? (state.invoices || []).find((item: any) => item.id === invoiceId && item.studentId === student.id)
      : null;
    if (invoiceId && !invoice) return res.status(404).json({ success: false, message: 'Invoice not found for this student.' });

    const summary = buildStudentFeeSummary(state, student);
    const feeItem = feeItemId ? summary.items.find((item) => item.id === feeItemId) : null;
    if (feeItemId && !feeItem) return res.status(404).json({ success: false, message: 'Fee item not found on this student ledger.' });
    const feeItemInvoice = feeItem?.invoiceId
      ? (state.invoices || []).find((item: any) => item.id === feeItem.invoiceId && item.studentId === student.id)
      : null;
    const standaloneAcceptanceInvoice = feeItem?.sourceType === 'ACCEPTANCE' &&
      feeItemInvoice &&
      /acceptance/i.test(String(feeItemInvoice.title || '')) &&
      Math.abs(Number(feeItemInvoice.amount) - Number(feeItem.amountDue)) < 0.01
      ? feeItemInvoice
      : null;
    const resolvedInvoice = invoice ||
      (feeItem?.sourceType === 'INVOICE' ? feeItemInvoice : standaloneAcceptanceInvoice);
    const outstanding = feeItem
      ? Number(feeItem.balanceRemaining || 0)
      : resolvedInvoice
        ? getInvoiceOutstanding(state, resolvedInvoice)
        : 0;
    const resolvedFeeItemId = feeItem?.id || (resolvedInvoice ? `invoice-${resolvedInvoice.id}` : '');
    if (outstanding <= 0) {
      return res.status(409).json({ success: false, message: 'This fee item has no outstanding balance.' });
    }

    const recentPending = (state.payments || []).find((payment: any) =>
      payment.provider === 'Paystack' &&
      (payment.invoiceId === resolvedInvoice?.id || payment.feeItemId === resolvedFeeItemId) &&
      payment.studentId === student.id &&
      payment.status === 'PENDING' &&
      payment.authorizationUrl
    );
    if (recentPending) {
      return res.json({
        success: true,
        authorizationUrl: recentPending.authorizationUrl,
        reference: recentPending.reference,
        amount: recentPending.amount,
        currency: 'NGN',
        mode: config.mode,
        reusedPendingAttempt: true,
      });
    }

    const amountKobo = toPaystackKobo(outstanding);
    const reference = createPaystackReference();
    const checkout = await initializePaystackTransaction({
      email: String(user.email),
      amountKobo,
      reference,
      invoiceId: resolvedInvoice?.id ? String(resolvedInvoice.id) : undefined,
      studentId: String(student.id),
    }, config);

    const payment = {
      id: createPaystackReference(),
      reference,
      invoiceId: resolvedInvoice?.id || null,
      feeItemId: resolvedFeeItemId || null,
      studentId: student.id,
      title: String(feeItem?.title || resolvedInvoice?.title || 'Student fee'),
      amount: outstanding,
      amountKobo,
      currency: 'NGN',
      email: String(user.email),
      channel: 'Paystack',
      provider: 'Paystack',
      status: 'PENDING',
      authorizationUrl: checkout.authorizationUrl,
      accessCode: checkout.accessCode,
      createdAt: utcNowIso(),
    };
    if (!Array.isArray(state.payments)) state.payments = [];
    state.payments.unshift(payment);
    db.saveState();
    db.logAudit({
      action: 'PAYSTACK_PAYMENT_INITIALIZED',
      resource: 'FINANCE',
      userId: req.user.id,
      userEmail: req.user.email,
      details: { reference, invoiceId: resolvedInvoice?.id || null, feeItemId: resolvedFeeItemId || null, studentId: student.id, amount: outstanding, currency: 'NGN' },
    });
    await db.flushPendingWrites();

    return res.status(201).json({
      success: true,
      authorizationUrl: checkout.authorizationUrl,
      reference,
      amount: outstanding,
      currency: 'NGN',
      mode: config.mode,
    });
  } catch (error) {
    console.error('[EDOCASTI] Paystack initialization failed:', error instanceof Error ? error.message : 'Unknown error');
    return res.status(503).json({
      success: false,
      code: 'PAYSTACK_INITIALIZATION_FAILED',
      message: 'Paystack checkout could not be initialized. No payment has been recorded as successful.',
      paymentRecorded: false,
    });
  }
});

paystackRouter.get('/verify/:reference', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const config = getPaystackConfig();
    if (!config.enabled) return unavailable(res);
    if (req.user?.role !== 'STUDENT') {
      return res.status(403).json({ success: false, message: 'Only the student account holder may verify their payment.' });
    }

    const reference = String(req.params.reference || '');
    const state = db.getState();
    const student = getStudentForUser(state, req.user.id);
    const attempt = (state.payments || []).find((payment: any) =>
      payment.reference === reference &&
      payment.provider === 'Paystack' &&
      student &&
      payment.studentId === student.id
    );
    if (!attempt) return res.status(404).json({ success: false, message: 'Payment attempt not found.' });
    if (attempt.status === 'VERIFIED') {
      return res.json({ success: true, status: 'VERIFIED', paymentRecorded: true, reference, payment: publicPaymentReceipt(attempt) });
    }

    const transaction = await verifyPaystackTransaction(reference, config);
    if (String(transaction.status || '').toLowerCase() !== 'success') {
      if (['failed', 'abandoned'].includes(String(transaction.status || '').toLowerCase())) {
        attempt.status = 'FAILED';
        attempt.failureReason = String(transaction.gateway_response || transaction.status);
        attempt.updatedAt = utcNowIso();
        db.saveState();
        await db.flushPendingWrites();
      }
      return res.status(202).json({
        success: true,
        status: String(transaction.status || 'PENDING').toUpperCase(),
        paymentRecorded: false,
        reference,
      });
    }

    const result = await settleVerifiedPayment(reference, transaction, config.mode);
    if (!result.ok) {
      return res.status(409).json({ success: false, code: 'PAYMENT_RECONCILIATION_REQUIRED', message: result.message, paymentRecorded: false });
    }
    const verifiedPayment = (db.getState().payments || []).find((payment: any) => payment.reference === reference && payment.provider === 'Paystack');
    return res.json({ success: true, status: 'VERIFIED', paymentRecorded: true, reference, payment: verifiedPayment ? publicPaymentReceipt(verifiedPayment) : undefined, message: result.message });
  } catch (error) {
    console.error('[EDOCASTI] Paystack verification failed:', error instanceof Error ? error.message : 'Unknown error');
    return res.status(503).json({
      success: false,
      code: 'PAYSTACK_VERIFICATION_UNAVAILABLE',
      message: 'Payment verification is temporarily unavailable. The invoice has not been marked as paid.',
      paymentRecorded: false,
    });
  }
});

paystackRouter.post('/webhook', async (req: any, res: Response) => {
  try {
    const config = getPaystackConfig();
    if (!config.enabled || !config.webhookSecret) return unavailable(res, 'Paystack webhook verification is not configured.');
    const rawBody = req.rawBody as Buffer | undefined;
    const signature = req.headers['paystack-signature'] as string | undefined;
    if (!verifyPaystackWebhookSignature(rawBody, signature, config.webhookSecret)) {
      return res.status(401).json({ success: false, message: 'Invalid Paystack webhook signature.' });
    }

    const event = req.body || {};
    if (event.event !== 'charge.success') {
      return res.status(200).json({ success: true, received: true, processed: false });
    }
    const reference = String(event.data?.reference || '');
    if (!reference.startsWith('EDOCASTI-PSK-')) {
      return res.status(200).json({ success: true, received: true, processed: false });
    }

    const state = db.getState();
    const attempt = (state.payments || []).find((payment: any) =>
      payment.reference === reference && payment.provider === 'Paystack'
    );
    if (!attempt) {
      return res.status(200).json({ success: true, received: true, processed: false, reason: 'No matching local attempt.' });
    }
    if (attempt.status === 'VERIFIED') {
      return res.status(200).json({ success: true, received: true, processed: true, alreadyProcessed: true });
    }

    const transaction = await verifyPaystackTransaction(reference, config);
    if (String(transaction.status || '').toLowerCase() !== 'success') {
      return res.status(200).json({ success: true, received: true, processed: false, reason: 'Provider verification is not yet successful.' });
    }
    const result = await settleVerifiedPayment(reference, transaction, config.mode);
    if (!result.ok) {
      console.error('[EDOCASTI] Paystack webhook was authenticated but could not be reconciled:', result.message);
      return res.status(200).json({ success: true, received: true, processed: false, reason: 'Manual reconciliation required.' });
    }
    return res.status(200).json({ success: true, received: true, processed: true });
  } catch (error) {
    console.error('[EDOCASTI] Paystack webhook processing failed:', error instanceof Error ? error.message : 'Unknown error');
    return res.status(503).json({ success: false, message: 'Webhook processing is temporarily unavailable.' });
  }
});


export default paystackRouter;
