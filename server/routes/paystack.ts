import { Router, type Response } from 'express';
import {
  listSqliteStudentFeeObligations,
  recordSqlitePaystackObligationSettlement,
  recordSqlitePaystackAcceptancePayment,
} from '../services/sqliteFeeRepository';
import {
  authenticateToken,
  type AuthenticatedRequest,
} from '../auth';
import { db, utcNowIso } from '../db';
import { snapshotDocumentCmsSettings } from '../../shared/documentCmsSnapshot';
import { buildStudentFeeSummary, isConsolidatedGroupingInvoice } from '../services/studentFinance';
import { applyVerifiedPaymentToLedger } from '../services/paymentSettlement';
import { isPaymentProviderAdapterSupported, isSimulationPaymentEnabled } from '../services/paymentProviderMode';
import {
  createOrReusePostgresPaystackAttempt,
  getPostgresPaystackAttempt,
  updatePostgresPaystackAttemptCheckout,
  closePostgresPaystackAttempt,
  settleVerifiedPostgresPaystackAttempt,
} from '../services/postgresPaystackRepository';
import { getStudentFeesPg, createRelationalPaystackAttempt, getRelationalPaystackAttempt, settleRelationalPaystackAttempt, updateRelationalPaystackCheckout, closeRelationalPaystackAttempt } from '../services/fees';
import {
  createPaystackReference,
  createIdempotentPaystackReference,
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
const initializationLocks = new Set<string>();

function cloneApplicationState(state: Record<string, any>): Record<string, any> {
  return JSON.parse(JSON.stringify(state));
}

function restoreApplicationState(
  state: Record<string, any>,
  snapshot: Record<string, any>
): void {
  for (const key of Object.keys(state)) delete state[key];
  Object.assign(state, snapshot);
}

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
    channel: String(payment.channel || payment.provider || 'Gateway'),
    providerReference: payment.providerReference || payment.reference,
    providerTransactionId: payment.providerTransactionId || null,
    receiptNumber: payment.receiptNumber || null,
    receiptCmsSnapshot: payment.receiptCmsSnapshot || null,
    documentCmsSnapshot: payment.documentCmsSnapshot || null,
    status: payment.status,
    paidAt: payment.paidAt || null,
    verifiedAt: payment.verifiedAt || null,
  };
}

async function settleVerifiedMysqlPayment(reference:string,transaction:PaystackTransaction,expectedMode:'test'|'live',studentId?:string) {
  const attempt=await getRelationalPaystackAttempt(reference);
  if(!attempt)return {ok:false as const,message:'No matching MySQL Paystack payment attempt was found.'};
  if(studentId&&String(attempt.student_id)!==studentId)return {ok:false as const,message:'This payment attempt does not belong to the authenticated student.'};
  const validation=validatePaystackTransaction(transaction,{
    reference,
    amountKobo:toPaystackKobo(Number(attempt.amount)),
    currency:'NGN',
    email:String(attempt.email),
    mode:expectedMode,
  });
  if(!validation.ok)return {ok:false as const,message:validation.reason};
  const providerTransactionId=Number(transaction.id);
  if(!Number.isSafeInteger(providerTransactionId)||providerTransactionId<=0)return {ok:false as const,message:'Paystack did not return a valid transaction identifier.'};
  const result=await settleRelationalPaystackAttempt({
    reference,
    studentId:String(attempt.student_id),
    providerTransactionId,
    verifiedAt:transaction.paid_at?new Date(transaction.paid_at):new Date(),
  });
  return {ok:true as const,alreadyProcessed:result.alreadyProcessed,payment:result.payment,message:result.alreadyProcessed?'Payment was already settled in the MySQL fee ledger.':'Paystack payment was verified and allocated to the MySQL fee ledger.'};
}

async function settleVerifiedPostgresPayment(
  reference: string,
  transaction: PaystackTransaction,
  expectedMode: 'test' | 'live',
  studentId?: string,
  ipAddress?: string | null
) {
  const attempt = await getPostgresPaystackAttempt(reference);
  if (!attempt) return { ok: false as const, message: 'No matching PostgreSQL Paystack attempt was found.' };
  if (studentId && attempt.studentId !== studentId) {
    return { ok: false as const, message: 'This payment attempt does not belong to the authenticated student.' };
  }
  if (attempt.status === 'VERIFIED') {
    return { ok: true as const, alreadyProcessed: true, payment: null, message: 'Payment was already settled in the PostgreSQL fee ledger.' };
  }
  if (attempt.status !== 'PENDING') {
    return { ok: false as const, message: 'This PostgreSQL Paystack attempt is no longer eligible for settlement.' };
  }
  const validation = validatePaystackTransaction(transaction, {
    reference,
    amountKobo: toPaystackKobo(attempt.amount),
    currency: 'NGN',
    email: attempt.email,
    mode: expectedMode,
  });
  if (!validation.ok) return { ok: false as const, message: validation.reason };
  const providerTransactionId = String(transaction.id ?? '').trim();
  const providerAmountKobo = Number(transaction.amount);
  if (!Number.isSafeInteger(providerAmountKobo) || providerAmountKobo <= 0) {
    return { ok: false as const, message: 'Paystack did not return a valid integer transaction amount.' };
  }
  const result = await settleVerifiedPostgresPaystackAttempt({
    reference,
    studentId: attempt.studentId,
    providerTransactionId,
    amount: providerAmountKobo / 100,
    currency: 'NGN',
    email: String(transaction.customer?.email || ''),
    mode: expectedMode,
    verifiedAt: transaction.paid_at ? new Date(transaction.paid_at) : new Date(),
    ipAddress,
  });
  return {
    ok: true as const,
    alreadyProcessed: result.alreadyProcessed,
    payment: result.payment,
    message: result.alreadyProcessed
      ? 'Payment was already settled in the PostgreSQL fee ledger.'
      : 'Paystack payment was verified and allocated to the PostgreSQL fee ledger.',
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

  if (!isPaymentProviderAdapterSupported(process.env, db.getDatabaseAdapter())) {
    return { ok: false, message: 'Payment settlement is disabled on MySQL until the relational payment and allocation ledger is integrated.' };
  }

  settlementLocks.add(reference);
  let stateRef: Record<string, any> | null = null;
  let stateBefore: Record<string, any> | null = null;

  try {
    const state = db.getState();
    stateRef = state;
    stateBefore = cloneApplicationState(state);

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

    if (db.getDatabaseAdapter() === 'sqlite') {
      try {
        const settlement = db.withSqliteTransaction((database) => {
          const relationalObligations = listSqliteStudentFeeObligations(
            database,
            String(student.id)
          );

          const obligationsById = new Map<string, any>();

          for (const obligation of state.studentFeeObligations || []) {
            if (obligation?.id) obligationsById.set(String(obligation.id), obligation);
          }

          for (const obligation of relationalObligations) {
            if (obligation?.id) obligationsById.set(String(obligation.id), obligation);
          }

          state.studentFeeObligations = Array.from(obligationsById.values());

          const summary = buildStudentFeeSummary(state, student);
          const feeItem = payment.feeItemId
            ? summary.items.find((item) => item.id === payment.feeItemId)
            : null;

          const result = applyVerifiedPaymentToLedger({
            state,
            payment,
            student,
            feeItem,
            invoice,
            transaction,
            verifiedAt: utcNowIso(),
            verifiedBy: 'Paystack server-to-server verification',
            consolidatedInvoice: Boolean(invoice && isConsolidatedGroupingInvoice(invoice)),
            provider: 'Paystack',
            channel: 'Paystack',
          });

          if (!result.ok) {
            const error: any = new Error(result.message);
            error.code = 'PAYSTACK_SETTLEMENT_REJECTED';
            throw error;
          }

          payment.documentCmsSnapshot = snapshotDocumentCmsSettings(state.settings || {});
          if (!payment.receiptCmsSnapshot) {
            const receiptSettings = state.settings || {};
            const bursarId = String(receiptSettings.paymentReceiptBursarUserId || '');
            const bursar = bursarId
              ? (state.users || []).find((item: any) => item.id === bursarId && String(item.role || '').toUpperCase() === 'BURSAR' && item.isActive !== false && item.active !== false && !item.isLocked)
              : (state.users || []).find((item: any) => String(item.role || '').toUpperCase() === 'BURSAR' && item.isActive !== false && item.active !== false && !item.isLocked);
            payment.receiptCmsSnapshot = {
              paymentReceiptHeading: String(receiptSettings.paymentReceiptHeading || ''),
              paymentReceiptTemplate: String(receiptSettings.paymentReceiptTemplate || ''),
              paymentReceiptFooter: String(receiptSettings.paymentReceiptFooter || ''),
              paymentReceiptBursarUserId: String(bursar?.id || ''),
              paymentReceiptBursarName: String(bursar?.fullName || ''),
              paymentReceiptBursarTitle: String(bursar?.designation || ''),
              paymentReceiptBursarSignatureUrl: String(bursar?.signatureUrl || ''),
              paymentReceiptSchoolStampUrl: String(receiptSettings.paymentReceiptSchoolStampUrl || ''),
              documentCmsSnapshot: payment.documentCmsSnapshot,
            };
          }

          if (feeItem?.sourceType === 'OBLIGATION') {
            const obligationId = String(feeItem.sourceId || '');
            const providerTransactionId = Number(transaction.id);

            if (!obligationId) {
              throw new Error('[EDOCASTI] The relational fee obligation ID is missing during settlement.');
            }

            const relationalResult = recordSqlitePaystackObligationSettlement(
              database,
              {
                reference,
                studentId: String(student.id),
                obligationId,
                amount: Number(result.amount),
                verifiedAt: utcNowIso(),
                providerTransactionId,
              }
            );

            payment.obligationId = obligationId;
            payment.relationalPaymentId = relationalResult.paymentId;
            payment.relationalReceiptNumber = relationalResult.receiptNumber;

            return {
              ...result,
              relationalPaymentId: relationalResult.paymentId,
              relationalReceiptNumber: relationalResult.receiptNumber,
            };
          }

          const isAcceptancePayment =
            feeItem?.sourceType === 'ACCEPTANCE' ||
            /acceptance/i.test(String(payment.title || '')) ||
            String(payment.feeItemId || '').startsWith('acceptance-');

          if (isAcceptancePayment) {
            const relationalResult = recordSqlitePaystackAcceptancePayment(
              database,
              {
                reference,
                studentId: String(student.id),
                amount: Number(result.amount),
                verifiedAt: utcNowIso(),
                providerTransactionId: Number(transaction.id),
                description: String(payment.title || 'Admission Acceptance Fee'),
                session: student.session || student.academicSession
                  ? String(student.session || student.academicSession)
                  : null,
              }
            );

            payment.relationalPaymentId = relationalResult.paymentId;
            payment.relationalReceiptNumber = relationalResult.receiptNumber;

            return {
              ...result,
              relationalPaymentId: relationalResult.paymentId,
              relationalReceiptNumber: relationalResult.receiptNumber,
            };
          }

          return result;
        });

        stateBefore = null;

        return {
          ok: true,
          message: 'Paystack payment verified and recorded.',
        };
      } catch (error: any) {
        if (stateRef && stateBefore) {
          restoreApplicationState(stateRef, stateBefore);
          stateBefore = null;
        }

        if (error?.code === 'PAYSTACK_SETTLEMENT_REJECTED') {
          return { ok: false, message: String(error.message) };
        }

        throw error;
      }
    }

    // Preserve the existing non-SQLite settlement path.
    const summary = buildStudentFeeSummary(state, student);
    const feeItem = payment.feeItemId
      ? summary.items.find((item) => item.id === payment.feeItemId)
      : null;

    const settlement = applyVerifiedPaymentToLedger({
      state,
      payment,
      student,
      feeItem,
      invoice,
      transaction,
      verifiedAt: utcNowIso(),
      verifiedBy: 'Paystack server-to-server verification',
      consolidatedInvoice: Boolean(invoice && isConsolidatedGroupingInvoice(invoice)),
      provider: 'Paystack',
      channel: 'Paystack',
    });

    if (!settlement.ok) {
      restoreApplicationState(state, stateBefore);
      stateBefore = null;
      return { ok: false, message: settlement.message };
    }

    db.logAudit({
      action: 'PAYSTACK_PAYMENT_VERIFIED',
      resource: 'FINANCE',
      userId: student.userId,
      userEmail: studentUser.email,
      details: {
        reference,
        invoiceId: settlement.invoiceId,
        feeItemId: settlement.feeItemId,
        studentId: student.id,
        amount: settlement.amount,
        currency: 'NGN',
        providerTransactionId: payment.providerTransactionId,
      },
    });

    await db.flushPendingWrites();
    stateBefore = null;

    return { ok: true, message: 'Paystack payment verified and recorded.' };
  } catch (error) {
    if (stateRef && stateBefore) {
      restoreApplicationState(stateRef, stateBefore);
    }
    throw error;
  } finally {
    settlementLocks.delete(reference);
  }
}
paystackRouter.post('/initialize', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  let initializationLockKey: string | null = null;
  let stateRef: Record<string, any> | null = null;
  let stateBefore: Record<string, any> | null = null;
  try {
    const simulationEnabled = isSimulationPaymentEnabled();
    const isMysql = db.getDatabaseAdapter() === 'mysql';
    if (!isPaymentProviderAdapterSupported(process.env, db.getDatabaseAdapter())) {
      return unavailable(res, simulationEnabled
        ? 'Local payment simulation requires the SQLite or JSON development state adapter.'
        : 'The configured database adapter does not support this payment provider.');
    }
    const config = simulationEnabled ? null : getPaystackConfig();
    if (!simulationEnabled && !config?.enabled) return unavailable(res);
    if (req.user?.role !== 'STUDENT') {
      return res.status(403).json({ success: false, message: 'Only the student account holder may initiate payment for their fee.' });
    }

    const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
    if (idempotencyKey && !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return res.status(400).json({ success: false, message: 'Idempotency-Key must contain 8 to 128 safe characters.' });
    }

    if (db.getDatabaseAdapter() === 'postgres' && !simulationEnabled) {
      if (req.body?.invoiceId) {
        return res.status(400).json({ success: false, message: 'PostgreSQL Paystack checkout requires a relational fee obligation, not a legacy invoice.' });
      }
      const obligationId = String(req.body?.obligationId || req.body?.feeItemId || '').trim();
      if (!obligationId || obligationId.length > 191) {
        return res.status(400).json({ success: false, message: 'A valid fee obligation ID is required.' });
      }
      if (!idempotencyKey) {
        return res.status(400).json({ success: false, message: 'Idempotency-Key is required for PostgreSQL Paystack checkout.' });
      }
      const state = db.getState();
      const student = getStudentForUser(state, req.user.id);
      if (!student) return res.status(404).json({ success: false, message: 'Student profile not found.' });
      const user = getUserForStudent(state, student);
      if (!user?.email) return res.status(400).json({ success: false, message: 'A valid email address is required on the student account.' });
      const obligations = await getStudentFeesPg(String(student.id));
      const obligation = (obligations as any[]).find((item) =>
        String(item.id) === obligationId && String(item.student_id) === String(student.id)
      );
      if (!obligation) return res.status(404).json({ success: false, message: 'Fee obligation was not found for this student.' });
      const outstanding = Number(obligation.balance);
      if (!Number.isFinite(outstanding) || outstanding <= 0) {
        return res.status(409).json({ success: false, message: 'This fee obligation has no outstanding balance.' });
      }
      const reference = createIdempotentPaystackReference(String(student.id), idempotencyKey);
      const attempt = await createOrReusePostgresPaystackAttempt({
        reference,
        idempotencyKey,
        studentId: String(student.id),
        actorUserId: String(req.user.id),
        obligationId,
        amount: outstanding,
        email: String(user.email),
        mode: config!.mode,
        ipAddress: req.ip,
      });
      if (attempt.reused) {
        if (!attempt.attempt.authorizationUrl) {
          return res.status(409).json({ success: false, message: 'This payment attempt is still being initialized. Retry shortly.' });
        }
        return res.json({
          success: true,
          authorizationUrl: attempt.attempt.authorizationUrl,
          reference: attempt.attempt.reference,
          amount: attempt.attempt.amount,
          currency: 'NGN',
          mode: attempt.attempt.mode,
          reusedPendingAttempt: true,
        });
      }
      try {
        const checkout = await initializePaystackTransaction({
          email: String(user.email),
          amountKobo: toPaystackKobo(outstanding),
          reference: attempt.attempt.reference,
          studentId: String(student.id),
        }, config!);
        const updated = await updatePostgresPaystackAttemptCheckout(
          attempt.attempt.reference,
          checkout.authorizationUrl,
          checkout.accessCode
        );
        return res.status(201).json({
          success: true,
          authorizationUrl: updated.authorizationUrl,
          reference: updated.reference,
          amount: updated.amount,
          currency: 'NGN',
          mode: updated.mode,
        });
      } catch (error) {
        await closePostgresPaystackAttempt(attempt.attempt.reference, 'FAILED', String(req.user.id), req.ip).catch(() => undefined);
        throw error;
      }
    }

    if (isMysql && !simulationEnabled) {
      if (req.body?.invoiceId) return res.status(400).json({success:false,message:'MySQL Paystack checkout requires a relational fee obligation, not a legacy invoice.'});
      const obligationId=String(req.body?.obligationId || req.body?.feeItemId || '').trim();
      if(!obligationId||obligationId.length>191)return res.status(400).json({success:false,message:'A valid fee obligation ID is required.'});
      if(!idempotencyKey)return res.status(400).json({success:false,message:'Idempotency-Key is required for MySQL Paystack checkout.'});
      const state=db.getState();
      const student=getStudentForUser(state,req.user.id);
      if(!student)return res.status(404).json({success:false,message:'Student profile not found.'});
      const user=getUserForStudent(state,student);
      if(!user?.email)return res.status(400).json({success:false,message:'A valid email address is required on the student account.'});
      const obligations=await getStudentFeesPg(String(student.id));
      const obligation=(obligations as any[]).find(o=>String(o.id)===obligationId&&String(o.student_id)===String(student.id));
      if(!obligation)return res.status(404).json({success:false,message:'Fee obligation was not found for this student.'});
      const outstanding=Number(obligation.balance);
      if(!Number.isFinite(outstanding)||outstanding<=0)return res.status(409).json({success:false,message:'This fee obligation has no outstanding balance.'});
      const amountKobo=toPaystackKobo(outstanding);
      const reference=createPaystackReference();
      const attempt=await createRelationalPaystackAttempt({
        reference,
        idempotencyKey,
        studentId:String(student.id),
        obligationId,
        email:String(user.email),
        amount:outstanding,
        mode:config!.mode,
        authorizationUrl:null,
        accessCode:null,
      });
      if(attempt.reused){
        if(!attempt.authorizationUrl)return res.status(409).json({success:false,message:'This payment attempt is still being initialized. Retry shortly.'});
        return res.json({success:true,authorizationUrl:attempt.authorizationUrl,reference:attempt.reference,amount:attempt.amount,currency:'NGN',mode:attempt.mode,reusedPendingAttempt:true});
      }
      try{
        const checkout=await initializePaystackTransaction({email:String(user.email),amountKobo,reference:attempt.reference,studentId:String(student.id)},config!);
        await updateRelationalPaystackCheckout(attempt.reference,checkout.authorizationUrl,checkout.accessCode||null);
        return res.status(201).json({success:true,authorizationUrl:checkout.authorizationUrl,reference:attempt.reference,amount:outstanding,currency:'NGN',mode:config!.mode});
      }catch(error){
        await closeRelationalPaystackAttempt(attempt.reference,'FAILED').catch(()=>undefined);
        throw error;
      }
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

    let summaryState = state;

    if (db.getDatabaseAdapter() === 'sqlite') {
      const relationalObligations = db.withSqliteDatabase((database) =>
        listSqliteStudentFeeObligations(database, String(student.id))
      );

      const obligationsById = new Map<string, any>();

      for (const obligation of state.studentFeeObligations || []) {
        if (obligation?.id) obligationsById.set(String(obligation.id), obligation);
      }

      for (const obligation of relationalObligations) {
        obligationsById.set(String(obligation.id), obligation);
      }

      summaryState = {
        ...state,
        studentFeeObligations: Array.from(obligationsById.values()),
      };
    }

    const summary = buildStudentFeeSummary(summaryState, student);
const feeItem = feeItemId
  ? summary.items.find((item) => item.id === feeItemId)
  : null;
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
    const isAcceptanceFee =
      feeItem?.sourceType === 'ACCEPTANCE' ||
      Boolean(resolvedInvoice && /acceptance/i.test(String(resolvedInvoice.title || '')));
    if (simulationEnabled && isAcceptanceFee) {
      return res.status(410).json({
        success: false,
        message: 'Acceptance-fee simulation is retired. Use verified Paystack checkout.',
        paymentRecorded: false,
      });
    }
    const outstanding = feeItem
      ? Number(feeItem.balanceRemaining || 0)
      : resolvedInvoice
        ? getInvoiceOutstanding(state, resolvedInvoice)
        : 0;
    const resolvedFeeItemId = feeItem?.id || (resolvedInvoice ? `invoice-${resolvedInvoice.id}` : '');
    if (outstanding <= 0) {
      return res.status(409).json({ success: false, message: 'This fee item has no outstanding balance.' });
    }

    const amountKobo = toPaystackKobo(outstanding);
    const provider = simulationEnabled ? 'EDOCASTI_SIMULATION' : 'Paystack';
    initializationLockKey = `${provider}:${student.id}:${resolvedInvoice?.id || resolvedFeeItemId}`;
    if (initializationLocks.has(initializationLockKey)) {
      initializationLockKey = null;
      return res.status(409).json({ success: false, message: 'A checkout request for this fee item is already being initialized. Retry after it completes.' });
    }
    initializationLocks.add(initializationLockKey);
    if (idempotencyKey) {
      const idempotentAttempt = (state.payments || []).find((payment: any) =>
        payment.provider === provider &&
        payment.studentId === student.id &&
        payment.idempotencyKey === idempotencyKey
      );
      if (idempotentAttempt) {
        const sameTarget =
          idempotentAttempt.invoiceId === (resolvedInvoice?.id || null) &&
          idempotentAttempt.feeItemId === (resolvedFeeItemId || null);
        if (!sameTarget) {
          return res.status(409).json({ success: false, message: 'This Idempotency-Key was already used for a different fee item.' });
        }
        if (idempotentAttempt.status !== 'PENDING') {
          return res.status(409).json({ success: false, message: 'This idempotent payment request has already been settled or closed.' });
        }
      }
    }

    const recentPending = (state.payments || []).find((payment: any) =>
      payment.provider === provider &&
      ((Boolean(resolvedInvoice?.id) && payment.invoiceId === resolvedInvoice.id) ||
       (Boolean(resolvedFeeItemId) && payment.feeItemId === resolvedFeeItemId)) &&
      payment.studentId === student.id &&
      payment.status === 'PENDING'
    );
    if (recentPending) {
      if (Number(recentPending.amountKobo) !== amountKobo) {
        return res.status(409).json({
          success: false,
          message: 'A pending checkout exists for a different balance. Reconcile it before starting another.'
        });
      }

      if (provider !== 'Paystack' || !recentPending.reference || !config) {
        return res.status(409).json({
          success: false,
          message: 'The existing checkout cannot be safely verified. No new checkout was created.'
        });
      }

      const existingTransaction = await verifyPaystackTransaction(
        String(recentPending.reference),
        config
      );

      const providerStatus = String(existingTransaction.status || '').toLowerCase();
      const transactionMatches =
        String(existingTransaction.reference || '') === String(recentPending.reference) &&
        Number(existingTransaction.amount) === Number(recentPending.amountKobo) &&
        String(existingTransaction.currency || '').toUpperCase() === 'NGN' &&
        String(existingTransaction.domain || '').toLowerCase() === config.mode &&
        String(existingTransaction.customer?.email || '').trim().toLowerCase() ===
          String(recentPending.email || user.email).trim().toLowerCase();

      if (!transactionMatches) {
        return res.status(409).json({
          success: false,
          code: 'PAYSTACK_ATTEMPT_RECONCILIATION_REQUIRED',
          message: 'Paystack returned transaction details that do not match the existing checkout. No new checkout was created.'
        });
      }

      if (providerStatus === 'success') {
        const settlement = await settleVerifiedPayment(
          String(recentPending.reference),
          existingTransaction,
          config.mode
        );

        if (!settlement.ok) {
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: settlement.message,
            paymentRecorded: false
          });
        }

        return res.status(409).json({
          success: false,
          code: 'PAYMENT_ALREADY_CONFIRMED',
          message: 'Paystack confirms this payment was successful. The existing payment has been reconciled; do not start another checkout.'
        });
      }

      if (providerStatus !== 'abandoned' && providerStatus !== 'failed') {
        return res.status(409).json({
          success: false,
          code: 'PAYSTACK_ATTEMPT_STILL_OPEN',
          message: 'The existing Paystack checkout is not confirmed as abandoned or failed. No new checkout was created.'
        });
      }

      recentPending.status = providerStatus === 'abandoned' ? 'ABANDONED' : 'FAILED';
      recentPending.failureReason = String(
        existingTransaction.gateway_response || providerStatus
      );
      recentPending.updatedAt = utcNowIso();

      db.saveState();
      await db.flushPendingWrites();
    }

    const reference = simulationEnabled
      ? createPaystackReference().replace('EDOCASTI-PSK-', 'EDOCASTI-SIM-')
      : createPaystackReference();
    const checkout = simulationEnabled
      ? null
      : await initializePaystackTransaction({
          email: String(user.email),
          amountKobo,
          reference,
          invoiceId: resolvedInvoice?.id ? String(resolvedInvoice.id) : undefined,
          studentId: String(student.id),
        }, config!);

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
      channel: simulationEnabled ? 'SIMULATION' : 'Paystack',
      provider,
      status: 'PENDING',
      authorizationUrl: checkout?.authorizationUrl || null,
      accessCode: checkout?.accessCode || null,
      idempotencyKey: idempotencyKey || null,
      paymentMode: simulationEnabled ? 'simulation' : config!.mode,
      createdAt: utcNowIso(),
    };
    stateRef = state;
    stateBefore = cloneApplicationState(state);
    if (!Array.isArray(state.payments)) state.payments = [];
    state.payments.unshift(payment);
    db.logAudit({
      action: simulationEnabled ? 'SIMULATED_PAYMENT_INITIALIZED' : 'PAYSTACK_PAYMENT_INITIALIZED',
      resource: 'FINANCE',
      userId: req.user.id,
      userEmail: req.user.email,
      details: { reference, invoiceId: resolvedInvoice?.id || null, feeItemId: resolvedFeeItemId || null, studentId: student.id, amount: outstanding, currency: 'NGN', simulation: simulationEnabled },
    });
    await db.flushPendingWrites();
    stateBefore = null;

    return res.status(201).json({
      success: true,
      simulation: simulationEnabled,
      authorizationUrl: checkout?.authorizationUrl || undefined,
      reference,
      amount: outstanding,
      currency: 'NGN',
      mode: simulationEnabled ? 'simulation' : config!.mode,
      message: simulationEnabled
        ? 'A local simulated payment attempt was created. Completion is handled by the EDOCASTI backend and is not a Paystack transaction.'
        : undefined,
    });
  } catch (error: any) {
    if (stateRef && stateBefore) restoreApplicationState(stateRef, stateBefore);
    const statusCode = Number(error?.statusCode);
    if (statusCode === 409) {
      return res.status(409).json({
        success: false,
        code: String(error?.code || 'PAYSTACK_ATTEMPT_CONFLICT'),
        message: String(error?.message || 'The Paystack checkout conflicts with an existing attempt.'),
        paymentRecorded: false,
      });
    }
    console.error('[EDOCASTI] Payment initialization failed:', error instanceof Error ? error.message : 'Unknown error');
    return res.status(503).json({
      success: false,
      code: 'PAYMENT_INITIALIZATION_FAILED',
      message: 'Payment checkout could not be initialized. No payment has been recorded as successful.',
      paymentRecorded: false,
    });
  } finally {
    if (initializationLockKey) initializationLocks.delete(initializationLockKey);
  }
});

paystackRouter.post('/simulate/complete/:reference', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  let stateRef: Record<string, any> | null = null;
  let stateBefore: Record<string, any> | null = null;
  try {
    if (!isSimulationPaymentEnabled() || !isPaymentProviderAdapterSupported(process.env, db.getDatabaseAdapter())) {
      return unavailable(res, 'The local payment simulation provider is disabled or the current database adapter is not supported.');
    }
    if (req.user?.role !== 'STUDENT') {
      return res.status(403).json({ success: false, message: 'Only the student account holder may complete a simulated payment.' });
    }

    const reference = String(req.params.reference || '').trim();
    const state = db.getState();
    stateRef = state;
    stateBefore = cloneApplicationState(state);
    const student = getStudentForUser(state, req.user.id);
    const payment = (state.payments || []).find((item: any) =>
      item.reference === reference &&
      item.provider === 'EDOCASTI_SIMULATION' &&
      student &&
      item.studentId === student.id
    );
    if (!payment) return res.status(404).json({ success: false, message: 'Simulated payment attempt not found.' });
    if (payment.status !== 'PENDING' && payment.status !== 'VERIFIED') {
      return res.status(409).json({ success: false, message: 'This simulated payment attempt is no longer eligible for completion.', paymentRecorded: false });
    }
    if (!student) return res.status(404).json({ success: false, message: 'Student profile not found.' });

    const studentUser = getUserForStudent(state, student);
    const summary = buildStudentFeeSummary(state, student);
    const feeItem = payment.feeItemId
      ? summary.items.find((item) => item.id === payment.feeItemId)
      : null;
    const invoice = payment.invoiceId
      ? (state.invoices || []).find((item: any) => item.id === payment.invoiceId && item.studentId === student.id)
      : null;
    if (
      feeItem?.sourceType === 'ACCEPTANCE' ||
      Boolean(invoice && /acceptance/i.test(String(invoice.title || '')))
    ) {
      return res.status(410).json({
        success: false,
        message: 'Acceptance-fee simulation is retired. Use verified Paystack checkout.',
        paymentRecorded: false,
      });
    }
    if (payment.status === 'VERIFIED') {
      return res.json({ success: true, status: 'SIMULATED', paymentRecorded: true, reference, payment: publicPaymentReceipt(payment) });
    }
    const transaction = {
      id: `SIM-${reference}`,
      status: 'success',
      domain: 'test',
      reference,
      amount: Number(payment.amountKobo),
      currency: 'NGN',
      customer: { email: String(payment.email || studentUser?.email || '') },
      gateway_response: 'EDOCASTI local simulation approved',
      paid_at: utcNowIso(),
      receipt_number: `SIM-RCP-${reference.replace(/[^A-Za-z0-9-]/g, '').slice(-32)}`,
    };
    const settlement = applyVerifiedPaymentToLedger({
      state,
      payment,
      student,
      feeItem,
      invoice,
      transaction,
      verifiedAt: utcNowIso(),
      verifiedBy: 'EDOCASTI backend simulation provider',
      consolidatedInvoice: Boolean(invoice && isConsolidatedGroupingInvoice(invoice)),
      provider: 'EDOCASTI_SIMULATION',
      channel: 'SIMULATION',
    });
    if (!settlement.ok) {
      restoreApplicationState(state, stateBefore);
      stateBefore = null;
      return res.status(409).json({ success: false, code: 'PAYMENT_RECONCILIATION_REQUIRED', message: settlement.message, paymentRecorded: false });
    }

    db.logAudit({
      action: 'SIMULATED_PAYMENT_VERIFIED',
      resource: 'FINANCE',
      userId: student.userId,
      userEmail: studentUser?.email || req.user.email,
      details: {
        reference,
        invoiceId: settlement.invoiceId,
        feeItemId: settlement.feeItemId,
        studentId: student.id,
        amount: settlement.amount,
        currency: 'NGN',
        simulation: true,
      },
    });
    await db.flushPendingWrites();
    stateBefore = null;
    return res.json({
      success: true,
      status: 'SIMULATED',
      paymentRecorded: true,
      reference,
      payment: publicPaymentReceipt(payment),
      message: 'SIMULATED PAYMENT ONLY: the local EDOCASTI ledger was updated; no external funds were received.',
    });
  } catch (error) {
    if (stateRef && stateBefore) restoreApplicationState(stateRef, stateBefore);
    console.error('[EDOCASTI] Simulated payment completion failed:', error instanceof Error ? error.message : 'Unknown error');
    return res.status(503).json({
      success: false,
      code: 'SIMULATED_PAYMENT_FAILED',
      message: 'The simulated payment could not be confirmed. The fee ledger has not been confirmed as updated.',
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
    if (!student) return res.status(404).json({success:false,message:'Student profile not found.'});
    if (db.getDatabaseAdapter() === 'postgres') {
      const attempt = await getPostgresPaystackAttempt(reference);
      if (!attempt || attempt.studentId !== String(student.id)) {
        return res.status(404).json({ success: false, message: 'Payment attempt not found.' });
      }
      if (attempt.status === 'VERIFIED') {
        return res.json({ success: true, status: 'VERIFIED', paymentRecorded: true, reference, message: 'Payment is already recorded in the PostgreSQL fee ledger.' });
      }
      if (attempt.status !== 'PENDING') {
        return res.status(409).json({ success: false, status: attempt.status, paymentRecorded: false, reference });
      }
      const transaction = await verifyPaystackTransaction(reference, config);
      const providerStatus = String(transaction.status || '').toLowerCase();
      if (providerStatus !== 'success') {
        if (providerStatus === 'failed' || providerStatus === 'abandoned') {
          await closePostgresPaystackAttempt(reference, providerStatus === 'failed' ? 'FAILED' : 'ABANDONED', String(req.user.id), req.ip);
        }
        return res.status(202).json({ success: true, status: providerStatus.toUpperCase() || 'PENDING', paymentRecorded: false, reference });
      }
      const result = await settleVerifiedPostgresPayment(reference, transaction, config.mode, String(student.id), req.ip);
      if (!result.ok) {
        return res.status(409).json({ success: false, code: 'PAYMENT_RECONCILIATION_REQUIRED', message: result.message, paymentRecorded: false });
      }
      return res.json({ success: true, status: 'VERIFIED', paymentRecorded: true, reference, payment: result.payment, message: result.message });
    }
    if (db.getDatabaseAdapter() === 'mysql') {
      const relationalAttempt=await getRelationalPaystackAttempt(reference);
      if(!relationalAttempt||String(relationalAttempt.student_id)!==String(student.id))return res.status(404).json({success:false,message:'Payment attempt not found.'});
      const relationalObligations = await getStudentFeesPg(String(student.id));
      const relationalFeeObligation = (relationalObligations as any[]).find(
        obligation => String(obligation.id) === String(relationalAttempt.obligation_id)
      );
      const isAcceptanceFee =
        String(relationalFeeObligation?.fee_code || '').toUpperCase() === 'ACCEPTANCE_FEE';
      if(relationalAttempt.status==='VERIFIED')return res.json({success:true,status:'VERIFIED',paymentRecorded:true,reference,isAcceptanceFee,message:'Payment is already recorded in the MySQL fee ledger.'});
      if(relationalAttempt.status!=='PENDING')return res.status(409).json({success:false,status:relationalAttempt.status,paymentRecorded:false,reference});
      const transaction=await verifyPaystackTransaction(reference,config);
      const providerStatus=String(transaction.status||'').toLowerCase();
      if(providerStatus!=='success'){
        if(providerStatus==='failed'||providerStatus==='abandoned')await closeRelationalPaystackAttempt(reference,providerStatus==='failed'?'FAILED':'ABANDONED');
        return res.status(202).json({success:true,status:providerStatus.toUpperCase()||'PENDING',paymentRecorded:false,reference});
      }
      const result=await settleVerifiedMysqlPayment(reference,transaction,config.mode,String(student.id));
      if(!result.ok)return res.status(409).json({success:false,code:'PAYMENT_RECONCILIATION_REQUIRED',message:result.message,paymentRecorded:false});
      return res.json({success:true,status:'VERIFIED',paymentRecorded:true,reference,isAcceptanceFee,payment:result.payment,message:result.message});
    }
    const attempt = (state.payments || []).find((payment: any) =>
      payment.reference === reference &&
      payment.provider === 'Paystack' &&
      student &&
      payment.studentId === student.id
    );
    if (!attempt) return res.status(404).json({ success: false, message: 'Payment attempt not found.' });
    if (attempt.status === 'VERIFIED') {
      const isAcceptanceAttempt =
        /acceptance/i.test(String(attempt.title || '')) ||
        String(attempt.feeItemId || '').startsWith('acceptance-');

      if (
        isAcceptanceAttempt &&
        db.getDatabaseAdapter() === 'sqlite' &&
        !attempt.relationalPaymentId
      ) {
        // The application ledger already says VERIFIED. Reconcile only the
        // missing relational payment; never replay fee-crediting logic.
        if (
          attempt.paymentMode &&
          String(attempt.paymentMode).toLowerCase() !== String(config.mode).toLowerCase()
        ) {
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: 'The payment mode does not match the configured Paystack mode. The existing verified ledger entry has not been changed.',
            paymentRecorded: true,
            relationalReconciled: false,
          });
        }

        const studentUser = getUserForStudent(state, student);
        if (!studentUser?.email) {
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: 'The student account email could not be confirmed. The existing verified ledger entry has not been changed.',
            paymentRecorded: true,
            relationalReconciled: false,
          });
        }

        let transaction: PaystackTransaction;
        try {
          transaction = await verifyPaystackTransaction(reference, config);
        } catch {
          return res.status(503).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: 'Paystack could not be reached to re-confirm this existing payment. The verified application-ledger entry remains unchanged.',
            paymentRecorded: true,
            relationalReconciled: false,
          });
        }

        if (String(transaction.status || '').toLowerCase() !== 'success') {
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: 'Paystack did not confirm a successful transaction. The existing verified application-ledger entry remains unchanged.',
            paymentRecorded: true,
            relationalReconciled: false,
          });
        }

        const validation = validatePaystackTransaction(transaction, {
          reference,
          amountKobo: Number(attempt.amountKobo),
          currency: 'NGN',
          email: String(attempt.email || studentUser.email),
          mode: config.mode,
        });

        if (!validation.ok) {
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: validation.reason,
            paymentRecorded: true,
            relationalReconciled: false,
          });
        }

        const providerTransactionId = Number(transaction.id);
        if (
          !Number.isSafeInteger(providerTransactionId) ||
          providerTransactionId <= 0 ||
          (
            attempt.providerTransactionId &&
            String(attempt.providerTransactionId) !== String(transaction.id)
          )
        ) {
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: 'The provider transaction ID does not match the existing verified payment.',
            paymentRecorded: true,
            relationalReconciled: false,
          });
        }

        try {
          const relationalResult = db.withSqliteTransaction((database) =>
            recordSqlitePaystackAcceptancePayment(database, {
              reference,
              studentId: String(student.id),
              amount: Number(attempt.amount),
              verifiedAt: String(attempt.verifiedAt || utcNowIso()),
              providerTransactionId,
              description: String(attempt.title || 'Admission Acceptance Fee'),
              session: student.session || student.academicSession
                ? String(student.session || student.academicSession)
                : null,
            })
          );

          attempt.relationalPaymentId = relationalResult.paymentId;
          attempt.relationalReceiptNumber = relationalResult.receiptNumber;
          db.saveState();
          await db.flushPendingWrites();
        } catch (error) {
          console.error(
            '[EDOCASTI] Acceptance Fee relational reconciliation failed:',
            error instanceof Error ? error.message : 'Unknown error'
          );
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
            message: 'The payment is verified in the application ledger, but its relational record could not be reconciled. No new fee obligation or allocation was created.',
            paymentRecorded: true,
            relationalReconciled: false,
          });
        }
      }

      return res.json({
        success: true,
        status: 'VERIFIED',
        paymentRecorded: true,
        reference,
        relationalReconciled: Boolean(attempt.relationalPaymentId),
        obligationId: attempt.obligationId || null,
        relationalPaymentId: attempt.relationalPaymentId || null,
        relationalReceiptNumber: attempt.relationalReceiptNumber || null,
        payment: publicPaymentReceipt(attempt),
      });
    }

    const transaction = await verifyPaystackTransaction(reference, config);
    if (String(transaction.status || '').toLowerCase() !== 'success') {
      if (['failed', 'abandoned'].includes(String(transaction.status || '').toLowerCase())) {
        attempt.status = String(transaction.status || '').toLowerCase() === 'abandoned' ? 'ABANDONED' : 'FAILED';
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
    return res.json({
      success: true,
      status: 'VERIFIED',
      paymentRecorded: true,
      reference,
      obligationId: verifiedPayment?.obligationId || null,
      relationalPaymentId: verifiedPayment?.relationalPaymentId || null,
      relationalReceiptNumber: verifiedPayment?.relationalReceiptNumber || null,
      payment: verifiedPayment ? publicPaymentReceipt(verifiedPayment) : undefined,
      message: result.message,
    });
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

    if (db.getDatabaseAdapter() === 'mysql') {
      const relationalAttempt=await getRelationalPaystackAttempt(reference);
      if(!relationalAttempt)return res.status(200).json({success:true,received:true,processed:false,reason:'No matching MySQL Paystack attempt.'});
      if(relationalAttempt.status==='VERIFIED')return res.status(200).json({success:true,received:true,processed:true,alreadyProcessed:true});
      if(relationalAttempt.status!=='PENDING')return res.status(200).json({success:true,received:true,processed:false,reason:'Attempt is closed.'});
      const transaction=await verifyPaystackTransaction(reference,config);
      if(String(transaction.status||'').toLowerCase()!=='success'){
        const providerStatus=String(transaction.status||'').toLowerCase();
        if(providerStatus==='failed'||providerStatus==='abandoned')await closeRelationalPaystackAttempt(reference,providerStatus==='failed'?'FAILED':'ABANDONED');
        return res.status(200).json({success:true,received:true,processed:false,reason:'Provider verification is not yet successful.'});
      }
      const result=await settleVerifiedMysqlPayment(reference,transaction,config.mode);
      if(!result.ok){console.error('[EDOCASTI] MySQL Paystack webhook reconciliation required:',result.message);return res.status(200).json({success:true,received:true,processed:false,reason:'Manual reconciliation required.'});}
      return res.status(200).json({success:true,received:true,processed:true,alreadyProcessed:Boolean(result.alreadyProcessed)});
    }

    if (db.getDatabaseAdapter() === 'postgres') {
      const attempt = await getPostgresPaystackAttempt(reference);
      if (!attempt) {
        return res.status(200).json({
          success: true,
          received: true,
          processed: false,
          reason: 'No matching PostgreSQL Paystack attempt.',
        });
      }
      if (attempt.status === 'VERIFIED') {
        return res.status(200).json({
          success: true,
          received: true,
          processed: true,
          alreadyProcessed: true,
        });
      }
      if (attempt.status !== 'PENDING') {
        return res.status(200).json({
          success: true,
          received: true,
          processed: false,
          reason: 'Attempt is closed.',
        });
      }

      // The signed webhook is only a notification. Independently verify the
      // transaction with Paystack before accepting any payment evidence.
      const transaction = await verifyPaystackTransaction(reference, config);
      if (String(transaction.status || '').toLowerCase() !== 'success') {
        return res.status(200).json({
          success: true,
          received: true,
          processed: false,
          reason: 'Provider verification is not yet successful.',
        });
      }
      const result = await settleVerifiedPostgresPayment(reference, transaction, config.mode);
      if (!result.ok) {
        console.error('[EDOCASTI] PostgreSQL Paystack webhook reconciliation required:', result.message);
        return res.status(200).json({
          success: true,
          received: true,
          processed: false,
          reason: 'Manual reconciliation required.',
        });
      }
      return res.status(200).json({
        success: true,
        received: true,
        processed: true,
        alreadyProcessed: Boolean(result.alreadyProcessed),
      });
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
