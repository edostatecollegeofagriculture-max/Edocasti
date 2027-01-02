import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import {
  authenticateToken,
  type AuthenticatedRequest,
} from '../auth';
import { db, utcNowIso } from '../db';
import {
  createPaystackReference,
  getPaystackConfig,
  initializePaystackTransaction,
  toPaystackKobo,
} from '../services/paystack';
import {
  isPaymentProviderAdapterSupported,
  isSimulationPaymentEnabled,
} from '../services/paymentProviderMode';
import {
  closeRelationalPaystackAttempt,
  createRelationalPaystackAttempt,
  updateRelationalPaystackCheckout,
} from '../services/fees';
import {
  buildClearanceFormData,
  ClearanceError,
  evaluateStudentClearance,
  getOrCreateClearanceRecord,
  resolveAcceptanceFeeForStudent,
} from '../services/studentClearance';
import { generateStudentClearancePdf } from '../services/studentClearancePdf';
import { sendJsonAfterPersistence } from './persistenceResponse';
import { postgresClearanceRepository } from '../persistence/postgresClearanceRepository';
import {
  createOrReusePostgresPaystackAttempt,
  updatePostgresPaystackAttemptCheckout,
  closePostgresPaystackAttempt,
} from '../services/postgresPaystackRepository';

const studentClearanceRouter = Router();

const initializationLocks = new Set<string>();

function studentForUser(state: Record<string, any>, userId: string) {
  return (state.students || []).find(
    (student: any) => String(student.userId) === String(userId)
  );
}

function userForStudent(state: Record<string, any>, student: Record<string, any>) {
  return (state.users || []).find(
    (user: any) => String(user.id) === String(student.userId)
  );
}

async function persistPostgresPendingClearancePayment(
  student: Record<string, any>,
  attempt: { reference: string; obligationId: string },
  actorUserId: string,
  ipAddress: string,
): Promise<void> {
  const existing = await postgresClearanceRepository.findClearanceRecord(String(student.id));
  if (String(existing?.status || '').toUpperCase() === 'REVOKED') {
    throw new ClearanceError('This clearance has been revoked.', 'CLEARANCE_REVOKED', 409);
  }
  const clearanceState = { studentClearances: existing ? [existing] : [] };
  const record = getOrCreateClearanceRecord(clearanceState, student, 'PAYMENT_REQUIRED');
  record.paymentStatus = 'PENDING';
  record.paymentReference = attempt.reference;
  record.paymentInitializedAt = utcNowIso();
  record.acceptanceFeeObligationId = attempt.obligationId;
  await postgresClearanceRepository.saveClearanceRecord(record, {
    actorUserId,
    action: 'CLEARANCE_ACCEPTANCE_FEE_PAYMENT_INITIALIZED',
    details: {
      studentId: String(student.id),
      obligationId: attempt.obligationId,
      reference: attempt.reference,
    },
    ipAddress,
  });
}

function clientIp(req: AuthenticatedRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded)
    ? forwarded[0]
    : forwarded || req.ip || 'unknown';
  return String(raw).split(',')[0].trim();
}

async function sendClearanceJson(
  res: Response,
  body: unknown,
  statusCode?: number,
): Promise<Response> {
  if (db.getDatabaseAdapter() === 'postgres') {
    return res.status(statusCode ?? res.statusCode).json(body);
  }
  return sendJsonAfterPersistence(res, body, statusCode);
}

function sendClearanceError(res: Response, error: unknown) {
  if (error instanceof ClearanceError) {
    return res.status(error.statusCode).json({
      success: false,
      code: error.code,
      message: error.message,
    });
  }
  console.error(
    '[EDOCASTI] Student clearance operation failed:',
    error instanceof Error ? error.message : 'Unknown error'
  );
  return res.status(503).json({
    success: false,
    code: 'CLEARANCE_UNAVAILABLE',
    message: 'Post-admission clearance is temporarily unavailable.',
  });
}

async function initializeClearancePayment(
  req: AuthenticatedRequest,
  res: Response
) {
  let lockKey: string | null = null;

  try {
    if (req.user?.role !== 'STUDENT') {
      return res.status(403).json({
        success: false,
        code: 'STUDENT_ACCOUNT_REQUIRED',
        message: 'Only the authenticated student account may initiate clearance payment.',
      });
    }
    if (isSimulationPaymentEnabled()) {
      return res.status(410).json({
        success: false,
        code: 'CLEARANCE_SIMULATION_RETIRED',
        message:
          'Acceptance-fee simulation is retired. Use verified Paystack checkout.',
      });
    }
    if (!isPaymentProviderAdapterSupported(process.env, db.getDatabaseAdapter())) {
      return res.status(503).json({
        success: false,
        code: 'PAYMENT_PROVIDER_ADAPTER_UNSUPPORTED',
        message: 'This database adapter does not support verified Paystack checkout.',
      });
    }
    const config = getPaystackConfig();
    if (!config.enabled) {
      return res.status(503).json({
        success: false,
        code: 'PAYSTACK_NOT_CONFIGURED',
        message: 'Paystack is not enabled for this environment.',
      });
    }

    const idempotencyKey = String(
      req.headers['idempotency-key'] || ''
    ).trim();
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'A valid Idempotency-Key is required.',
      });
    }

    const state = db.getDatabaseAdapter() === 'postgres' ? {} : db.getState();
    const postgresContext = db.getDatabaseAdapter() === 'postgres'
      ? await postgresClearanceRepository.findContextByUserId(req.user.id)
      : null;
    const student = db.getDatabaseAdapter() === 'postgres'
      ? postgresContext?.student
      : studentForUser(state, req.user.id);
    if (!student) {
      return res.status(404).json({
        success: false,
        code: 'STUDENT_NOT_FOUND',
        message: 'Student profile not found.',
      });
    }
    const user = db.getDatabaseAdapter() === 'postgres'
      ? postgresContext?.user
      : userForStudent(state, student);
    if (db.getDatabaseAdapter() === 'postgres' &&
        (!postgresContext?.application ||
         String(postgresContext.application.status || '').toUpperCase() !== 'ACCEPTED' ||
         String(postgresContext.application.admissionDecisionStatus || '').toUpperCase() !== 'ADMITTED')) {
      return res.status(409).json({
        success: false,
        code: 'NOT_ACCEPTED',
        message: 'This account is not linked to an accepted admission decision.',
      });
    }
    if (db.getDatabaseAdapter() === 'postgres' &&
        String(postgresContext?.clearanceRecord?.status || '').toUpperCase() === 'REVOKED') {
      return res.status(409).json({
        success: false,
        code: 'CLEARANCE_REVOKED',
        message: 'This clearance has been revoked.',
      });
    }
    if (!user?.email) {
      return res.status(400).json({
        success: false,
        code: 'STUDENT_EMAIL_MISSING',
        message: 'A valid student email address is required.',
      });
    }

    const resolution = await resolveAcceptanceFeeForStudent(state, student);
    const outstanding = resolution.obligationBalance;
    if (!Number.isFinite(outstanding) || outstanding <= 0) {
      return res.status(409).json({
        success: false,
        code: 'ACCEPTANCE_FEE_ALREADY_SETTLED',
        message: 'The acceptance-fee obligation has no outstanding balance.',
      });
    }

    if (db.getDatabaseAdapter() !== 'postgres') {
      lockKey = `clearance:${String(student.id)}:${resolution.obligationId}`;
    }
    if (lockKey && initializationLocks.has(lockKey)) {
      lockKey = null;
      return res.status(409).json({
        success: false,
        code: 'CLEARANCE_CHECKOUT_IN_PROGRESS',
        message:
          'Acceptance-fee checkout is already being initialized. Retry shortly.',
      });
    }
    if (lockKey) initializationLocks.add(lockKey);

    const amountKobo = toPaystackKobo(outstanding);
    const reference = createPaystackReference();

    if (db.getDatabaseAdapter() === 'postgres') {
      const created = await createOrReusePostgresPaystackAttempt({
        reference,
        idempotencyKey,
        studentId: String(student.id),
        actorUserId: req.user.id,
        obligationId: resolution.obligationId,
        email: String(user.email),
        amount: outstanding,
        mode: config.mode,
        ipAddress: clientIp(req),
      });
      const attempt = created.attempt;
      if (created.reused) {
        if (!attempt.authorizationUrl) {
          return res.status(409).json({
            success: false,
            code: 'CLEARANCE_CHECKOUT_PENDING',
            message: 'The existing checkout is still being initialized. Retry shortly.',
          });
        }
        await persistPostgresPendingClearancePayment(student, attempt, req.user.id, clientIp(req));
        return res.json({
          success: true,
          authorizationUrl: attempt.authorizationUrl,
          reference: attempt.reference,
          amount: attempt.amount,
          currency: 'NGN',
          mode: attempt.mode,
          reusedPendingAttempt: true,
        });
      }
      try {
        const checkout = await initializePaystackTransaction(
          { email: String(user.email), amountKobo, reference: attempt.reference, studentId: String(student.id) },
          config
        );
        await updatePostgresPaystackAttemptCheckout(
          attempt.reference, checkout.authorizationUrl, checkout.accessCode || null
        );
        await persistPostgresPendingClearancePayment(student, attempt, req.user.id, clientIp(req));
        return res.status(201).json({
          success: true,
          authorizationUrl: checkout.authorizationUrl,
          reference: attempt.reference,
          amount: outstanding,
          currency: 'NGN',
          mode: config.mode,
        });
      } catch (error) {
        await closePostgresPaystackAttempt(attempt.reference, 'FAILED', req.user.id, clientIp(req)).catch(
          (closeError) => console.error('[EDOCASTI] Failed to close the PostgreSQL clearance attempt:', closeError instanceof Error ? closeError.message : 'Unknown close error')
        );
        throw error;
      }
    }

    if (db.getDatabaseAdapter() === 'mysql') {
      const attempt = await createRelationalPaystackAttempt({
        reference,
        idempotencyKey,
        studentId: String(student.id),
        obligationId: resolution.obligationId,
        email: String(user.email),
        amount: outstanding,
        mode: config.mode,
        authorizationUrl: null,
        accessCode: null,
      });
      if (attempt.reused) {
        if (!attempt.authorizationUrl) {
          return res.status(409).json({
            success: false,
            code: 'CLEARANCE_CHECKOUT_PENDING',
            message:
              'The existing checkout is still being initialized. Retry shortly.',
          });
        }
        return res.json({
          success: true,
          authorizationUrl: attempt.authorizationUrl,
          reference: attempt.reference,
          amount: attempt.amount,
          currency: 'NGN',
          mode: attempt.mode,
          reusedPendingAttempt: true,
        });
      }
      try {
        const checkout = await initializePaystackTransaction(
          {
            email: String(user.email),
            amountKobo,
            reference: attempt.reference,
            studentId: String(student.id),
          },
          config
        );
        await updateRelationalPaystackCheckout(
          attempt.reference,
          checkout.authorizationUrl,
          checkout.accessCode || null
        );
        return res.status(201).json({
          success: true,
          authorizationUrl: checkout.authorizationUrl,
          reference: attempt.reference,
          amount: outstanding,
          currency: 'NGN',
          mode: config.mode,
        });
      } catch (error) {
        await closeRelationalPaystackAttempt(attempt.reference, 'FAILED').catch(
          (closeError) => {
            console.error(
              '[EDOCASTI] Failed to close the abandoned relational clearance attempt:',
              closeError instanceof Error
                ? closeError.message
                : 'Unknown close error'
            );
          }
        );
        throw error;
      }
    }

    const existingIdempotent = (state.payments || []).find(
      (payment: any) =>
        payment.provider === 'Paystack' &&
        payment.studentId === student.id &&
        payment.idempotencyKey === idempotencyKey
    );
    if (existingIdempotent) {
      const sameTarget =
        existingIdempotent.feeItemId === `acceptance-${String(student.id)}` ||
        existingIdempotent.feeItemId === resolution.obligationId ||
        existingIdempotent.obligationId === resolution.obligationId;
      if (!sameTarget) {
        return res.status(409).json({
          success: false,
          code: 'IDEMPOTENCY_TARGET_MISMATCH',
          message:
            'This Idempotency-Key was already used for a different fee item.',
        });
      }
      if (existingIdempotent.status === 'PENDING') {
        return res.json({
          success: true,
          authorizationUrl: existingIdempotent.authorizationUrl || undefined,
          reference: existingIdempotent.reference,
          amount: existingIdempotent.amount,
          currency: 'NGN',
          mode: existingIdempotent.paymentMode || config.mode,
          reusedPendingAttempt: true,
        });
      }
      return res.status(409).json({
        success: false,
        code: 'IDEMPOTENCY_ALREADY_SETTLED',
        message:
          'This idempotent clearance payment request has already been settled or closed.',
      });
    }

    const pending = (state.payments || []).find(
      (payment: any) =>
        payment.provider === 'Paystack' &&
        payment.studentId === student.id &&
        payment.status === 'PENDING' &&
        (payment.feeItemId === `acceptance-${String(student.id)}` ||
          payment.feeItemId === resolution.obligationId ||
          payment.obligationId === resolution.obligationId)
    );
    if (pending) {
      if (toPaystackKobo(Number(pending.amount)) !== amountKobo) {
        return res.status(409).json({
          success: false,
          code: 'CLEARANCE_PENDING_AMOUNT_MISMATCH',
          message:
            'A pending checkout exists for a different acceptance-fee balance.',
        });
      }
      return res.json({
        success: true,
        authorizationUrl: pending.authorizationUrl || undefined,
        reference: pending.reference,
        amount: pending.amount,
        currency: 'NGN',
        mode: pending.paymentMode || config.mode,
        reusedPendingAttempt: true,
      });
    }

    const checkout = await initializePaystackTransaction(
      {
        email: String(user.email),
        amountKobo,
        reference,
        studentId: String(student.id),
      },
      config
    );
    const payment = {
      id: `pay-${crypto.randomUUID()}`,
      reference,
      invoiceId: null,
      feeItemId: `acceptance-${String(student.id)}`,
      obligationId: resolution.obligationId,
      studentId: String(student.id),
      title: resolution.feeName,
      amount: outstanding,
      amountKobo,
      currency: 'NGN',
      email: String(user.email),
      channel: 'Paystack',
      provider: 'Paystack',
      status: 'PENDING',
      authorizationUrl: checkout.authorizationUrl,
      accessCode: checkout.accessCode || null,
      idempotencyKey,
      paymentMode: config.mode,
      createdAt: utcNowIso(),
    };
    if (!Array.isArray(state.payments)) state.payments = [];
    state.payments.unshift(payment);

    const record = getOrCreateClearanceRecord(
      state,
      student,
      'PAYMENT_REQUIRED'
    );
    record.paymentStatus = 'PENDING';
    record.paymentReference = reference;
    record.paymentInitializedAt = utcNowIso();
    record.acceptanceFeeObligationId = resolution.obligationId;

    db.logAudit({
      action: 'CLEARANCE_ACCEPTANCE_FEE_PAYMENT_INITIALIZED',
      resource: 'STUDENT_CLEARANCE',
      userId: req.user.id,
      userEmail: req.user.email,
      details: {
        studentId: String(student.id),
        obligationId: resolution.obligationId,
        reference,
        amount: outstanding,
        currency: 'NGN',
      },
      ipAddress: clientIp(req),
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
    return sendClearanceError(res, error);
  } finally {
    if (lockKey) initializationLocks.delete(lockKey);
  }
}

studentClearanceRouter.post(
  '/initiate',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const state = db.getDatabaseAdapter() === 'postgres' ? {} : db.getState();
      const evaluation = await evaluateStudentClearance(state, req.user!);
      if (
        evaluation.status === 'CONFIGURATION_ERROR' ||
        evaluation.status === 'INCOMPLETE_STUDENT' ||
        evaluation.status === 'NOT_ACCEPTED'
      ) {
        const status =
          evaluation.status === 'INCOMPLETE_STUDENT'
            ? 422
            : evaluation.status === 'CONFIGURATION_ERROR'
              ? 409
              : 409;
        res.status(status);
        return await sendClearanceJson(res, {
          success: false,
          code: evaluation.status,
          message: evaluation.message,
          eligibility: evaluation,
        });
      }

      const clearanceState = db.getDatabaseAdapter() === 'postgres'
        ? { studentClearances: evaluation.clearanceRecord ? [evaluation.clearanceRecord] : [] }
        : state;
      let record = getOrCreateClearanceRecord(
        clearanceState,
        evaluation.student,
        evaluation.eligible ? 'ELIGIBLE' : 'PAYMENT_REQUIRED'
      );
      if (evaluation.eligible) {
        record.eligibleAt = record.eligibleAt || utcNowIso();
        record.paymentReference = evaluation.payment?.reference || null;
        record.paymentVerifiedAt = evaluation.payment?.verifiedAt || null;
      } else {
        record.paymentStatus = 'PENDING';
      }
      const auditDetails = {
        studentId: String(evaluation.student.id),
        status: evaluation.status,
        acceptanceFeeAmount: evaluation.acceptanceFee?.amount || null,
      };
      if (db.getDatabaseAdapter() === 'postgres') {
        record = await postgresClearanceRepository.saveClearanceRecord(record, {
          actorUserId: req.user!.id,
          action: 'POST_ADMISSION_CLEARANCE_INITIATED',
          details: auditDetails,
          ipAddress: clientIp(req),
        });
      } else {
        db.saveState();
        db.logAudit({
          action: 'POST_ADMISSION_CLEARANCE_INITIATED',
          resource: 'STUDENT_CLEARANCE',
          userId: req.user!.id,
          userEmail: req.user!.email,
          details: auditDetails,
          ipAddress: clientIp(req),
        });
      }
      return await sendClearanceJson(res, {
        success: true,
        eligibility: evaluation,
        clearance: record,
      });
    } catch (error) {
      return sendClearanceError(res, error);
    }
  }
);

studentClearanceRouter.get(
  '/eligibility',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const evaluation = await evaluateStudentClearance(
        db.getDatabaseAdapter() === 'postgres' ? {} : db.getState(),
        req.user!
      );
      return res.json({
        success: true,
        eligibility: evaluation,
      });
    } catch (error) {
      return sendClearanceError(res, error);
    }
  }
);

studentClearanceRouter.post(
  '/paystack/initialize',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) =>
    initializeClearancePayment(req, res)
);

studentClearanceRouter.get(
  '/eligibility-form',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const state = db.getDatabaseAdapter() === 'postgres' ? {} : db.getState();
      const evaluation = await evaluateStudentClearance(state, req.user!);
      if (!evaluation.eligible) {
        res.status(409);
        return await sendClearanceJson(res, {
          success: false,
          code: 'CLEARANCE_NOT_ELIGIBLE',
          message: evaluation.message,
          eligibility: evaluation,
        });
      }
      const clearanceState = db.getDatabaseAdapter() === 'postgres'
        ? { studentClearances: evaluation.clearanceRecord ? [evaluation.clearanceRecord] : [] }
        : state;
      const record = getOrCreateClearanceRecord(clearanceState, evaluation.student, 'ELIGIBLE');
      if (String(record.status).toUpperCase() === 'ISSUED' && !record.formSnapshot) {
        return res.status(409).json({
          success: false,
          code: 'CLEARANCE_HISTORICAL_SNAPSHOT_UNAVAILABLE',
          message: 'This clearance was issued before a complete form snapshot was stored. It cannot be regenerated from current student data.',
        });
      }
      const form = String(record.status).toUpperCase() === 'ISSUED' && record.formSnapshot
        ? record.formSnapshot
        : buildClearanceFormData(state, evaluation, record);
      record.eligibleAt = record.eligibleAt || utcNowIso();
      record.paymentReference = evaluation.payment?.reference || null;
      record.paymentVerifiedAt = evaluation.payment?.verifiedAt || null;
      record.documentReference = form.documentReference;
      const auditDetails = {
        studentId: String(evaluation.student.id),
        clearanceReference: record.clearanceReference,
        documentReference: form.documentReference,
      };
      if (db.getDatabaseAdapter() === 'postgres') {
        await postgresClearanceRepository.saveClearanceRecord(record, {
          actorUserId: req.user!.id,
          action: 'CLEARANCE_ELIGIBILITY_FORM_ACCESSED',
          details: auditDetails,
          ipAddress: clientIp(req),
        });
      } else {
        db.saveState();
        db.logAudit({
          action: 'CLEARANCE_ELIGIBILITY_FORM_ACCESSED',
          resource: 'STUDENT_CLEARANCE',
          userId: req.user!.id,
          userEmail: req.user!.email,
          details: auditDetails,
          ipAddress: clientIp(req),
        });
      }
      return await sendClearanceJson(res, {
        success: true,
        form,
      });
    } catch (error) {
      return sendClearanceError(res, error);
    }
  }
);

studentClearanceRouter.get(
  '/eligibility-form/pdf',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const state = db.getDatabaseAdapter() === 'postgres' ? {} : db.getState();
      const evaluation = await evaluateStudentClearance(state, req.user!);
      if (!evaluation.eligible) {
        return res.status(409).json({
          success: false,
          code: 'CLEARANCE_NOT_ELIGIBLE',
          message: evaluation.message,
          eligibility: evaluation,
        });
      }
      const clearanceState = db.getDatabaseAdapter() === 'postgres'
        ? { studentClearances: evaluation.clearanceRecord ? [evaluation.clearanceRecord] : [] }
        : state;
      const record = getOrCreateClearanceRecord(clearanceState, evaluation.student, 'ELIGIBLE');
      if (String(record.status).toUpperCase() === 'ISSUED' && !record.formSnapshot) {
        return res.status(409).json({
          success: false,
          code: 'CLEARANCE_HISTORICAL_SNAPSHOT_UNAVAILABLE',
          message: 'This clearance was issued before a complete form snapshot was stored. It cannot be regenerated from current student data.',
        });
      }
      const form = String(record.status).toUpperCase() === 'ISSUED' && record.formSnapshot
        ? record.formSnapshot
        : buildClearanceFormData(state, evaluation, record);
      const pdf = await generateStudentClearancePdf(form);
      record.eligibleAt = record.eligibleAt || utcNowIso();
      record.paymentReference = evaluation.payment?.reference || null;
      record.paymentVerifiedAt = evaluation.payment?.verifiedAt || null;
      record.status = 'ISSUED';
      record.issuedAt = record.issuedAt || utcNowIso();
      record.documentReference = form.documentReference;
      record.pdfGeneratedAt = utcNowIso();
      record.formSnapshot = form;
      const auditDetails = {
        studentId: String(evaluation.student.id),
        clearanceReference: record.clearanceReference,
        documentReference: form.documentReference,
        paymentReference: evaluation.payment?.reference || null,
      };
      if (db.getDatabaseAdapter() === 'postgres') {
        await postgresClearanceRepository.saveClearanceRecord(record, {
          actorUserId: req.user!.id,
          action: 'CLEARANCE_ELIGIBILITY_FORM_PDF_GENERATED',
          details: auditDetails,
          ipAddress: clientIp(req),
        });
      } else {
        db.saveState();
        db.logAudit({
          action: 'CLEARANCE_ELIGIBILITY_FORM_PDF_GENERATED',
          resource: 'STUDENT_CLEARANCE',
          userId: req.user!.id,
          userEmail: req.user!.email,
          details: auditDetails,
          ipAddress: clientIp(req),
        });
      }
      if (db.getDatabaseAdapter() !== 'postgres') await db.flushPendingWrites();

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${String(req.query.download).toLowerCase() === '1' ? 'attachment' : 'inline'}; filename="${form.documentReference.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`
      );
      res.setHeader('Content-Length', String(pdf.length));
      return res.status(200).send(pdf);
    } catch (error) {
      return sendClearanceError(res, error);
    }
  }
);

export default studentClearanceRouter;
