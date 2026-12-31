import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import {
  authenticateToken,
  requireRoles,
  type AuthenticatedRequest,
} from '../auth';
import { db, utcNowIso } from '../db';
import {
  hasStudentPaidAcceptanceFee,
  resolveAcceptanceFeeAmount,
} from '../services/acceptanceFee';
import { resolveDocumentCatalogFeeSafe, getStudentFeesPg, createRelationalDocumentFeeObligation, getRelationalDocumentRequests, getRelationalDocumentRequestByDocumentId, markRelationalDocumentRequestIssued } from '../services/fees';
import { sendJsonAfterPersistence } from './persistenceResponse';
import {
  computeHonoursClassFromCgpa,
  reassessAndSyncNdGraduation,
} from '../services/progression';
import {
  evaluateDocumentPaymentGate,
  reconcileStudentInvoicesAndPayments,
} from '../services/studentFinance';

const documentsV2Router = Router();

function clientIp(req: AuthenticatedRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || 'unknown';
  return String(raw).split(',')[0].trim();
}

documentsV2Router.get(
  '/',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (_req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    if (db.getDatabaseAdapter() === 'mysql') {
      const docs = [];
      for (const doc of (state.issuedDocuments || [])) {
        const request = await getRelationalDocumentRequestByDocumentId(String(doc.id));
        docs.push({ ...doc, paymentStatus: request && Number(request.balance) <= 0 ? 'PAID' : 'UNPAID', documentRequestStatus: request?.request_status || 'MISSING' });
      }
      return res.json({ success: true, documents: docs });
    }
    const docs = (state.issuedDocuments || []).map((doc: any) => {
      const inv = (state.invoices || []).find((i: any) => i.id === doc.invoiceId);
      const publishedResults = (state.results || [])
        .filter((r: any) => r.studentId === doc.studentId && r.status === 'PUBLISHED')
        .map((r: any) => {
          const crs = (state.courses || []).find((c: any) => c.id === r.courseId);
          return {
            ...r,
            courseCode: crs ? crs.code : r.courseId,
            courseTitle: crs ? crs.title : 'Course',
            creditUnits: crs ? (crs.creditUnits ?? 3) : 3,
          };
        });
      return {
        ...doc,
        paymentStatus: inv ? inv.status || 'UNPAID' : 'UNPAID',
        resultsSnapshot: publishedResults,
      };
    });
    return res.json({ success: true, documents: docs });
  }
);

documentsV2Router.get(
  '/eligibility/:studentId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const studentId = String(req.params.studentId || '').trim();
    const rawType = String(req.query.type || 'TRANSCRIPT').toUpperCase();
      if (!['TRANSCRIPT', 'FINAL_CERTIFICATE', 'STATEMENT_OF_RESULT'].includes(rawType)) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Document type must be TRANSCRIPT, FINAL_CERTIFICATE or STATEMENT_OF_RESULT.',
        });
      }
      const docType = rawType as 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT';

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === studentId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }
    if (db.getDatabaseAdapter() === 'mysql') {
      const actor = req.user!;
      const gradSync = reassessAndSyncNdGraduation(state, studentId, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: 'REGISTRAR_DOCUMENT_ELIGIBILITY_CHECK',
      });
      if (gradSync.changed) db.saveState();
      const catalogResolution = await resolveDocumentCatalogFeeSafe(docType);
      const [obligations, requests] = await Promise.all([
        getStudentFeesPg(studentId) as Promise<any[]>,
        getRelationalDocumentRequests(studentId, docType),
      ]);
      const blockingItems = obligations.filter((item: any) =>
        String(item.fee_category_snapshot) === 'COMPULSORY' &&
        String(item.source) !== 'DOCUMENT_REQUEST' &&
        Number(item.balance) > 0
      );
      const acceptance = obligations.find((item: any) => String(item.fee_code || '') === 'ACCEPTANCE_FEE');
      if (docType === 'FINAL_CERTIFICATE' && (!acceptance || Number(acceptance.balance) > 0)) {
        blockingItems.push({
          id: acceptance?.id || 'ACCEPTANCE_FEE',
          fee_name_snapshot: acceptance?.fee_name_snapshot || 'Admission Acceptance Fee',
          session: acceptance?.session || student.sessionAdmitted || state.settings?.currentSession || '',
          amount_due: Number(acceptance?.amount_due || 0),
          amount_paid: Number(acceptance?.amount_paid || 0),
          balance: Number(acceptance?.balance ?? acceptance?.amount_due ?? 0),
        });
      }
      const existingDocument = (state.issuedDocuments || []).find((item: any) =>
        item.studentId === studentId && item.type === docType
      ) || null;
      const request = requests.find((item: any) =>
        ['PENDING_PAYMENT', 'PAID', 'ISSUED'].includes(String(item.request_status))
      ) || null;
      const documentFeeStatus = request
        ? Number(request.balance) <= 0 ? 'PAID' : Number(request.amount_paid) > 0 ? 'PARTIAL' : 'UNPAID'
        : 'NOT_YET_ISSUED';
      return await sendJsonAfterPersistence(res, {
        success: true,
        studentId,
        docType,
        alreadyIssued: Boolean(existingDocument),
        existingDocument,
        currentStage: gradSync.eligibility.currentStage,
        progressionStatus: gradSync.eligibility.progressionStatus,
        graduationEligible: gradSync.eligibility.eligible,
        certificateAllowed: gradSync.eligibility.currentStage === 'GRADUATED',
        graduationClass: gradSync.eligibility.graduationClass,
        graduationDate: gradSync.eligibility.graduationDate,
        graduationSession: gradSync.eligibility.graduationSession,
        graduationApprovedBy: gradSync.eligibility.graduationApprovedBy || student.graduationApprovedBy || null,
        blockedGraduationReason: gradSync.eligibility.blockedReason,
        nonGraduatingReasons: gradSync.eligibility.nonGraduatingReasons,
        paymentGate: {
          eligible: blockingItems.length === 0 && catalogResolution.ok,
          blockingItems: blockingItems.map((item: any) => ({ id: item.id, title: item.fee_name_snapshot, session: item.session, amountDue: Number(item.amount_due), amountPaid: Number(item.amount_paid), balanceRemaining: Number(item.balance), sourceType: 'OBLIGATION', sourceId: item.id })),
          pendingVerificationItems: [],
          existingDocumentInvoice: null,
          documentRequest: request ? { id: request.request_id, documentId: request.document_id, obligationId: request.fee_obligation_id, status: request.request_status, balance: Number(request.balance) } : null,
          documentFeeStatus,
          documentFeeAmount: request ? Number(request.amount_snapshot) : catalogResolution.ok ? catalogResolution.amount : null,
          documentFeeCode: catalogResolution.ok ? catalogResolution.feeCode : catalogResolution.feeCode,
          documentFeeCatalogItemId: catalogResolution.ok ? catalogResolution.feeCatalogItemId : null,
          documentFeeName: catalogResolution.ok ? catalogResolution.feeName : null,
          documentFeeSource: 'BURSARY_FEE_CATALOG',
          documentFeeError: catalogResolution.ok ? null : catalogResolution.message,
          documentFeeErrorCode: catalogResolution.ok ? null : catalogResolution.errorCode,
          statusLines: [
            ...blockingItems.map((item: any) => `Outstanding applicable fee: ${item.fee_name_snapshot} – ₦${Number(item.balance).toLocaleString('en-NG')}`),
            request ? `Document fee: ₦${Number(request.amount_snapshot).toLocaleString('en-NG')} – ${documentFeeStatus}` : 'Document fee request has not yet been created.',
          ],
          totalApplicableAll: obligations.reduce((sum: number, item: any) => sum + Number(item.amount_due || 0), 0),
          totalPaidAll: obligations.reduce((sum: number, item: any) => sum + Number(item.amount_paid || 0), 0),
          totalWaivedAll: 0,
          totalOutstandingAll: obligations.reduce((sum: number, item: any) => sum + Number(item.balance || 0), 0),
          totalOutstandingCompulsory: blockingItems.reduce((sum: number, item: any) => sum + Number(item.balance || 0), 0),
          idCardEligible: blockingItems.length === 0,
        },
      });
    }

    const actor = req.user!;
    const gradSync = reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'REGISTRAR_DOCUMENT_ELIGIBILITY_CHECK',
    });
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (gradSync.changed || rec.changed) {
      db.saveState();
    }

    const catalogResolution = await resolveDocumentCatalogFeeSafe(docType);
const gate = evaluateDocumentPaymentGate(state, student, docType, catalogResolution);
    const existingDoc = (state.issuedDocuments || []).find(
      (d: any) => d.studentId === studentId && d.type === docType
    );

    return await sendJsonAfterPersistence(res, {
      success: true,
      studentId,
      docType,
      alreadyIssued: Boolean(existingDoc),
      existingDocument: existingDoc || null,
      currentStage: gradSync.eligibility.currentStage,
      progressionStatus: gradSync.eligibility.progressionStatus,
      graduationEligible: gradSync.eligibility.eligible,
      certificateAllowed: gradSync.eligibility.currentStage === 'GRADUATED',
      graduationClass: gradSync.eligibility.graduationClass,
      graduationDate: gradSync.eligibility.graduationDate,
      graduationSession: gradSync.eligibility.graduationSession,
      graduationApprovedBy:
        gradSync.eligibility.graduationApprovedBy || student.graduationApprovedBy || null,
      blockedGraduationReason:
        gradSync.eligibility.currentStage !== 'GRADUATED' && gradSync.eligibility.eligible
          ? 'Final certificate can only be issued to graduated students. Student has met all academic graduation requirements — approve graduation in Registrar: Academic Progression → Graduation Review first.'
          : gradSync.eligibility.blockedReason,
      nonGraduatingReasons: gradSync.eligibility.nonGraduatingReasons,
      paymentGate: {
        eligible: gate.eligible,
        blockingItems: gate.blockingItems,
        pendingVerificationItems: gate.pendingVerificationItems,
        existingDocumentInvoice: gate.existingDocumentInvoice,
        documentFeeStatus: gate.documentFeeStatus,
        documentFeeAmount: gate.documentFeeAmount,
        documentFeeCode: gate.documentFeeCode,
        documentFeeCatalogItemId: gate.documentFeeCatalogItemId,
        documentFeeName: gate.documentFeeName,
        documentFeeSource: gate.documentFeeSource,
        documentFeeError: gate.documentFeeError,
        documentFeeErrorCode: gate.documentFeeErrorCode,
        statusLines: gate.statusLines,
        totalApplicableAll: gate.summary.totalApplicableAll,
        totalPaidAll: gate.summary.totalPaidAll,
        totalWaivedAll: gate.summary.totalWaivedAll,
        totalOutstandingAll: gate.summary.totalOutstandingAll,
        totalOutstandingCompulsory: gate.summary.totalOutstandingCompulsory,
        idCardEligible: gate.summary.idCardEligible,
      },
    });
  }
);

documentsV2Router.get('/my-documents', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const user = req.user!;
  const student = (state.students || []).find((s: any) => s.userId === user.id);
  if (!student) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student profile not found.' });
  }
  const isMysql = db.getDatabaseAdapter() === 'mysql';
  let mysqlRequests: any[] = [];
  let mysqlObligations: any[] = [];
  if (isMysql) {
    [mysqlRequests, mysqlObligations] = await Promise.all([
      getRelationalDocumentRequests(String(student.id)),
      getStudentFeesPg(String(student.id)) as Promise<any[]>,
    ]);
  } else {
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (rec.changed) db.saveState();
  }

  const usr = (state.users || []).find((u: any) => u.id === student.userId);
  const admissionApp = (state.applications || []).find(
    (a: any) => a.userId === student.userId && a.status === 'ACCEPTED'
  );
  const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  const department = (state.departments || []).find((d: any) => d.id === student.departmentId);

  const admissionLetter: any[] = [];
  if (admissionApp) {
    const fallbackName = `${admissionApp.firstName || ''} ${admissionApp.lastName || ''}`.trim();
    admissionLetter.push({
      id: `admission-${admissionApp.id}`,
      studentId: student.id,
      type: 'ADMISSION_LETTER',
      title: 'Official Admission Letter',
      documentNumber: admissionApp.applicationNumber,
      matricNumber: student.matricNumber,
      studentName: (usr ? usr.fullName : null) || fallbackName,
      programmeName: programme ? programme.name : 'National Diploma Programme',
      certificationLevel: programme?.certificationLevel || programme?.qualification || admissionApp.certificationLevel || '',
      schoolName: ((state.schools || []).find((s: any) => s.id === (department?.schoolId || programme?.schoolId || admissionApp.schoolId)))?.name || '',
      departmentName: department ? department.name || '' : '',
      level: student.level,
      photoUrl:
        student.photoUrl || (usr ? usr.photoUrl : '') || admissionApp.photoUrl || '',
      session: admissionApp.session,
      admissionLetterTemplateSnapshot: admissionApp.admissionLetterTemplateSnapshot || null,
      admissionLetterRegistrarSignatureSnapshot: typeof admissionApp.admissionLetterRegistrarSignatureSnapshot === 'string' ? admissionApp.admissionLetterRegistrarSignatureSnapshot : null,
      admissionLetterSchoolStampSnapshot: typeof admissionApp.admissionLetterSchoolStampSnapshot === 'string' ? admissionApp.admissionLetterSchoolStampSnapshot : null,
      admissionLetterFooterSnapshot: typeof admissionApp.admissionLetterFooterSnapshot === 'string' ? admissionApp.admissionLetterFooterSnapshot : null,
      admissionLetterRegistrarNameSnapshot:
        typeof admissionApp.admissionLetterRegistrarNameSnapshot === 'string'
          ? admissionApp.admissionLetterRegistrarNameSnapshot
          : String((state.users || []).find((user: any) =>
              String(user.role || '').toUpperCase() === 'REGISTRAR' &&
              user.isActive !== false &&
              user.active !== false
            )?.fullName || ''),
      generatedAt: admissionApp.decisionAt || admissionApp.submittedAt,
      generatedBy: admissionApp.reviewedBy || 'Admissions Office',
      paymentStatus: 'NOT_REQUIRED',
      isUnlocked: true,
      remarks: 'Admission offer accepted. This letter confirms the student admission.',
    });
  }

  const relationalAcceptance = isMysql ? mysqlObligations.find((item: any) => String(item.fee_code || '') === 'ACCEPTANCE_FEE') : null;
  const acceptancePaid = isMysql
    ? Boolean(relationalAcceptance && Number(relationalAcceptance.balance) <= 0)
    : hasStudentPaidAcceptanceFee(state, student);
  const acceptanceFeeAmount = isMysql
    ? Number(relationalAcceptance?.amount_due || 0)
    : student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student);

  const issuedDocs: any[] = [];
  for (const doc of state.issuedDocuments || []) {
    if (doc.studentId !== student.id) continue;
    const inv = (state.invoices || []).find((i: any) => i.id === doc.invoiceId);
    const relationalRequest = isMysql ? mysqlRequests.find((item: any) => String(item.document_id) === String(doc.id)) : null;
    const paymentStatus = isMysql
      ? relationalRequest && Number(relationalRequest.balance) <= 0 ? 'PAID' : 'UNPAID'
      : inv ? inv.status || 'UNPAID' : 'UNPAID';
    const requiresAcceptance = doc.type === 'FINAL_CERTIFICATE';
    const isUnlocked = paymentStatus === 'PAID' && (!requiresAcceptance || acceptancePaid);

    let publishedResults: any[] | undefined;
    if (isUnlocked) {
      publishedResults = (state.results || [])
        .filter((r: any) => r.studentId === student.id && r.status === 'PUBLISHED')
        .map((r: any) => {
          const crs = (state.courses || []).find((c: any) => c.id === r.courseId);
          const totalScore = r.totalScore !== undefined && r.totalScore !== null ? Number(r.totalScore) : null;
          return {
            id: r.id,
            courseId: r.courseId,
            courseCode: crs ? crs.code : r.courseId,
            courseTitle: crs ? crs.title : 'Academic Course',
            creditUnits: crs ? (crs.creditUnits ?? 3) : 3,
            session: r.session,
            semester: r.semester,
            totalScore,
            grade: r.grade || null,
            gradePoint: r.gradePoint ?? null,
            remark: totalScore !== null ? (totalScore >= 40 ? 'Pass' : 'Fail') : 'Pending',
            status: r.status,
          };
        });
    }

    const item: Record<string, any> = {
      ...doc,
      photoUrl: doc.photoUrl || student.photoUrl || (usr ? usr.photoUrl : '') || '',
      paymentStatus,
      acceptanceFeePaid: acceptancePaid,
      acceptanceFeeAmount,
      isUnlocked,
      hideScoreBreakdown: true,
    };
    if (publishedResults !== undefined) {
      item.resultsSnapshot = publishedResults;
    }
    issuedDocs.push(item);
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  return await sendJsonAfterPersistence(res, {
    success: true,
    documents: [...admissionLetter, ...issuedDocs],
    acceptanceFeePaid: acceptancePaid,
    acceptanceFeeAmount,
  });
});

documentsV2Router.post(
  '/generate',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const studentId = body.studentId;
    const docType = body.type;
    const remarks = body.remarks;
    const classification = body.classification;

    const actor = req.user!;
    const ip = clientIp(req);

    if ('feeAmount' in body && body.feeAmount !== undefined && body.feeAmount !== null) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'DOCUMENT_FEE_OVERRIDE_REJECTED',
        resource: 'DOCUMENT',
        details: {
          studentId: studentId || null,
          type: docType || null,
          attemptedFeeAmount: body.feeAmount,
          endpoint: 'POST /api/v1/documents-v2/generate',
        },
        ipAddress: ip,
      });
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'DOCUMENT_FEE_OVERRIDE_FORBIDDEN',
        message:
          'Document processing fees are controlled exclusively by the Bursary Fee Catalog and cannot be supplied or overridden during document generation.',
      });
    }

    if (!studentId || !['TRANSCRIPT', 'FINAL_CERTIFICATE', 'STATEMENT_OF_RESULT'].includes(String(docType))) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Valid studentId and document type (TRANSCRIPT, FINAL_CERTIFICATE or STATEMENT_OF_RESULT) are required.',
      });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === studentId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }
    const usr = (state.users || []).find((u: any) => u.id === student.userId);
    const prog = (state.programmes || []).find((p: any) => p.id === student.programmeId);
    const dept = (state.departments || []).find((d: any) => d.id === student.departmentId);
    const app = (state.applications || []).find((a: any) => a.userId === student.userId);

    const existing = (state.issuedDocuments || []).find(
      (d: any) => d.studentId === studentId && d.type === docType
    );
    if (existing && (db.getDatabaseAdapter() !== 'mysql' || docType === 'FINAL_CERTIFICATE')) {
      const label = docType === 'TRANSCRIPT' ? 'Transcript' : docType === 'STATEMENT_OF_RESULT' ? 'Statement of Result' : 'Final Certificate';
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `${label} has already been generated for this student.`,
      });
    }

    // Reassess graduation eligibility & reconcile financial ledger before checking gates
    const gradSync = reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: `DOCUMENT_GENERATION_${docType}`,
    });
    const rec = db.getDatabaseAdapter() === 'mysql'
      ? { changed: false }
      : reconcileStudentInvoicesAndPayments(state, student);
    if (gradSync.changed || rec.changed) {
      db.saveState();
    }

    if (docType === 'FINAL_CERTIFICATE') {
      const eligibility = gradSync.eligibility;
      if (eligibility.currentStage !== 'GRADUATED') {
        db.logAudit({
          userId: actor.id,
          userEmail: actor.email,
          action: 'DOCUMENT_GENERATION_BLOCKED_NOT_GRADUATED',
          resource: 'DOCUMENT',
          details: {
            studentId,
            type: docType,
            currentStage: eligibility.currentStage,
            blockedReason: eligibility.blockedReason,
            nonGraduatingReasons: eligibility.nonGraduatingReasons,
          },
          ipAddress: ip,
        });
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          message: eligibility.eligible
            ? 'Final certificate can only be issued to graduated students. Student has met all academic graduation requirements — approve graduation in Registrar: Academic Progression → Graduation Review first.'
            : eligibility.blockedReason
            ? `Final certificate can only be issued to graduated students. ${eligibility.blockedReason}`
            : 'Final certificate can only be issued to graduated students.',
          currentStage: eligibility.currentStage,
          graduationEligible: eligibility.eligible,
          nonGraduatingReasons: eligibility.nonGraduatingReasons,
        });
      }
    }

    // Resolve the authoritative document processing fee from the PostgreSQL Bursary Fee Catalog
    const catalogResolution = await resolveDocumentCatalogFeeSafe(docType);
    if (catalogResolution.ok === false) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'DOCUMENT_GENERATION_BLOCKED_UNCONFIGURED_FEE',
        resource: 'DOCUMENT',
        details: {
          studentId,
          type: docType,
          feeCode: catalogResolution.feeCode,
          errorCode: catalogResolution.errorCode,
          reason: catalogResolution.message,
        },
        ipAddress: ip,
      });
      res.status(catalogResolution.statusCode); return await sendJsonAfterPersistence(res, {
        success: false,
        code: catalogResolution.errorCode,
        feeCode: catalogResolution.feeCode,
        message: catalogResolution.message,
      });
    }

        if (db.getDatabaseAdapter() === 'mysql') {
      const obligations = await getStudentFeesPg(String(student.id)) as any[];
      const blocking = obligations.filter((item: any) =>
        String(item.fee_category_snapshot) === 'COMPULSORY' &&
        String(item.source) !== 'DOCUMENT_REQUEST' &&
        Number(item.balance) > 0
      );
      const acceptance = obligations.find((item: any) => String(item.fee_code || '') === 'ACCEPTANCE_FEE');
      if (docType === 'FINAL_CERTIFICATE' && (!acceptance || Number(acceptance.balance) > 0)) {
        blocking.push({
          id: acceptance?.id || 'ACCEPTANCE_FEE',
          fee_name_snapshot: acceptance?.fee_name_snapshot || 'Admission Acceptance Fee',
          session: acceptance?.session || student.sessionAdmitted || state.settings?.currentSession || '',
          balance: Number(acceptance?.balance ?? acceptance?.amount_due ?? 0),
        });
      }
      if (blocking.length > 0) {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          code: 'COMPULSORY_FEES_OUTSTANDING',
          message: 'Document requests require all outstanding compulsory student fee obligations to be fully settled.',
          blockingItems: blocking.map((item: any) => ({
            id: item.id,
            title: item.fee_name_snapshot,
            session: item.session,
            balanceRemaining: Number(item.balance),
          })),
        });
      }

      const requests = await getRelationalDocumentRequests(String(student.id), docType);
      const orphanRequest = requests.find((item: any) =>
        !(state.issuedDocuments || []).some((doc: any) => String(doc.id) === String(item.document_id))
      );
      const request = orphanRequest
        ? {
            requestId: String(orphanRequest.request_id),
            documentId: String(orphanRequest.document_id),
            obligationId: String(orphanRequest.fee_obligation_id),
            feeCatalogItemId: String(orphanRequest.fee_catalog_item_id),
            feeName: String(orphanRequest.fee_name),
            feeCode: String(orphanRequest.fee_code),
            amount: Number(orphanRequest.amount_snapshot),
            amountPaid: Number(orphanRequest.amount_paid),
            balance: Number(orphanRequest.balance),
            status: String(orphanRequest.request_status),
            reused: true,
          }
        : await createRelationalDocumentFeeObligation({
            studentId: String(student.id),
            programmeId: String(student.programmeId || ''),
            session: String(student.progressionSession || state.settings?.currentSession || '2026/2027'),
            level: String(student.level || 'ND I'),
            documentType: docType,
            feeCode: catalogResolution.feeCode,
            createdBy: String(actor.id),
            ipAddress: ip,
          });

      if (request.reused && (state.issuedDocuments || []).some((doc: any) => String(doc.id) === request.documentId)) {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          code: 'DOCUMENT_REQUEST_ALREADY_EXISTS',
          message: 'A ' + (docType === 'TRANSCRIPT' ? 'Transcript' : 'Statement of Result') + ' request is already awaiting payment or release. Complete that request before starting another.',
          documentId: request.documentId,
          feeObligationId: request.obligationId,
          balance: request.balance,
        });
      }

      const currentSession = String(student.graduationSession || student.progressionSession || state.settings?.currentSession || '2026/2027');
      const brandingSettings = state.settings || {};
      const brandingSnapshot = docType === 'STATEMENT_OF_RESULT'
        ? {
            template: brandingSettings.statementOfResultTemplate || '',
            footer: brandingSettings.statementOfResultFooter || '',
            registrar: {
              name: (state.users || []).find((user: any) => user.role === 'REGISTRAR' && user.isActive !== false)?.fullName || '',
              title: brandingSettings.statementOfResultRegistrarTitle || '',
              signatureUrl: brandingSettings.statementOfResultRegistrarSignatureUrl || '',
            },
            examOfficer: {
              name: (state.users || []).find((user: any) => user.role === 'EXAM_OFFICER' && user.isActive !== false)?.fullName || '',
              title: brandingSettings.statementOfResultExamOfficerTitle || '',
              signatureUrl: brandingSettings.statementOfResultExamOfficerSignatureUrl || '',
            },
            schoolStampUrl: brandingSettings.statementOfResultSchoolStampUrl || '',
          }
        : docType === 'TRANSCRIPT'
        ? {
            template: brandingSettings.transcriptTemplate || '',
            footer: brandingSettings.transcriptFooter || '',
            registrar: {
              name: brandingSettings.transcriptRegistrarName || '',
              title: brandingSettings.transcriptRegistrarTitle || '',
              signatureUrl: brandingSettings.transcriptRegistrarSignatureUrl || '',
            },
            rector: {
              name: brandingSettings.transcriptRectorName || '',
              title: brandingSettings.transcriptRectorTitle || '',
              signatureUrl: brandingSettings.transcriptRectorSignatureUrl || '',
            },
            schoolStampUrl: brandingSettings.transcriptSchoolStampUrl || '',
          }
        : {
            template: brandingSettings.finalCertificateTemplate || '',
            footer: brandingSettings.finalCertificateFooter || '',
            registrar: {
              name: brandingSettings.finalCertificateRegistrarName || '',
              title: brandingSettings.finalCertificateRegistrarTitle || '',
              signatureUrl: brandingSettings.finalCertificateRegistrarSignatureUrl || '',
            },
            rector: {
              name: brandingSettings.finalCertificateRectorName || '',
              title: brandingSettings.finalCertificateRectorTitle || '',
              signatureUrl: brandingSettings.finalCertificateRectorSignatureUrl || '',
            },
            schoolStampUrl: brandingSettings.finalCertificateSchoolStampUrl || '',
          };
      const issuedList: any[] = Array.isArray(state.issuedDocuments) ? state.issuedDocuments : (state.issuedDocuments = []);
      const prefix = docType === 'TRANSCRIPT' ? 'TRN' : docType === 'STATEMENT_OF_RESULT' ? 'SOR' : 'CERT';
      const year = new Date().getUTCFullYear();
      const docNumber = `${prefix}/EDOCASTI/${year}/${String(issuedList.length + 1).padStart(4, '0')}`;
      const cgpaVal = Number(student.cgpa || 0);
      const isPaid = Number(request.balance) <= 0;
      const doc = {
        id: request.documentId,
        documentRequestId: request.requestId,
        feeObligationId: request.obligationId,
        studentId: student.id,
        matricNumber: student.matricNumber,
        studentName: usr ? usr.fullName || 'Student' : 'Student',
        programmeName: prog ? prog.name || 'National Diploma Programme' : 'National Diploma Programme',
        departmentName: dept ? dept.name || '' : '',
        qualification: prog?.qualification || 'ND',
        level: student.level,
        photoUrl: student.photoUrl || (usr ? usr.photoUrl : '') || (app ? app.photoUrl : '') || '',
        type: docType,
        brandingSnapshot,
        documentNumber: docNumber,
        title: docType === 'TRANSCRIPT' ? 'Official Academic Transcript' : docType === 'STATEMENT_OF_RESULT' ? 'Official Statement of Result' : 'Final Diploma / Graduation Certificate',
        session: docType === 'FINAL_CERTIFICATE' ? (student.graduationSession || currentSession) : currentSession,
        graduationDate: student.graduationDate || undefined,
        cgpa: cgpaVal,
        classification: classification || student.graduationClass || computeHonoursClassFromCgpa(cgpaVal),
        remarks: remarks || 'Completed all academic & practical requirements in good standing.',
        feeAmount: Number(request.amount),
        feeCatalogItemId: request.feeCatalogItemId,
        feeCodeSnapshot: request.feeCode,
        feeNameSnapshot: request.feeName,
        invoiceId: null,
        paymentStatus: isPaid ? 'PAID' : 'UNPAID',
        isUnlocked: isPaid,
        generatedBy: `${actor.fullName} (${actor.role})`,
        generatedAt: utcNowIso(),
      };
      issuedList.unshift(doc);
      db.saveState();
      if (isPaid) await markRelationalDocumentRequestIssued(request.documentId, String(actor.id), ip);
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: `${docType}_GENERATED`,
        resource: 'ISSUED_DOCUMENT',
        details: {
          documentNumber: docNumber,
          studentId: student.id,
          feeAmount: doc.feeAmount,
          feeCatalogItemId: request.feeCatalogItemId,
          feeCode: request.feeCode,
          documentRequestId: request.requestId,
          feeObligationId: request.obligationId,
          paymentStatus: doc.paymentStatus,
        },
        ipAddress: ip,
      });
      res.status(201); return await sendJsonAfterPersistence(res, {
        success: true,
        document: doc,
        paymentRequest: {
          id: request.requestId,
          obligationId: request.obligationId,
          amount: request.amount,
          amountPaid: request.amountPaid,
          balance: request.balance,
          status: request.status,
        },
      });
    }

    const gate = evaluateDocumentPaymentGate(state, student, docType, catalogResolution);
    if (!gate.eligible) {
      const unpaidObligations = gate.blockingItems.filter((b) => b.sourceType === 'OBLIGATION');
      const unpaidOthers = gate.blockingItems.filter((b) => b.sourceType !== 'OBLIGATION');
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'DOCUMENT_GENERATION_BLOCKED_UNPAID_FEES',
        resource: 'DOCUMENT',
        details: {
          studentId,
          type: docType,
          blockingItemCount: gate.blockingItems.length,
          blockingItems: gate.blockingItems.map((b) => ({
            id: b.id,
            title: b.title,
            session: b.session,
            amountDue: b.amountDue,
            amountPaid: b.amountPaid,
            amountWaived: b.amountWaived,
            balance: b.balanceRemaining,
          })),
          pendingVerificationCount: gate.pendingVerificationItems.length,
        },
        ipAddress: ip,
      });

      const docLabel = docType === 'FINAL_CERTIFICATE' ? 'certificate' : 'transcript';
      const detailText = gate.blockingItems
        .map((b) => `${b.title}: ₦${b.balanceRemaining.toLocaleString('en-NG')}`)
        .join('; ');
      const pendingSuffix =
        gate.pendingVerificationItems.length > 0
          ? ` (${gate.pendingVerificationItems.length} pending payment(s) awaiting verification)`
          : '';

      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `Cannot generate ${docLabel}: ${gate.blockingItems.length} unpaid fee item(s) — ${detailText}${pendingSuffix}.`,
        blockingItems: gate.blockingItems,
        pendingVerificationItems: gate.pendingVerificationItems,
        statusLines: gate.statusLines,
        unpaidObligations: unpaidObligations.map((o) => ({
          kind: 'OBLIGATION',
          id: o.sourceId,
          feeName: o.title,
          session: o.session,
          level: o.level,
          amountDue: o.amountDue,
          amountPaid: o.amountPaid,
          balance: o.balanceRemaining,
        })),
        unpaidInvoices: unpaidOthers.map((i) => ({
          kind: i.sourceType,
          id: i.sourceId,
          feeName: i.title,
          session: i.session,
          amountDue: i.amountDue,
          amountPaid: i.amountPaid,
          balance: i.balanceRemaining,
        })),
      });
    }

    const settings = state.settings || {};
    const brandingSnapshot = docType === 'STATEMENT_OF_RESULT'
      ? {
          template: settings.statementOfResultTemplate || '',
          footer: settings.statementOfResultFooter || '',
          registrar: {
            name: (state.users || []).find((user: any) => user.role === 'REGISTRAR' && user.isActive !== false)?.fullName || '',
            title: settings.statementOfResultRegistrarTitle || '',
            signatureUrl: settings.statementOfResultRegistrarSignatureUrl || '',
          },
          examOfficer: {
            name: (state.users || []).find((user: any) => user.role === 'EXAM_OFFICER' && user.isActive !== false)?.fullName || '',
            title: settings.statementOfResultExamOfficerTitle || '',
            signatureUrl: settings.statementOfResultExamOfficerSignatureUrl || '',
          },
          schoolStampUrl: settings.statementOfResultSchoolStampUrl || '',
        }
      : docType === 'TRANSCRIPT'
      ? {
          template: settings.transcriptTemplate || '',
          footer: settings.transcriptFooter || '',
          registrar: {
            name: settings.transcriptRegistrarName || '',
            title: settings.transcriptRegistrarTitle || '',
            signatureUrl: settings.transcriptRegistrarSignatureUrl || '',
          },
          rector: {
            name: settings.transcriptRectorName || '',
            title: settings.transcriptRectorTitle || '',
            signatureUrl: settings.transcriptRectorSignatureUrl || '',
          },
          schoolStampUrl: settings.transcriptSchoolStampUrl || '',
        }
      : {
          template: settings.finalCertificateTemplate || '',
          footer: settings.finalCertificateFooter || '',
          registrar: {
            name: settings.finalCertificateRegistrarName || '',
            title: settings.finalCertificateRegistrarTitle || '',
            signatureUrl: settings.finalCertificateRegistrarSignatureUrl || '',
          },
          rector: {
            name: settings.finalCertificateRectorName || '',
            title: settings.finalCertificateRectorTitle || '',
            signatureUrl: settings.finalCertificateRectorSignatureUrl || '',
          },
          schoolStampUrl: settings.finalCertificateSchoolStampUrl || '',
        };
    const nowMs = Date.now();
    const currentSession = settings.currentSession || '2025/2026';

    if (!Array.isArray(state.invoices)) state.invoices = [];
    let inv = gate.existingDocumentInvoice;
    if (!inv) {
      inv = {
        id: `inv-doc-${nowMs}`,
        invoiceNumber: `INV/${currentSession.slice(0, 4)}/${crypto.randomInt(10000, 99999)}`,
        studentId: student.id,
        session: currentSession,
        documentType: docType,
        title:
          catalogResolution.feeName ||
          (docType === 'TRANSCRIPT'
            ? 'Official Academic Transcript Processing Fee' : docType === 'STATEMENT_OF_RESULT' ? 'Official Statement of Result Fee' : 'Final Graduation Certificate Issuance Fee'),
        amount: catalogResolution.amount,
        amountPaid: 0,
        status: 'UNPAID',
        feeCatalogItemId: catalogResolution.feeCatalogItemId,
        feeCodeSnapshot: catalogResolution.feeCode,
        feeNameSnapshot: catalogResolution.feeName,
        dueDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
        createdAt: utcNowIso(),
      };
      state.invoices.push(inv);
    }

    if (!Array.isArray(state.issuedDocuments)) state.issuedDocuments = [];
    const issuedList: any[] = state.issuedDocuments;
    const prefix = docType === 'TRANSCRIPT' ? 'TRN' : docType === 'STATEMENT_OF_RESULT' ? 'SOR' : 'CERT';
    const year = new Date().getUTCFullYear();
    const docNumber = `${prefix}/EDOCASTI/${year}/${String(issuedList.length + 1).padStart(4, '0')}`;
    const cgpaVal = Number(student.cgpa || 0);
    const acceptancePaid = hasStudentPaidAcceptanceFee(state, student);
    const isInvPaid = inv.status === 'PAID';
    const snapshotFeeAmount = Number(inv.amount);
    const snapshotCatalogItemId = inv.feeCatalogItemId || catalogResolution.feeCatalogItemId;
    const snapshotFeeCode = inv.feeCodeSnapshot || catalogResolution.feeCode;
    const snapshotFeeName = inv.feeNameSnapshot || catalogResolution.feeName;

    const doc = {
      id: `doc-${nowMs}`,
      studentId: student.id,
      matricNumber: student.matricNumber,
      studentName: usr ? usr.fullName || 'Student' : 'Student',
      programmeName: prog ? prog.name || 'National Diploma Programme' : 'National Diploma Programme',
      departmentName: dept ? dept.name || '' : '',
      qualification: prog?.qualification || 'ND',
      level: student.level,
      photoUrl:
        student.photoUrl || (usr ? usr.photoUrl : '') || (app ? app.photoUrl : '') || '',
      type: docType,
      brandingSnapshot,
      documentNumber: docNumber,
      title: docType === 'TRANSCRIPT' ? 'Official Academic Transcript' : docType === 'STATEMENT_OF_RESULT' ? 'Official Statement of Result' : 'Final Diploma / Graduation Certificate',
      session: docType === 'FINAL_CERTIFICATE' ? (student.graduationSession || currentSession) : currentSession,
      graduationDate: student.graduationDate || undefined,
      cgpa: cgpaVal,
      classification:
        classification || student.graduationClass || computeHonoursClassFromCgpa(cgpaVal),
      remarks: remarks || 'Completed all academic & practical requirements in good standing.',
      feeAmount: snapshotFeeAmount,
      feeCatalogItemId: snapshotCatalogItemId,
      feeCodeSnapshot: snapshotFeeCode,
      feeNameSnapshot: snapshotFeeName,
      invoiceId: inv.id,
      paymentStatus: isInvPaid ? 'PAID' : inv.status || 'UNPAID',
      isUnlocked: isInvPaid && (docType !== 'FINAL_CERTIFICATE' || acceptancePaid),
      generatedBy: `${actor.fullName} (${actor.role})`,
      generatedAt: utcNowIso(),
    };
    issuedList.unshift(doc);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: `${docType}_GENERATED`,
      resource: 'ISSUED_DOCUMENT',
      details: {
        documentNumber: docNumber,
        studentId: student.id,
        feeAmount: doc.feeAmount,
        feeCatalogItemId: snapshotCatalogItemId,
        feeCode: snapshotFeeCode,
        invoiceId: inv.id,
        paymentStatus: doc.paymentStatus,
      },
      ipAddress: ip,
    });

    res.status(201); return await sendJsonAfterPersistence(res, {
      success: true,
      document: { ...doc, paymentStatus: inv.status },
      invoice: inv,
    });
  }
);

documentsV2Router.put(
  '/:docId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const doc = (state.issuedDocuments || []).find((d: any) => d.id === req.params.docId);
    if (!doc) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Document not found.' });
    }
    const body = req.body || {};
    const actor = req.user!;
    const ip = clientIp(req);

    if ('feeAmount' in body && body.feeAmount !== undefined && body.feeAmount !== null) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'DOCUMENT_FEE_OVERRIDE_REJECTED',
        resource: 'ISSUED_DOCUMENT',
        details: {
          documentId: doc.id,
          documentNumber: doc.documentNumber,
          attemptedFeeAmount: body.feeAmount,
          endpoint: 'PUT /api/v1/documents-v2/:docId',
        },
        ipAddress: ip,
      });
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'DOCUMENT_FEE_OVERRIDE_FORBIDDEN',
        message:
          'Document processing fees are controlled exclusively by the Bursary Fee Catalog and cannot be altered through document editing.',
      });
    }

    if (body.classification !== undefined && body.classification !== null) {
      doc.classification = body.classification;
    }
    if (body.remarks !== undefined && body.remarks !== null) {
      doc.remarks = body.remarks;
    }
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, document: doc });
  }
);

documentsV2Router.delete(
  '/:docId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const docs: any[] = db.getState().issuedDocuments || [];
    const idx = docs.findIndex((d: any) => d.id === req.params.docId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Document not found.' });
    }
    docs.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Issued document deleted.' });
  }
);


documentsV2Router.post(
  '/my-documents/result-slip-branding-snapshot',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const user = req.user!;
    const student = (state.students || []).find(
      (item: any) => String(item.userId) === String(user.id)
    );

    if (!student) {
      res.status(404);
      return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Student profile not found.',
      });
    }

    const session =
      typeof req.body?.session === 'string' ? req.body.session.trim() : '';
    const semester =
      typeof req.body?.semester === 'string' ? req.body.semester.trim() : '';

    if (!session || !semester || session.length > 100 || semester.length > 100) {
      res.status(400);
      return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A valid result session and semester are required.',
      });
    }

    const publishedResults = (state.results || []).filter(
      (result: any) =>
        String(result.studentId) === String(student.id) &&
        result.status === 'PUBLISHED' &&
        String(result.session || '').trim() === session &&
        String(result.semester || '').trim() === semester
    );

    if (publishedResults.length === 0) {
      res.status(404);
      return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'No published results were found for this session and semester.',
      });
    }

    if (!Array.isArray(state.documentBrandingSnapshots)) {
      state.documentBrandingSnapshots = [];
    }

    const snapshotKey = [
      String(student.id),
      session,
      semester,
    ].join('|');

    let snapshot = state.documentBrandingSnapshots.find(
      (item: any) =>
        item &&
        item.documentType === 'RESULT_SLIP' &&
        item.snapshotKey === snapshotKey
    );

    if (!snapshot) {
      const settings = state.settings || {};

      snapshot = {
        id: crypto.randomUUID(),
        snapshotKey,
        documentType: 'RESULT_SLIP',
        studentId: student.id,
        session,
        semester,
        createdAt: utcNowIso(),
        template: settings.resultSlipTemplate || '',
        footer: settings.resultSlipFooter || '',
        registrar: {
          name: settings.resultSlipRegistrarName || '',
          title: settings.resultSlipRegistrarTitle || '',
          signatureUrl: settings.resultSlipRegistrarSignatureUrl || '',
        },
        examOfficer: {
          name: settings.resultSlipExamOfficerName || '',
          title: settings.resultSlipExamOfficerTitle || '',
          signatureUrl: settings.resultSlipExamOfficerSignatureUrl || '',
        },
        schoolStampUrl: settings.resultSlipSchoolStampUrl || '',
      };

      state.documentBrandingSnapshots.push(snapshot);
      db.saveState();
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    return await sendJsonAfterPersistence(res, {
      success: true,
      snapshot,
    });
  }
);
export default documentsV2Router;
