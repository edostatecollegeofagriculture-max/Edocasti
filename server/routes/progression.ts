import { Router, type Response } from 'express';
import {
  PERMISSION_DENIED_MESSAGE,
  authenticateToken,
  canApproveExtensionYearThreeManagementPass,
  canDeanAccessSchoolRecord,
  canReadStudentAcademicRecord,
  canSubmitOwnStudentException,
  getStudentSchoolId,
  requireRoles,
  type AuthenticatedRequest,
} from '../auth';
import { db } from '../db';
import { getPgClient } from '../neon';
import { buildStudentFeeSummary } from '../services/studentFinance';
import {
  ND_PASS_MARK,
  addCurriculumCourse,
  advanceLiveStudentProgression,
  approveExtensionYearThreeManagementPass,
  approveStudentGraduation,
  assignStudentCurriculum,
  createCurriculumMapping,
  evaluateCourseResults,
  evaluateNdGraduationEligibility,
  getCurriculumMapping,
  getStudentCurriculumAssignment,
  initializeStudentProgressionPg,
  listAuthoritativePublishedAcademicResults,
  listCurriculumMappings,
  listStudentCurriculumExceptions,
  reassessAllNdStudentsGraduation,
  reassessAndSyncNdGraduation,
  removeCurriculumCourse,
  resolveStudentCurrentStage,
  reviewCurriculumMapping,
  submitCurriculumMapping,
  submitStudentCurriculumException,
  reviewStudentCurriculumException,
} from '../services/progression';
import { sendJsonAfterPersistence } from './persistenceResponse';

const progressionRouter = Router();
const utcNowIso = () => new Date().toISOString();

const MAPPING_READERS = [
  'SUPER_ADMIN',
  'INSTITUTION_ADMIN',
  'RECTOR',
  'REGISTRAR',
  'HOD',
  'EXAM_OFFICER',
];
const MAPPING_PREPARERS = ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD', 'REGISTRAR'];

function clientIp(req: AuthenticatedRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || 'unknown';
  return String(raw).split(',')[0].trim();
}

function hasProgrammeScope(user: Record<string, any> | undefined, programmeId: string): boolean {
  if (!user) return false;
  const role = user.role;
  if (['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR'].includes(role)) {
    return true;
  }
  const state = db.getState();
  const programme = (state.programmes || []).find((p: any) => p.id === programmeId);
  if (!programme) return false;
  if (role === 'HOD' || role === 'EXAM_OFFICER') {
    return Boolean(user.departmentId && user.departmentId === programme.departmentId);
  }
  return false;
}

function readableProgrammeIds(user: Record<string, any> | undefined): string[] | null {
  if (!user) return [];
  const role = user.role;
  if (['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR'].includes(role)) {
    return null;
  }
  if (role === 'HOD' || role === 'EXAM_OFFICER') {
    const deptId = user.departmentId;
    if (!deptId) return [];
    return (db.getState().programmes || [])
      .filter((p: any) => p.departmentId === deptId)
      .map((p: any) => p.id);
  }
  return [];
}

function sendMappingError(res: Response, err: unknown) {
  const message =
    err instanceof Error && err.message
      ? err.message
      : 'The curriculum mapping request could not be completed.';
  const notFound = /not found|not part of/i.test(message);
  const conflict =
    /only a |only the |cannot |must be |already |current mapping|review their own|at least one|rejection reason/i.test(
      message
    );
  const status = notFound ? 404 : conflict ? 409 : 400;
  return res.status(status).json({ success: false, message });
}

progressionRouter.get(
  '/students',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR', 'DEAN', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const state = db.getState();
      const actor = req.user!;
      const syncOutcome = reassessAllNdStudentsGraduation(state, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: 'PROGRESSION_ROSTER_LOAD',
      });
      if (syncOutcome.changed) {
        db.saveState();
      }

      let sourceStudents: any[] = state.students || [];
      if (actor.role === 'DEAN') {
        const schoolId = actor.schoolId;
        sourceStudents = schoolId
          ? sourceStudents.filter((s) => getStudentSchoolId(state, s) === schoolId)
          : [];
      } else if (actor.role === 'HOD') {
        const deptId = actor.departmentId;
        sourceStudents = deptId ? sourceStudents.filter((s) => s.departmentId === deptId) : [];
      }

      const issuedDocs: any[] = state.issuedDocuments || [];
      const invoices: any[] = state.invoices || [];

      const students = sourceStudents.map((s) => {
        const user = (state.users || []).find((u: any) => u.id === s.userId);
        const prog = (state.programmes || []).find((p: any) => p.id === s.programmeId);
        const dept = (state.departments || []).find((d: any) => d.id === s.departmentId);
        const eligibility = evaluateNdGraduationEligibility(state, s.id);
        const feeSummary = buildStudentFeeSummary(state, s);

        const certDoc = issuedDocs.find(
          (d: any) => d.studentId === s.id && d.type === 'FINAL_CERTIFICATE'
        );
        const certInv = certDoc ? invoices.find((i: any) => i.id === certDoc.invoiceId) : null;
        const certificateStatus = certDoc
          ? certInv?.status === 'PAID' || certDoc.paymentStatus === 'PAID'
            ? 'ISSUED_PAID'
            : 'ISSUED_UNPAID'
          : 'NOT_ISSUED';

        const transcriptDoc = issuedDocs.find(
          (d: any) => d.studentId === s.id && d.type === 'TRANSCRIPT'
        );
        const transcriptInv = transcriptDoc
          ? invoices.find((i: any) => i.id === transcriptDoc.invoiceId)
          : null;
        const transcriptStatus = transcriptDoc
          ? transcriptInv?.status === 'PAID' || transcriptDoc.paymentStatus === 'PAID'
            ? 'ISSUED_PAID'
            : 'ISSUED_UNPAID'
          : 'NOT_ISSUED';

        return {
          id: s.id,
          studentId: s.id,
          matricNumber: s.matricNumber,
          fullName: user ? user.fullName || 'Unknown Student' : 'Unknown Student',
          programmeId: s.programmeId,
          programme: prog ? prog.name || 'Unknown Programme' : 'Unknown Programme',
          programmeName: prog ? prog.name || 'Unknown Programme' : 'Unknown Programme',
          qualification: prog?.qualification || eligibility.qualification || 'ND',
          departmentId: s.departmentId,
          departmentName: dept ? dept.name || '' : '',
          level: s.level,
          stage: eligibility.currentStage,
          currentStage: eligibility.currentStage,
          status: eligibility.progressionStatus,
          progressionStatus: eligibility.progressionStatus,
          extensionYear: eligibility.extensionYear,
          graduationClass: eligibility.graduationClass || s.graduationClass || null,
          graduationDate: s.graduationDate || eligibility.graduationDate || null,
          graduationSession: s.graduationSession || eligibility.graduationSession || null,
          graduationApprovedBy: s.graduationApprovedBy || eligibility.graduationApprovedBy || null,
          projectedGraduationClass: eligibility.projectedGraduationClass || null,
          currentSession: eligibility.currentSession || null,
          allCompulsoryPublished: Boolean(eligibility.allCompulsoryPublished),
          publishedCourseCount: Array.isArray(eligibility.courses)
            ? eligibility.courses.filter((c: any) => c.latestResultStatus === 'PUBLISHED').length
            : 0,
          graduationStatus: eligibility.currentStage === 'GRADUATED' ? 'GRADUATED' : 'NOT_GRADUATED',
          certificateStatus,
          certificateNumber: certDoc?.documentNumber || null,
          transcriptStatus,
          transcriptNumber: transcriptDoc?.documentNumber || null,
          academicStatus: s.academicStatus,
          cgpa: s.cgpa,
          coursesCount: eligibility.requiredCourseCount,
          passedCourseCount: eligibility.passedCourseCount,
          outstandingCourseCount: eligibility.outstandingCourseCount,
          eligible: eligibility.eligible,
          nonGraduatingCategory: eligibility.nonGraduatingCategory,
          nonGraduatingReasons: eligibility.nonGraduatingReasons,
          compulsoryCleared: feeSummary.totalOutstandingCompulsory <= 0,
          totalOutstandingCompulsory: feeSummary.totalOutstandingCompulsory,
          eligibility,
        };
      });

      const graduates = students.filter((st) => st.currentStage === 'GRADUATED');
      const nonGraduates = students.filter((st) => st.currentStage !== 'GRADUATED');
      const visibleStudentIds = new Set(students.map((st) => st.studentId));
      const studentLookup = new Map(students.map((st) => [st.studentId, st]));
      const approvalHistory = (state.progressionHistory || [])
        .filter(
          (h: any) =>
            visibleStudentIds.has(h.studentId) &&
            (h.toStage === 'GRADUATED' ||
              h.decisionType === 'GRADUATION_APPROVED' ||
              h.decisionType === 'GRADUATION_REASSESSED_REOPENED')
        )
        .map((h: any) => {
          const st = studentLookup.get(h.studentId);
          return {
            ...h,
            matricNumber: st?.matricNumber || null,
            fullName: st?.fullName || 'Unknown Student',
            programmeName: st?.programmeName || 'Unknown Programme',
            departmentName: st?.departmentName || '',
          };
        })
        .sort((a: any, b: any) => String(b.date || '').localeCompare(String(a.date || '')));

      const summary = {
        totalStudents: students.length,
        totalGraduates: graduates.length,
        totalGraduationEligible: nonGraduates.filter((st) => st.eligible).length,
        totalNonGraduating: nonGraduates.length,
        outstandingCompulsoryStudents: nonGraduates.filter(
          (st) => (st.eligibility?.outstandingCourseCount ?? 0) > 0
        ).length,
        awaitingResultsStudents: nonGraduates.filter(
          (st) => (st.eligibility?.unpublishedResultCount ?? 0) > 0
        ).length,
        failedCoursesStudents: nonGraduates.filter(
          (st) => (st.eligibility?.failedCourseCount ?? 0) > 0
        ).length,
        certificatesIssued: graduates.filter((st) => st.certificateStatus !== 'NOT_ISSUED').length,
      };

      return await sendJsonAfterPersistence(res, { success: true, students, summary, approvalHistory });
    } catch {
      res.status(500); return await sendJsonAfterPersistence(res, { success: false, message: 'Failed to load students.' });
    }
  }
);

progressionRouter.post(
  '/reassess',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const actor = req.user!;
    const body = req.body || {};
    const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
    const state = db.getState();

    const autoGraduateEligible = body.autoGraduateEligible === true;

    if (studentId) {
      const student = (state.students || []).find((s: any) => s.id === studentId);
      if (!student) {
        res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
      }
      if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      const outcome = reassessAndSyncNdGraduation(state, studentId, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: 'DEAN_MANUAL_REASSESS',
        autoGraduateEligible,
      });
      if (outcome.changed) db.saveState();
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'GRADUATION_REASSESSMENT_EXECUTED',
        resource: 'STUDENT_GRADUATION',
        details: {
          studentId,
          transitioned: outcome.transitioned,
          reverted: outcome.reverted,
          currentStage: outcome.eligibility.currentStage,
        },
        ipAddress: clientIp(req),
      });
      return await sendJsonAfterPersistence(res, { success: true, ...outcome });
    }

    const batch = reassessAllNdStudentsGraduation(state, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'REGISTRAR_BATCH_REASSESS',
      autoGraduateEligible,
    });
    if (batch.changed) db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'GRADUATION_BATCH_REASSESSMENT_EXECUTED',
      resource: 'STUDENT_GRADUATION',
      details: batch,
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, ...batch });
  }
);

progressionRouter.get(
  '/students/:studentId/eligibility',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'DEAN', 'HOD', 'RECTOR'),
  (req: AuthenticatedRequest, res: Response) => {
    try {
      const studentId = String(req.params.studentId || '');
      const state = db.getState();
      const actor = req.user!;
      const student = (state.students || []).find((s: any) => s.id === studentId);
      if (!student) {
        return res.status(404).json({ success: false, message: 'Student record not found.' });
      }
      if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      if (actor.role === 'HOD' && actor.departmentId !== student.departmentId) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      const eligibility = evaluateNdGraduationEligibility(state, studentId);
      return res.json({ success: true, eligibility });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : 'Unable to evaluate eligibility.';
      const status = msg === 'Student record not found.' ? 404 : 500;
      return res.status(status).json({ success: false, message: msg });
    }
  }
);

progressionRouter.get(
  '/students/:studentId/snapshot-eligibility',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    if (!cleanId || cleanId.length > 200) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'A valid student ID is required.' });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
    }

    const actor = req.user!;
    if (actor.role === 'STUDENT') {
      if (student.userId !== actor.id) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'You can only inspect your own progression eligibility.',
        });
      }
    } else {
      const allowedStaff = new Set([
        'SUPER_ADMIN',
        'INSTITUTION_ADMIN',
        'REGISTRAR',
        'RECTOR',
        'DEAN',
        'HOD',
      ]);
      if (!allowedStaff.has(actor.role)) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: PERMISSION_DENIED_MESSAGE,
        });
      }
      if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      if (actor.role === 'HOD' && actor.departmentId !== student.departmentId) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: PERMISSION_DENIED_MESSAGE,
        });
      }
    }

    const syncOutcome = reassessAndSyncNdGraduation(state, cleanId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'SNAPSHOT_ELIGIBILITY_INSPECTION',
    });
    if (syncOutcome.changed) db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, eligibility: syncOutcome.eligibility });
  }
);

progressionRouter.get(
  '/students/:studentId/history',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    if (!cleanId || cleanId.length > 200) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'A valid student ID is required.' });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
    }

    const user = req.user!;
    if (user.role === 'STUDENT' && student.userId !== user.id) {
      return res
        .status(403)
        .json({ success: false, message: 'You can only view your own academic history.' });
    }

    const allowedStaff = new Set([
      'SUPER_ADMIN',
      'INSTITUTION_ADMIN',
      'REGISTRAR',
      'RECTOR',
      'DEAN',
      'HOD',
    ]);
    if (user.role !== 'STUDENT' && !allowedStaff.has(user.role)) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (user.role === 'DEAN' && !canDeanAccessSchoolRecord(state, user, student.schoolId, student.departmentId)) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (user.role === 'HOD' && user.departmentId !== student.departmentId) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }

    const syncOutcome = reassessAndSyncNdGraduation(state, cleanId, {
      actor: `${user.fullName} (${user.role})`,
      trigger: 'HISTORY_LOAD',
    });
    if (syncOutcome.changed) db.saveState();

    const currentStage = resolveStudentCurrentStage(student);
    const progressionStatus =
      student.progressionStatus ||
      (currentStage === 'GRADUATED'
        ? 'GRADUATED'
        : currentStage.startsWith('EXTENSION_')
        ? 'EXTENSION'
        : 'ACTIVE');
    const extensionYear = student.extensionYear ?? 0;
    const history = (state.progressionHistory || [])
      .filter((h: any) => h.studentId === cleanId)
      .slice()
      .sort((a: any, b: any) => Number(a.sequence || 0) - Number(b.sequence || 0));

    return await sendJsonAfterPersistence(res, {
      success: true,
      studentId: cleanId,
      matricNumber: student.matricNumber,
      currentStage,
      progressionStatus,
      currentSession: student.progressionSession || state.settings?.currentSession,
      extensionYear,
      graduationClass: student.graduationClass || null,
      graduationDate: student.graduationDate || null,
      graduationSession: student.graduationSession || null,
      graduationApprovedBy: student.graduationApprovedBy || null,
      lastUpdated: history.length > 0 ? history[history.length - 1].date : null,
      history,
    });
  }
);

progressionRouter.post(
  '/students/:studentId/curriculum-assignment',
  authenticateToken,
  requireRoles('INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    if (!cleanId || cleanId.length > 200) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'A valid student ID is required.' });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
    }

    const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
    if (!programme || programme.qualification !== 'ND') {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Automated curriculum assignment currently supports National Diploma students only.',
      });
    }

    if (!student.sessionAdmitted || !student.programmeId) {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'The student programme and admission cohort must be complete before curriculum assignment.',
      });
    }

    const actor = req.user!;
    try {
      const result = await assignStudentCurriculum({
        studentId: student.id,
        programmeId: student.programmeId,
        cohortSession: student.sessionAdmitted,
        assignedBy: actor.id,
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action:
          result.status === 'REVIEW_REQUIRED'
            ? 'STUDENT_CURRICULUM_ASSIGNMENT_REVIEW_REQUIRED'
            : 'STUDENT_CURRICULUM_ASSIGNED',
        resource: 'STUDENT_ACADEMIC_CURRICULUM',
        details: {
          studentId: student.id,
          programmeId: student.programmeId,
          cohortSession: student.sessionAdmitted,
          assignmentId: (result as any).assignmentId,
          mappingId: (result as any).mappingId,
          status: result.status,
        },
        ipAddress: clientIp(req),
      });
      const statusCode = result.status === 'REVIEW_REQUIRED' ? 202 : 200;
      res.status(statusCode); return await sendJsonAfterPersistence(res, { success: true, assignment: result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        /already has a curriculum assignment|existing student assignment|no compulsory course snapshots/i.test(
          msg
        )
      ) {
        res.status(409); return await sendJsonAfterPersistence(res, { success: false, message: msg });
      }
      res.status(503); return await sendJsonAfterPersistence(res, {
        success: false,
        message:
          'Curriculum assignment could not be completed. No partial assignment was committed; verify the temporary database and review the assignment constraints.',
      });
    }
  }
);

progressionRouter.get(
  '/students/:studentId/curriculum-assignment',
  authenticateToken,
  requireRoles(
    'SUPER_ADMIN',
    'INSTITUTION_ADMIN',
    'REGISTRAR',
    'RECTOR',
    'HOD',
    'EXAM_OFFICER',
    'STUDENT'
  ),
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    if (!cleanId || cleanId.length > 200) {
      return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
    }

    const student = (db.getState().students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student record not found.' });
    }

    const actor = req.user!;
    if (!canReadStudentAcademicRecord(actor, student)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this student academic record.',
      });
    }

    try {
      const result = await getStudentCurriculumAssignment(cleanId);
      if (actor.role === 'STUDENT') {
        return res.json({
          success: true,
          assignment: result.assignment,
          courses: result.courses || [],
        });
      }
      return res.json({ success: true, ...result });
    } catch {
      return res.status(503).json({
        success: false,
        message:
          'Student curriculum assignment data is unavailable. Confirm that migration 006 is installed in the target environment.',
      });
    }
  }
);

progressionRouter.get(
  '/students/:studentId/curriculum-exceptions',
  authenticateToken,
  requireRoles(
    'SUPER_ADMIN',
    'INSTITUTION_ADMIN',
    'REGISTRAR',
    'RECTOR',
    'HOD',
    'EXAM_OFFICER',
    'STUDENT'
  ),
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    const student = (db.getState().students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student record not found.' });
    }
    if (!canReadStudentAcademicRecord(req.user, student)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this student academic record.',
      });
    }
    try {
      const exceptions = await listStudentCurriculumExceptions(cleanId);
      return res.json({ success: true, exceptions });
    } catch {
      return res.status(503).json({
        success: false,
        message:
          'Curriculum exception data is unavailable. Confirm that migration 006 is installed.',
      });
    }
  }
);

progressionRouter.post(
  '/students/:studentId/curriculum-exceptions',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'STUDENT'),
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
    }

    const actor = req.user!;
    if (!canSubmitOwnStudentException(actor, student)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Students may submit exceptions only for their own academic record.',
      });
    }

    const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
    if (!programme || programme.qualification !== 'ND') {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Curriculum exceptions currently support National Diploma students only.',
      });
    }

    const body = req.body || {};
    const action = body.action;
    const courseId = typeof body.courseId === 'string' ? body.courseId.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if ((action !== 'ADD_COURSE' && action !== 'EXCLUDE_COURSE') || !courseId || !reason) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Action, course ID and reason are required.',
      });
    }

    const course = (state.courses || []).find((c: any) => c.id === courseId);
    if (!course) {
      res.status(404); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Course was not found in the institutional catalogue.',
      });
    }
    if (!course.isCompulsory || (course.level !== 'ND I' && course.level !== 'ND II')) {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only compulsory ND I or ND II courses can be used for a curriculum exception.',
      });
    }
    if (course.programmeId && course.programmeId !== student.programmeId) {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'The selected course belongs to a different programme.',
      });
    }
    if (!course.programmeId && course.departmentId !== student.departmentId) {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'The selected course is not assigned to the student programme or department.',
      });
    }

    try {
      const result = await submitStudentCurriculumException({
        studentId: cleanId,
        courseId: course.id,
        action,
        courseCode: course.code,
        courseTitle: course.title,
        level: course.level,
        semester: course.semester,
        creditUnits: Number(course.creditUnits ?? 3),
        submittedBy: actor.id,
        reason,
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'STUDENT_CURRICULUM_EXCEPTION_SUBMITTED',
        resource: 'STUDENT_ACADEMIC_CURRICULUM',
        details: { studentId: cleanId, exceptionId: result.id, action, courseId },
        ipAddress: clientIp(req),
      });
      res.status(201); return await sendJsonAfterPersistence(res, { success: true, exception: result });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Curriculum exception could not be submitted.';
      const conflict = /already|must have|not currently|not already|no longer current/i.test(msg);
      res.status(conflict ? 409 : 400); return await sendJsonAfterPersistence(res, { success: false, message: msg });
    }
  }
);

progressionRouter.post(
  '/curriculum-exceptions/:exceptionId/review',
  authenticateToken,
  requireRoles('REGISTRAR', 'SUPER_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const decision = body.decision;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : null;
    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Decision must be APPROVE or REJECT.' });
    }
    if (decision === 'REJECT' && !reason) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A reason is required when rejecting an exception.',
      });
    }

    const actor = req.user!;
    try {
      const result = await reviewStudentCurriculumException(
        String(req.params.exceptionId || ''),
        actor.id,
        decision,
        reason
      );
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action:
          decision === 'APPROVE'
            ? 'STUDENT_CURRICULUM_EXCEPTION_APPROVED'
            : 'STUDENT_CURRICULUM_EXCEPTION_REJECTED',
        resource: 'STUDENT_ACADEMIC_CURRICULUM',
        details: {
          exceptionId: result.exceptionId,
          studentId: result.studentId,
          decision,
          action: result.action,
          reason: decision === 'REJECT' ? reason : null,
        },
        ipAddress: clientIp(req),
      });
      return await sendJsonAfterPersistence(res, { success: true, result });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Curriculum exception review could not be completed.';
      const notFound = /not found/i.test(msg);
      const conflict = /only a |cannot |no longer current|could not be excluded/i.test(msg);
      res.status(notFound ? 404 : conflict ? 409 : 400); return await sendJsonAfterPersistence(res, { success: false, message: msg });
    }
  }
);

progressionRouter.post(
  '/students/:studentId/progression/initialize',
  authenticateToken,
  requireRoles('INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    const body = req.body || {};
    const academicSession =
      typeof body.academicSession === 'string' ? body.academicSession.trim() : '';
    if (!cleanId || !academicSession) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Student ID and academic session are required.',
      });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
    }

    const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
    if (!programme || programme.qualification !== 'ND') {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Progression currently supports National Diploma students only.',
      });
    }

    const actor = req.user!;
    try {
      const result = await initializeStudentProgressionPg({
        studentId: cleanId,
        programmeId: student.programmeId,
        academicSession,
        decidedBy: actor.id,
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: result.created
          ? 'STUDENT_PROGRESSION_INITIALIZED'
          : 'STUDENT_PROGRESSION_ALREADY_INITIALIZED',
        resource: 'STUDENT_ACADEMIC_PROGRESSION',
        details: { studentId: cleanId, academicSession, created: result.created },
        ipAddress: clientIp(req),
      });
      res.status(result.created ? 201 : 200); return await sendJsonAfterPersistence(res, { success: true, ...result });
    } catch (err) {
      const msg =
        err instanceof Error && err.message ? err.message : 'Progression could not be initialized.';
      const status = /required|assignment|programme|snapshots/i.test(msg) ? 409 : 503;
      res.status(status); return await sendJsonAfterPersistence(res, { success: false, message: msg });
    }
  }
);

function incrementAcademicSession(session: string): string {
  const match = /^(\d{4})\s*\/\s*(\d{4})$/.exec(String(session || '').trim());
  if (!match) return session;
  const start = Number(match[1]) + 1;
  const end = Number(match[2]) + 1;
  return `${start}/${end}`;
}

function switchActiveSemesterAfterAdvancement(
  state: Record<string, any>,
  actor: Record<string, any>,
  req: AuthenticatedRequest
): { currentSession: string; currentSemester: string; switched: boolean } {
  if (!state.settings) state.settings = {};
  const prevSem = String(state.settings.currentSemester || 'First Semester');
  const prevSess = String(state.settings.currentSession || '2026/2027');
  let nextSem = prevSem;
  let nextSess = prevSess;
  if (prevSem === 'First Semester') {
    nextSem = 'Second Semester';
  } else {
    nextSem = 'First Semester';
    nextSess = incrementAcademicSession(prevSess);
  }
  state.settings.currentSemester = nextSem;
  state.settings.currentSession = nextSess;
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'ACTIVE_SEMESTER_AUTO_SWITCHED',
    resource: 'INSTITUTION_PROFILE',
    details: { fromSession: prevSess, fromSemester: prevSem, currentSession: nextSess, currentSemester: nextSem },
    ipAddress: clientIp(req),
  });
  return { currentSession: nextSess, currentSemester: nextSem, switched: true };
}

async function handleLiveProgressionAdvance(req: AuthenticatedRequest, res: Response) {
  const cleanId = String(req.params.studentId || '').trim();
  const body = req.body || {};
  const academicSession =
    typeof body.academicSession === 'string' && body.academicSession.trim()
      ? body.academicSession.trim()
      : String(db.getState().settings?.currentSession || '2026/2027');
  if (!cleanId || !academicSession) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Student ID and academic session are required.',
    });
  }

  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.id === cleanId);
  if (!student) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
  }

  const actor = req.user!;
  if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
    res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
  }
  if (actor.role === 'HOD' && actor.departmentId !== student.departmentId) {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: PERMISSION_DENIED_MESSAGE,
    });
  }

  try {
    const outcome = advanceLiveStudentProgression(
      state,
      cleanId,
      academicSession,
      `${actor.fullName} (${actor.role})`
    );
    const decision = outcome.decision;
    const eligibility = outcome.eligibility;
    const periodUpdate = body.skipAutoSemesterSwitch
      ? null
      : switchActiveSemesterAfterAdvancement(state, actor, req);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'STUDENT_PROGRESSION_DECISION_RECORDED',
      resource: 'STUDENT_ACADEMIC_PROGRESSION',
      details: {
        studentId: cleanId,
        academicSession,
        fromStage: decision.fromStage,
        toStage: decision.toStage,
        decisionType: decision.decisionType,
        graduationClass: decision.graduationClass,
        outstandingCourseCount: (decision.outstandingCourseIds || []).length,
        historyId: decision.historyId,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, {
      success: true,
      decision,
      progression: decision,
      eligibility,
      activePeriod: periodUpdate,
    });
  } catch (err) {
    const msg =
      err instanceof Error && err.message
        ? err.message
        : 'Progression decision could not be recorded.';
    const conflict = /already|graduated|withdrawn|supports/i.test(msg);
    return res.status(conflict ? 409 : 400).json({ success: false, message: msg });
  }
}

progressionRouter.post(
  '/students/:studentId/advance',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    await handleLiveProgressionAdvance(req, res);
  }
);

progressionRouter.post(
  '/students/:studentId/progression/advance',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    await handleLiveProgressionAdvance(req, res);
  }
);

const activeBulkAdvanceLocks = new Set<string>();

progressionRouter.post(
  '/bulk-advance',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const actor = req.user!;
    const body = req.body || {};
    const rawIds: unknown[] = Array.isArray(body.studentIds) ? body.studentIds : [];
    const studentIds = Array.from(
      new Set(rawIds.map((id) => String(id || '').trim()).filter(Boolean))
    );
    const academicSession =
      typeof body.academicSession === 'string' && body.academicSession.trim()
        ? body.academicSession.trim()
        : String(db.getState().settings?.currentSession || '2026/2027');

    if (studentIds.length === 0) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Select at least one student for bulk advancement.',
      });
    }
    if (studentIds.length > 500) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Bulk advancement is limited to 500 students per batch.',
      });
    }

    const lockKey = `${actor.id}:${academicSession}`;
    if (activeBulkAdvanceLocks.has(lockKey)) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A bulk advancement batch is already in progress. Please wait for it to finish.',
      });
    }

    activeBulkAdvanceLocks.add(lockKey);
    try {
      const state = db.getState();
      const results: Array<{
        studentId: string;
        matricNumber?: string;
        fullName?: string;
        status: 'ADVANCED' | 'SKIPPED' | 'FAILED';
        decisionType?: string;
        fromStage?: string;
        toStage?: string;
        reason: string;
      }> = [];

      let advancedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const studentId of studentIds) {
        const student = (state.students || []).find((s: any) => s.id === studentId);
        const linkedUser = student
          ? (state.users || []).find((u: any) => u.id === student.userId)
          : null;
        const baseInfo = {
          studentId,
          matricNumber: student?.matricNumber,
          fullName: linkedUser?.fullName || student?.fullName,
        };

        if (!student) {
          failedCount += 1;
          results.push({
            ...baseInfo,
            status: 'FAILED',
            reason: 'Student record not found.',
          });
          continue;
        }

        if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
          failedCount += 1;
          results.push({
            ...baseInfo,
            status: 'FAILED',
            reason: PERMISSION_DENIED_MESSAGE,
          });
          continue;
        }

        const stage = resolveStudentCurrentStage(student);
        const progStatus = student.progressionStatus || '';
        if (stage === 'GRADUATED' || progStatus === 'GRADUATED') {
          skippedCount += 1;
          results.push({
            ...baseInfo,
            status: 'SKIPPED',
            fromStage: stage,
            reason: 'Student has already graduated.',
          });
          continue;
        }
        if (progStatus === 'WITHDRAWN') {
          skippedCount += 1;
          results.push({
            ...baseInfo,
            status: 'SKIPPED',
            fromStage: stage,
            reason: 'Withdrawn students cannot be advanced.',
          });
          continue;
        }
        if (
          Array.isArray(state.progressionHistory) &&
          state.progressionHistory.some(
            (h: any) => h.studentId === studentId && h.session === academicSession
          )
        ) {
          skippedCount += 1;
          results.push({
            ...baseInfo,
            status: 'SKIPPED',
            fromStage: stage,
            reason: `Progression decision already recorded for ${academicSession}.`,
          });
          continue;
        }

        try {
          const outcome = advanceLiveStudentProgression(
            state,
            studentId,
            academicSession,
            `${actor.fullName} (${actor.role})`,
            'BULK'
          );
          advancedCount += 1;
          results.push({
            ...baseInfo,
            status: 'ADVANCED',
            decisionType: outcome.decision.decisionType,
            fromStage: outcome.decision.fromStage,
            toStage: outcome.decision.toStage,
            reason: outcome.decision.reason,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Advancement failed.';
          if (/already|graduated|withdrawn|supports/i.test(msg)) {
            skippedCount += 1;
            results.push({
              ...baseInfo,
              status: 'SKIPPED',
              fromStage: stage,
              reason: msg,
            });
          } else {
            failedCount += 1;
            results.push({
              ...baseInfo,
              status: 'FAILED',
              fromStage: stage,
              reason: msg,
            });
          }
        }
      }

      let activePeriod = null;
      if (advancedCount > 0) {
        if (!body.skipAutoSemesterSwitch) {
          activePeriod = switchActiveSemesterAfterAdvancement(state, actor, req);
        }
        db.saveState();
      }

      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'ACADEMIC_PROGRESSION_BULK_ADVANCED',
        resource: 'STUDENT_ACADEMIC_PROGRESSION',
        details: {
          academicSession,
          totalRequested: studentIds.length,
          advancedCount,
          skippedCount,
          failedCount,
        },
        ipAddress: clientIp(req),
      });

      return await sendJsonAfterPersistence(res, {
        success: true,
        academicSession,
        totalRequested: studentIds.length,
        advancedCount,
        skippedCount,
        failedCount,
        results,
        activePeriod,
      });
    } finally {
      activeBulkAdvanceLocks.delete(lockKey);
    }
  }
);

// Advancement Requests (HoD initiates -> Dean approves within School)
progressionRouter.get(
  '/advancement-requests',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD'),
  (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const actor = req.user!;
    let list = [...(state.advancementRequests || [])];
    if (actor.role === 'DEAN') {
      list = list.filter((r: any) =>
        canDeanAccessSchoolRecord(state, actor, r.schoolId, r.departmentId)
      );
    } else if (actor.role === 'HOD') {
      list = list.filter((r: any) => r.departmentId === actor.departmentId);
    }
    list.sort((a: any, b: any) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return res.json({ success: true, requests: list });
  }
);

progressionRouter.post(
  '/advancement-requests',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const actor = req.user!;
    const body = req.body || {};
    const studentIds: string[] = Array.isArray(body.studentIds)
      ? body.studentIds.map((x: any) => String(x || '').trim()).filter(Boolean)
      : body.studentId
      ? [String(body.studentId).trim()]
      : [];
    if (studentIds.length === 0) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select at least one student to initiate advancement.' });
    }
    const targetSession = String(body.targetSession || state.settings?.currentSession || '2026/2027').trim();
    if (!Array.isArray(state.advancementRequests)) state.advancementRequests = [];

    const created: any[] = [];
    for (const sid of studentIds) {
      const student = (state.students || []).find((s: any) => s.id === sid);
      if (!student) continue;
      if (actor.role === 'HOD' && student.departmentId !== actor.departmentId) {
        res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      const alreadyPending = state.advancementRequests.some(
        (r: any) => r.studentId === sid && r.targetSession === targetSession && r.status === 'PENDING'
      );
      if (alreadyPending) continue;
      const usr = (state.users || []).find((u: any) => u.id === student.userId);
      const item = {
        id: `advreq-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        studentId: sid,
        studentName: usr?.fullName || student.fullName || 'Student',
        matricNumber: student.matricNumber,
        schoolId: getStudentSchoolId(state, student),
        departmentId: student.departmentId,
        programmeId: student.programmeId,
        fromLevel: student.level,
        targetSession,
        initiatedByUserId: actor.id,
        initiatedByName: actor.fullName,
        initiatedByRole: actor.role,
        notes: String(body.notes || '').trim(),
        status: 'PENDING',
        createdAt: utcNowIso(),
      };
      state.advancementRequests.push(item);
      created.push(item);
    }

    db.saveState();
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, requests: created });
  }
);

progressionRouter.patch(
  '/advancement-requests/:requestId/review',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const requestId = String(req.params.requestId || '').trim();
    const state = db.getState();
    const request = (state.advancementRequests || []).find((r: any) => r.id === requestId);
    if (!request) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Advancement request not found.' });
    }
    const actor = req.user!;
    if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, request.schoolId, request.departmentId)) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (request.status !== 'PENDING') {
      res.status(409); return await sendJsonAfterPersistence(res, { success: false, message: 'This advancement request has already been reviewed.' });
    }
    const decision = String(req.body?.decision || '').toUpperCase();
    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Decision must be APPROVE or REJECT.' });
    }
    request.reviewedByUserId = actor.id;
    request.reviewedByName = `${actor.fullName} (${actor.role})`;
    request.reviewNotes = String(req.body?.notes || '').trim();
    request.reviewedAt = utcNowIso();

    let progressionOutcome = null;
    let activePeriod = null;
    if (decision === 'APPROVE') {
      try {
        progressionOutcome = advanceLiveStudentProgression(
          state,
          request.studentId,
          request.targetSession,
          request.reviewedByName
        );
        request.status = 'APPROVED';
        if (!req.body?.skipAutoSemesterSwitch) {
          activePeriod = switchActiveSemesterAfterAdvancement(state, actor, req);
        }
      } catch (err) {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          message: err instanceof Error ? err.message : 'Unable to execute advancement.',
        });
      }
    } else {
      request.status = 'REJECTED';
    }

    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, request, progression: progressionOutcome, activePeriod });
  }
);

progressionRouter.post(
  '/students/:studentId/approve-graduation',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.studentId || '').trim();
    if (!cleanId) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Student ID is required.' });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
    }

    const actor = req.user!;
    if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }

    const body = req.body || {};
    const academicSession =
      typeof body.academicSession === 'string' && body.academicSession.trim()
        ? body.academicSession.trim()
        : undefined;
    const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : undefined;
    const actorLabel = `${actor.fullName} (${actor.role})`;

    try {
      const outcome = approveStudentGraduation(state, cleanId, {
        academicSession,
        approvedBy: actorLabel,
        approvedByUserId: actor.id,
        notes,
      });
      db.saveState();
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'STUDENT_GRADUATION_APPROVED',
        resource: 'STUDENT_ACADEMIC_PROGRESSION',
        details: {
          studentId: cleanId,
          matricNumber: student.matricNumber,
          academicSession: outcome.decision.academicSession,
          fromStage: outcome.decision.fromStage,
          toStage: outcome.decision.toStage,
          graduationClass: outcome.decision.graduationClass,
          graduationDate: outcome.decision.graduationDate,
          approvedBy: actorLabel,
          historyId: outcome.decision.historyId,
          notes: notes || null,
        },
        ipAddress: clientIp(req),
      });

      const linkedUser = (state.users || []).find((u: any) => u.id === student.userId);
      return await sendJsonAfterPersistence(res, {
        success: true,
        decision: outcome.decision,
        progression: outcome.decision,
        eligibility: outcome.eligibility,
        student: {
          ...outcome.student,
          fullName: linkedUser?.fullName || outcome.student.fullName || 'Student',
        },
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Graduation approval could not be completed.';
      const status = /not found/i.test(msg)
        ? 404
        : /already|withdrawn|not yet eligible|must be published|must advance|only|configured|outstanding|blocked|failed|minimum|passed|required/i.test(msg)
        ? 409
        : 400;
      res.status(status); return await sendJsonAfterPersistence(res, { success: false, message: msg });
    }
  }
);

progressionRouter.post(
  '/bulk-approve-graduation',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const actor = req.user!;
    const actorLabel = `${actor.fullName} (${actor.role})`;
    const body = req.body || {};
    const rawIds: unknown[] = Array.isArray(body.studentIds) ? body.studentIds : [];
    const studentIds = Array.from(
      new Set(rawIds.map((id) => String(id || '').trim()).filter(Boolean))
    );
    const academicSession =
      typeof body.academicSession === 'string' && body.academicSession.trim()
        ? body.academicSession.trim()
        : undefined;
    const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : undefined;

    if (studentIds.length === 0) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Select at least one eligible student for graduation approval.',
      });
    }
    if (studentIds.length > 500) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Batch graduation approval is limited to 500 students per batch.',
      });
    }

    const state = db.getState();
    const results: Array<{
      studentId: string;
      matricNumber?: string;
      fullName?: string;
      status: 'APPROVED' | 'SKIPPED' | 'FAILED';
      graduationClass?: string | null;
      reason: string;
    }> = [];
    let approvedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const studentId of studentIds) {
      const student = (state.students || []).find((s: any) => s.id === studentId);
      const linkedUser = student
        ? (state.users || []).find((u: any) => u.id === student.userId)
        : null;
      const baseInfo = {
        studentId,
        matricNumber: student?.matricNumber,
        fullName: linkedUser?.fullName || student?.fullName,
      };

      if (!student) {
        failedCount += 1;
        results.push({ ...baseInfo, status: 'FAILED', reason: 'Student record not found.' });
        continue;
      }

      if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        failedCount += 1;
        results.push({ ...baseInfo, status: 'FAILED', reason: PERMISSION_DENIED_MESSAGE });
        continue;
      }

      try {
        const outcome = approveStudentGraduation(state, studentId, {
          academicSession,
          approvedBy: actorLabel,
          approvedByUserId: actor.id,
          notes,
        });
        approvedCount += 1;
        results.push({
          ...baseInfo,
          status: 'APPROVED',
          graduationClass: outcome.decision.graduationClass,
          reason: outcome.decision.reason,
        });
        db.logAudit({
          userId: actor.id,
          userEmail: actor.email,
          action: 'STUDENT_GRADUATION_APPROVED',
          resource: 'STUDENT_ACADEMIC_PROGRESSION',
          details: {
            studentId,
            matricNumber: student.matricNumber,
            academicSession: outcome.decision.academicSession,
            graduationClass: outcome.decision.graduationClass,
            approvedBy: actorLabel,
            historyId: outcome.decision.historyId,
            batch: true,
          },
          ipAddress: clientIp(req),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Graduation approval failed.';
        if (/already|withdrawn|not yet eligible|must be published|must advance|only|configured|outstanding/i.test(msg)) {
          skippedCount += 1;
          results.push({ ...baseInfo, status: 'SKIPPED', reason: msg });
        } else {
          failedCount += 1;
          results.push({ ...baseInfo, status: 'FAILED', reason: msg });
        }
      }
    }

    if (approvedCount > 0) {
      db.saveState();
    }

    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'ACADEMIC_GRADUATION_BULK_APPROVED',
      resource: 'STUDENT_ACADEMIC_PROGRESSION',
      details: {
        academicSession: academicSession || state.settings?.currentSession || null,
        totalRequested: studentIds.length,
        approvedCount,
        skippedCount,
        failedCount,
      },
      ipAddress: clientIp(req),
    });

    return await sendJsonAfterPersistence(res, {
      success: true,
      totalRequested: studentIds.length,
      approvedCount,
      skippedCount,
      failedCount,
      results,
    });
  }
);

progressionRouter.post(
  '/students/:studentId/progression/management-pass',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const actor = req.user!;
    if (!canApproveExtensionYearThreeManagementPass(actor)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only the Rector or SUPER_ADMIN may approve an Extension Year 3 management pass.',
      });
    }

    const cleanId = String(req.params.studentId || '').trim();
    const body = req.body || {};
    const academicSession =
      typeof body.academicSession === 'string' ? body.academicSession.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!cleanId || !academicSession || !reason) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Student ID, academic session and approval reason are required.',
      });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === cleanId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student record not found.' });
    }

    const prog = (state.programmes || []).find((p: any) => p.id === student.programmeId);
    if (!prog || prog.qualification !== 'ND') {
      res.status(422); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Management pass currently supports National Diploma students only.',
      });
    }

    try {
      const client = await getPgClient();
      if (!client) throw new Error('PostgreSQL is not configured.');
      let reqRows: any[] = [];
      try {
        const resReq = await client.query(
          'SELECT course_id FROM student_academic_required_courses WHERE student_id = $1 AND is_required = TRUE',
          [cleanId]
        );
        reqRows = resReq.rows;
      } finally {
        client.release();
      }

      if (reqRows.length === 0) {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'No effective required-course snapshots exist for this student.',
        });
      }

      const authoritative = await listAuthoritativePublishedAcademicResults({ studentId: cleanId });
      const outstandingCourseIds: string[] = [];
      const missingResultCourseIds: string[] = [];

      for (const row of reqRows) {
        const cid = String(row.course_id);
        const courseResults = authoritative.results
          .filter((item: any) => item.course_id === cid)
          .map((item: any) => ({
            status: 'PUBLISHED',
            totalScore: item.total_score,
            grade: item.grade,
            session: item.academic_session,
            semester: item.semester,
          }));
        const evaluation = evaluateCourseResults(courseResults, ND_PASS_MARK);
        if (evaluation.status !== 'PASSED') {
          outstandingCourseIds.push(cid);
          if (
            evaluation.status === 'MISSING_RESULT' ||
            evaluation.status === 'UNPUBLISHED_RESULT'
          ) {
            missingResultCourseIds.push(cid);
          }
        }
      }

      if (outstandingCourseIds.length === 0) {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          message:
            'All effective required courses have published passing results; use normal academic clearance instead.',
        });
      }

      const result = await approveExtensionYearThreeManagementPass({
        studentId: cleanId,
        academicSession,
        approverUserId: actor.id,
        reason,
        outstandingCourseIds,
        missingResultCourseIds,
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'STUDENT_EXTENSION_YEAR_THREE_MANAGEMENT_PASS_APPROVED',
        resource: 'STUDENT_ACADEMIC_PROGRESSION',
        details: {
          studentId: cleanId,
          academicSession,
          historyId: result.historyId,
          reason,
          actorRole: actor.role,
          actingOnBehalfOf: actor.role === 'SUPER_ADMIN' ? 'RECTOR' : null,
        },
        ipAddress: clientIp(req),
      });
      return await sendJsonAfterPersistence(res, { success: true, progression: result });
    } catch (err) {
      const msg =
        err instanceof Error && err.message ? err.message : 'Management pass could not be approved.';
      const conflict =
        /not found|programme|only to students|only be available|Extension Year 3|outstanding course/i.test(
          msg
        );
      res.status(conflict ? 409 : 503); return await sendJsonAfterPersistence(res, { success: false, message: msg });
    }
  }
);

// ==================== CURRICULUM MAPPING ROUTES (/curriculum/*) ====================

progressionRouter.get(
  '/curriculum/mappings',
  authenticateToken,
  requireRoles(...MAPPING_READERS),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const programmeId =
        typeof req.query.programmeId === 'string' && req.query.programmeId.trim()
          ? req.query.programmeId.trim()
          : null;
      const cohortSession =
        typeof req.query.cohortSession === 'string' && req.query.cohortSession.trim()
          ? req.query.cohortSession.trim()
          : null;
      const scopedIds = readableProgrammeIds(req.user);
      if (scopedIds !== null) {
        if (programmeId && !scopedIds.includes(programmeId)) {
          return res.status(403).json({
            success: false,
            message: 'You do not have read access to this programme.',
          });
        }
        if (scopedIds.length === 0) {
          return res.json({ success: true, mappings: [] });
        }
        const mappings = await listCurriculumMappings({
          programmeId,
          programmeIds: programmeId ? null : scopedIds,
          cohortSession,
        });
        return res.json({ success: true, mappings });
      }
      const mappings = await listCurriculumMappings({ programmeId, cohortSession });
      return res.json({ success: true, mappings });
    } catch {
      return res.status(503).json({
        success: false,
        message:
          'Curriculum mapping storage is unavailable. Confirm that migration 006 has been installed in the target environment.',
      });
    }
  }
);

progressionRouter.get(
  '/curriculum/mappings/:mappingId',
  authenticateToken,
  requireRoles(...MAPPING_READERS),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const mapping = await getCurriculumMapping(String(req.params.mappingId || ''));
      if (!mapping) {
        return res.status(404).json({ success: false, message: 'Curriculum mapping not found.' });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        return res.status(403).json({
          success: false,
          message: 'You do not have read access to this programme.',
        });
      }
      return res.json({ success: true, mapping });
    } catch {
      return res.status(503).json({
        success: false,
        message:
          'Curriculum mapping storage is unavailable. Confirm that migration 006 has been installed in the target environment.',
      });
    }
  }
);

progressionRouter.post(
  '/curriculum/mappings',
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const programmeId = typeof body.programmeId === 'string' ? body.programmeId.trim() : '';
    const cohortSession = typeof body.cohortSession === 'string' ? body.cohortSession.trim() : '';
    if (!programmeId || !cohortSession) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Programme ID and cohort session are required.',
      });
    }

    const state = db.getState();
    const programme = (state.programmes || []).find((p: any) => p.id === programmeId);
    if (!programme) {
      res.status(404); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Programme not found in the institutional catalogue.',
      });
    }
    if (!hasProgrammeScope(req.user, programmeId)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You do not have academic authority over this programme.',
      });
    }

    const actor = req.user!;
    try {
      const mapping = await createCurriculumMapping(programmeId, cohortSession, actor.id);
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'CURRICULUM_MAPPING_CREATED',
        resource: 'ACADEMIC_CURRICULUM_MAPPING',
        details: {
          mappingId: mapping.id,
          programmeId,
          cohortSession,
          version: mapping.version,
        },
        ipAddress: clientIp(req),
      });
      res.status(201); return await sendJsonAfterPersistence(res, { success: true, mapping });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);

progressionRouter.post(
  '/curriculum/mappings/:mappingId/courses',
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req: AuthenticatedRequest, res: Response) => {
    const mappingId = String(req.params.mappingId || '');
    const body = req.body || {};
    const courseId = typeof body.courseId === 'string' ? body.courseId.trim() : '';
    if (!courseId) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Course ID is required.' });
    }

    try {
      const mapping = await getCurriculumMapping(mappingId);
      if (!mapping) {
        res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Curriculum mapping not found.' });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'You do not have academic authority over this programme.',
        });
      }
      if (mapping.status !== 'DRAFT') {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Courses can only be changed while a mapping is in DRAFT status.',
        });
      }

      const state = db.getState();
      const programme = (state.programmes || []).find((p: any) => p.id === mapping.programmeId);
      const course = (state.courses || []).find((c: any) => c.id === courseId);
      if (!programme || !course) {
        res.status(404); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Programme or course was not found in the institutional catalogue.',
        });
      }

      const structure = programme.academicStructure;
      if (!structure || typeof structure !== 'object' || !Array.isArray(structure.stages) || structure.stages.length === 0) {
        res.status(422); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Configure the programme academic stages and periods before creating curriculum mappings.',
        });
      }

      const stageCode = typeof body.stageCode === 'string' ? body.stageCode.trim() : '';
      const periodCode = typeof body.periodCode === 'string' ? body.periodCode.trim() : '';
      const classification =
        typeof body.classification === 'string' ? body.classification.trim().toUpperCase() : '';
      if (!stageCode || !periodCode) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Stage code and period code are required.',
        });
      }
      if (!['COMPULSORY', 'ELECTIVE', 'OPTIONAL'].includes(classification)) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Classification must be COMPULSORY, ELECTIVE or OPTIONAL.',
        });
      }

      const stage = structure.stages.find((st: any) => st.code === stageCode);
      if (!stage) {
        res.status(422); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'The selected stage is not configured for this programme.',
        });
      }
      const period = (stage.periods || []).find((pr: any) => pr.code === periodCode);
      if (!period) {
        res.status(422); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'The selected period is not configured within the selected stage.',
        });
      }

      if (course.programmeId && course.programmeId !== programme.id) {
        res.status(422); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'The selected course belongs to a different programme.',
        });
      }
      if (!course.programmeId && course.departmentId !== programme.departmentId) {
        res.status(422); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'The selected course is not assigned to this programme or its department.',
        });
      }

      const legacyLevel =
        (stage.label === 'ND I' || stage.label === 'ND II') && course.level === stage.label
          ? course.level
          : null;
      const legacySemester =
        (period.label === 'First Semester' || period.label === 'Second Semester') &&
        course.semester === period.label
          ? course.semester
          : null;

      const result = await addCurriculumCourse(mappingId, {
        courseId: course.id,
        courseCode: course.code,
        courseTitle: course.title,
        stageCode: stage.code,
        stageLabel: stage.label,
        periodCode: period.code,
        periodLabel: period.label,
        classification,
        legacyLevel,
        legacySemester,
        creditUnits: course.creditUnits ?? 3,
      });
      const actor = req.user!;
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'CURRICULUM_MAPPING_COURSE_ADDED',
        resource: 'ACADEMIC_CURRICULUM_MAPPING',
        details: { mappingId: mapping.id, courseId: course.id, courseCode: course.code },
        ipAddress: clientIp(req),
      });
      res.status(201); return await sendJsonAfterPersistence(res, { success: true, course: result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);

progressionRouter.delete(
  '/curriculum/mappings/:mappingId/courses/:courseId',
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req: AuthenticatedRequest, res: Response) => {
    const mappingId = String(req.params.mappingId || '');
    const courseId = String(req.params.courseId || '');
    try {
      const mapping = await getCurriculumMapping(mappingId);
      if (!mapping) {
        res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Curriculum mapping not found.' });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'You do not have academic authority over this programme.',
        });
      }
      const result = await removeCurriculumCourse(mappingId, courseId);
      const actor = req.user!;
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'CURRICULUM_MAPPING_COURSE_REMOVED',
        resource: 'ACADEMIC_CURRICULUM_MAPPING',
        details: { mappingId, courseId },
        ipAddress: clientIp(req),
      });
      return await sendJsonAfterPersistence(res, { success: true, result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);

progressionRouter.post(
  '/curriculum/mappings/:mappingId/submit',
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req: AuthenticatedRequest, res: Response) => {
    const mappingId = String(req.params.mappingId || '');
    try {
      const mapping = await getCurriculumMapping(mappingId);
      if (!mapping) {
        res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Curriculum mapping not found.' });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'You do not have academic authority over this programme.',
        });
      }
      const actor = req.user!;
      const result = await submitCurriculumMapping(mappingId, actor.id);
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'CURRICULUM_MAPPING_SUBMITTED',
        resource: 'ACADEMIC_CURRICULUM_MAPPING',
        details: { mappingId },
        ipAddress: clientIp(req),
      });
      return await sendJsonAfterPersistence(res, { success: true, result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);

progressionRouter.post(
  '/curriculum/mappings/:mappingId/review',
  authenticateToken,
  requireRoles('REGISTRAR', 'SUPER_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const mappingId = String(req.params.mappingId || '');
    const body = req.body || {};
    const decision = body.decision;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : null;
    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Decision must be APPROVE or REJECT.' });
    }
    if (decision === 'REJECT' && !reason) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A reason is required when rejecting a mapping.',
      });
    }

    const actor = req.user!;
    try {
      const result = await reviewCurriculumMapping(mappingId, actor.id, decision, reason);
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action:
          decision === 'APPROVE'
            ? 'CURRICULUM_MAPPING_APPROVED'
            : 'CURRICULUM_MAPPING_REJECTED',
        resource: 'ACADEMIC_CURRICULUM_MAPPING',
        details: {
          mappingId,
          decision,
          reason: decision === 'REJECT' ? reason : null,
          isCurrent: (result as any).isCurrent,
        },
        ipAddress: clientIp(req),
      });
      return await sendJsonAfterPersistence(res, { success: true, result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);

export default progressionRouter;
