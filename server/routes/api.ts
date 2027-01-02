import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { Router, type NextFunction, type Response } from 'express';
import {
  JWT_SECRET,
  PERMISSION_DENIED_MESSAGE,
  authenticateToken,
  canDeanAccessSchoolRecord,
  canExamOfficerModerateResult,
  canHodApproveResult,
  canManageStagingDemoData,
  generateToken,
  getDepartmentSchoolId,
  getStudentSchoolId,
  isHodApprovedForPublication,
  requireRoles,
  type AuthenticatedRequest,
} from '../auth';
import {
  computeGradeAndPoints,
  db,
  hashPassword,
  isPlaceholderCourseTitle,
  requireSetting,
  utcNowIso,
  verifyPassword,
} from '../db';
import { postgresAuthRepository } from '../persistence/postgresAuthRepository';
import { postgresUserCredentialRepository } from '../persistence/postgresUserCredentialRepository';
import { resetPostgresFeeObligation } from '../persistence/postgresFeeCorrectionRepository';
import {
  hasStudentPaidAcceptanceFee,
  resolveAcceptanceFeeAmount,
} from '../services/acceptanceFee';
import {
  createPaystackReference,
  getPaystackConfig,
  initializePaystackTransaction,
  toPaystackKobo,
  validatePaystackTransaction,
  verifyPaystackTransaction,
} from '../services/paystack';
import { resolveDocumentCatalogFeeSafe, getStudentFeesPg, getStudentPaymentHistoryPg, resolveMysqlApplicationFee, resolveAcceptanceFeeAmountFromRegistry, resolveApplicationFeeAmountFromRegistry } from '../services/fees';
import { evaluateMysqlAcceptanceFeeEligibility } from '../services/registrationEligibility';
import { snapshotDocumentCmsSettings } from '../../shared/documentCmsSnapshot';
import { listSqliteStudentFeeObligations } from '../services/sqliteFeeRepository';
import {
  buildStudentFeeSummary,
  evaluateDocumentPaymentGate,
  reconcileStudentInvoicesAndPayments,
  syncFeeWaiverCollection,
} from '../services/studentFinance';
import {
  emptyDatabaseExceptUsers,
  getDemoSeedStatus,
  preserveEditedDemoStudentAndClean,
  reseedDatabaseDefaultsPreservingUsers,
  seedDemoAcademicData,
  seedGeneralAgricDepartmentAndProgramme,
  unseedDemoAcademicData,
} from '../services/demoData';
import {
  activateAdmissionFeeObligations,
  listRetryableAdmissionFeeActivations,
} from '../services/fees';
import {
  appendAcademicResultEvent,
  computeHonoursClassFromCgpa,
  evaluateNdGraduationEligibility,
  listAcademicResultAttempts,
  reassessAllNdStudentsGraduation,
  reassessAndSyncNdGraduation,
} from '../services/progression';
import { resetApplicationAdmissionState } from '../services/admissionReset';
import {
  initializePaystackTestMock,
  isPaystackTestMockEnabled,
  verifyPaystackTestMockTransaction,
} from '../services/paystackTestMock';
import { sendJsonAfterPersistence } from './persistenceResponse';
import { createPostgresImpersonationSession, PostgresImpersonationError } from '../services/postgresImpersonation';

const apiRouter = Router();

const PAYSTACK_TEST_MOCK_SOURCE = 'EDOCASTI_PAYSTACK_TEST_MOCK';
function isVerifiedApplicationFeeSource(source: unknown): boolean {
  return source === 'PAYSTACK_SERVER_API' ||
    (source === PAYSTACK_TEST_MOCK_SOURCE && isPaystackTestMockEnabled());
}

const paymentProviderUnavailable = (
  _req: AuthenticatedRequest,
  res: Response
): void => {
  res.status(503).json({
    success: false,
    code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
    message: 'Online payment settlement is temporarily unavailable because verified payment-provider integration is not configured. No payment has been recorded.',
    paymentRecorded: false,
  });
};


// Reject state-changing HTTP methods before they reach route handlers.
apiRouter.use((req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (
    process.env.EDOCASTI_READ_ONLY_DATA === 'true' &&
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())
  ) {
    return res.status(403).json({
      success: false,
      message: 'This application is running in read-only inspection mode.',
    });
  }

  next();
});

function clientIp(req: AuthenticatedRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || 'unknown';
  return String(raw).split(',')[0].trim();
}

function requireExactSuperAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const actor = req.user;
  if (!actor) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }
  if (!canManageStagingDemoData(actor.role)) {
    return res.status(403).json({
      success: false,
      message: 'Only the SUPER_ADMIN role may manage staging demo data.',
    });
  }
  return next();
}

function isProfilePhotoLocked(state: Record<string, any>, user: Record<string, any> | undefined): boolean {
  if (!user) return false;
  const userId = user.id;
  if (user.role === 'STUDENT') return true;
  if ((state.students || []).some((s: any) => s.userId === userId)) return true;
  if (
    (state.applications || []).some(
      (a: any) =>
        a.userId === userId &&
        (a.admissionDecisionStatus === 'ADMITTED' || a.status === 'ACCEPTED') &&
        !a.isUnlockedForEdit
    )
  ) {
    return true;
  }
  return false;
}

function serializeAuthUser(state: Record<string, any>, user: Record<string, any>) {
  return {
    id: user.id,
    username: user.username || '',
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    phone: user.phone,
    photoUrl: user.photoUrl,
    signatureUrl: user.signatureUrl || '',
    designation: user.designation || '',
    schoolId: user.schoolId || (user.departmentId ? getDepartmentSchoolId(state, user.departmentId) : undefined),
    departmentId: user.departmentId,
    photoLocked: isProfilePhotoLocked(state, user),
    createdAt: user.createdAt,
    lastLogin: user.lastLogin,
  };
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

const ALLOWED_USER_ROLES = new Set([
  'SUPER_ADMIN',
  'INSTITUTION_ADMIN',
  'RECTOR',
  'REGISTRAR',
  'DEAN',
  'ADMISSIONS_OFFICER',
  'HOD',
  'LECTURER',
  'EXAM_OFFICER',
  'BURSAR',
  'STUDENT',
  'APPLICANT',
]);

function countActiveSuperAdmins(state: Record<string, any>): number {
  return (state.users || []).filter(
    (u: any) => u.role === 'SUPER_ADMIN' && u.isActive !== false && !u.isLocked
  ).length;
}

function enrichResultWithCourse(state: Record<string, any>, r: Record<string, any>): Record<string, any> {
  const course = (state.courses || []).find((c: any) => c.id === r.courseId);
  return {
    ...r,
    courseCode: course?.code || r.courseCode || r.courseId,
    courseTitle: course?.title || r.courseTitle || 'Untitled Course',
    creditUnits: course ? Number(course.creditUnits ?? 3) : Number(r.creditUnits ?? 3),
    courseLevel: course?.level || r.level || '',
    courseSemester: course?.semester || r.semester || requireSetting(state, 'currentSemester', 'Current Semester'),
  };
}

function sanitizeResultForStudent(state: Record<string, any>, r: Record<string, any>): Record<string, any> {
  const enriched = enrichResultWithCourse(state, r);
  const isPublished = r.status === 'PUBLISHED';
  const gradePoint = isPublished ? Number(enriched.gradePoint ?? 0) : null;
  const remark = isPublished
    ? (gradePoint !== null && gradePoint > 0 ? 'Pass' : 'Fail')
    : null;

  return {
    id: enriched.id,
    courseId: enriched.courseId,
    courseCode: enriched.courseCode,
    courseTitle: enriched.courseTitle,
    creditUnits: enriched.creditUnits,
    courseLevel: enriched.courseLevel,
    courseSemester: enriched.courseSemester,
    studentId: enriched.studentId,
    matricNumber: enriched.matricNumber,
    studentName: enriched.studentName,
    session: enriched.session,
    semester: enriched.courseSemester || enriched.semester,
    totalScore: isPublished ? enriched.totalScore : null,
    grade: isPublished ? enriched.grade : null,
    gradePoint,
    remark,
    status: enriched.status,
    publishedAt: isPublished ? enriched.publishedAt : undefined,
    hideScoreBreakdown: true,
  };
}

async function resolveOptionalUserFromReq(
  req: AuthenticatedRequest,
  res: Response,
): Promise<Record<string, any> | null> {
  const authHeader = String(req.headers.authorization || '');
  const queryToken = typeof req.query?.token === 'string' ? req.query.token : '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : queryToken;
  if (!token) return null;
  let decoded: jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
  } catch {
    return null;
  }
  const userId = typeof decoded.sub === 'string' ? decoded.sub : '';
  const sessionId = typeof decoded.jti === 'string' ? decoded.jti : '';
  if (sessionId) {
    if (!userId) return null;
    try {
      const session = await postgresAuthRepository.findActiveSession(sessionId, userId);
      if (!session) return null;
      const user = await postgresUserCredentialRepository.findCredentialsById(userId);
      if (!user || !user.isActive || user.isLocked) return null;
      const tokenImpersonator = typeof decoded.impersonatedBy === 'string' ? decoded.impersonatedBy : null;
      if ((session.impersonatedBy || null) !== tokenImpersonator) return null;
      return user;
    } catch {
      res.status(503).json({ success: false, message: 'Authentication service is temporarily unavailable.' });
      return null;
    }
  }
  const user = (db.getState().users || []).find((u: any) => u.id === userId);
  if (!user || user.isActive === false || user.isLocked) return null;
  return user;
}

// ==================== STAGING DEMO DATA ====================

apiRouter.get(
  '/staging/demo-data/status',
  authenticateToken,
  requireExactSuperAdmin,
  (_req: AuthenticatedRequest, res: Response) => {
    try {
      return res.json(getDemoSeedStatus());
    } catch (err: any) {
      return res.status(403).json({
        success: false,
        message: err?.message || 'Demo data controls unavailable.',
      });
    }
  }
);

apiRouter.post(
  '/staging/demo-data/seed',
  authenticateToken,
  requireExactSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.user!;
      return await sendJsonAfterPersistence(res, seedDemoAcademicData({ id: actor.id, email: actor.email }));
    } catch (err: any) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: err?.message || 'Unable to seed demo data.',
      });
    }
  }
);

apiRouter.post(
  '/staging/demo-data/unseed',
  authenticateToken,
  requireExactSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.user!;
      return await sendJsonAfterPersistence(res, unseedDemoAcademicData({ id: actor.id, email: actor.email }));
    } catch (err: any) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: err?.message || 'Unable to unseed demo data.',
      });
    }
  }
);

apiRouter.post(
  '/staging/demo-data/preserve-student-cleanup',
  authenticateToken,
  requireExactSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.user!;
      return await sendJsonAfterPersistence(res, preserveEditedDemoStudentAndClean({ id: actor.id, email: actor.email }));
    } catch (err: any) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: err?.message || 'Unable to safely clean demo data.',
      });
    }
  }
);

apiRouter.post(
  '/staging/demo-data/empty-except-users',
  authenticateToken,
  requireExactSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.user!;
      return await sendJsonAfterPersistence(res, emptyDatabaseExceptUsers({ id: actor.id, email: actor.email }));
    } catch (err: any) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: err?.message || 'Unable to empty database.',
      });
    }
  }
);

apiRouter.post(
  '/staging/demo-data/reseed-defaults',
  authenticateToken,
  requireExactSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.user!;
      return await sendJsonAfterPersistence(res, reseedDatabaseDefaultsPreservingUsers({ id: actor.id, email: actor.email }));
    } catch (err: any) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: err?.message || 'Unable to reseed default data.',
      });
    }
  }
);

apiRouter.post(
  '/staging/demo-data/seed-general-agric',
  authenticateToken,
  requireExactSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.user!;
      return await sendJsonAfterPersistence(res, seedGeneralAgricDepartmentAndProgramme({ id: actor.id, email: actor.email }));
    } catch (err: any) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: err?.message || 'Unable to seed General Agriculture programme data.',
      });
    }
  }
);

// ==================== GLOBAL SEARCH ====================

apiRouter.get(
  '/search',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  (req: AuthenticatedRequest, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const state = db.getState();

    const matchedStudents: any[] = [];
    for (const s of state.students || []) {
      const u = (state.users || []).find((usr: any) => usr.id === s.userId);
      const prog = (state.programmes || []).find((p: any) => p.id === s.programmeId);
      const item = {
        id: s.id,
        matricNumber: s.matricNumber || '',
        fullName: u ? u.fullName || 'Student' : 'Student',
        email: u ? u.email || '' : '',
        programmeName: prog ? prog.name || '' : '',
        level: s.level,
        cgpa: s.cgpa,
        type: 'STUDENT',
      };
      if (
        !q ||
        item.fullName.toLowerCase().includes(q) ||
        item.matricNumber.toLowerCase().includes(q) ||
        item.programmeName.toLowerCase().includes(q) ||
        item.email.toLowerCase().includes(q)
      ) {
        matchedStudents.push(item);
        if (matchedStudents.length >= 6) break;
      }
    }

    const matchedApplicants: any[] = [];
    for (const a of state.applications || []) {
      const prog = (state.programmes || []).find((p: any) => p.id === a.programmeId);
      const item = {
        id: a.id,
        applicationNumber: a.applicationNumber || '',
        fullName: `${a.firstName || ''} ${a.lastName || ''}`.trim(),
        email: a.email || '',
        programmeName: prog ? prog.name || '' : '',
        status: a.status,
        type: 'APPLICANT',
      };
      if (
        !q ||
        item.fullName.toLowerCase().includes(q) ||
        item.applicationNumber.toLowerCase().includes(q) ||
        item.programmeName.toLowerCase().includes(q) ||
        item.email.toLowerCase().includes(q)
      ) {
        matchedApplicants.push(item);
        if (matchedApplicants.length >= 6) break;
      }
    }

    const matchedCourses: any[] = [];
    for (const c of state.courses || []) {
      if (
        !q ||
        String(c.code || '').toLowerCase().includes(q) ||
        String(c.title || '').toLowerCase().includes(q) ||
        String(c.lecturerName || '').toLowerCase().includes(q)
      ) {
        matchedCourses.push({
          id: c.id,
          code: c.code,
          title: c.title,
          creditUnits: c.creditUnits,
          level: c.level,
          semester: c.semester,
          lecturerName: c.lecturerName,
          type: 'COURSE',
        });
        if (matchedCourses.length >= 6) break;
      }
    }

    const standardDocuments = [
      {
        id: 'doc-admission',
        title: 'Provisional Offer of Admission Letter',
        category: 'Admissions Office',
        slipType: 'ADMISSION_LETTER',
        description: 'Official letter for accepted candidates with security seal',
        type: 'DOCUMENT',
      },
      {
        id: 'doc-reg',
        title: 'Course Registration & Examination Clearance Slip',
        category: 'Academic Registry',
        slipType: 'COURSE_REGISTRATION',
        description: 'Semester approved course enrollment signed by HOD',
        type: 'DOCUMENT',
      },
      {
        id: 'doc-receipt',
        title: 'Official Bursary Electronic Payment Receipt',
        category: 'Bursary & Accounts',
        slipType: 'PAYMENT_RECEIPT',
        description: 'Verified Remita payment acknowledgment and clearance slip',
        type: 'DOCUMENT',
      },
      {
        id: 'doc-result',
        title: 'Official Statement of Academic Results / Transcript',
        category: 'Examination Office',
        slipType: 'RESULT_SLIP',
        description: 'Senate moderated semester grades and CGPA transcript',
        type: 'DOCUMENT',
      },
      {
        id: 'doc-idcard',
        title: 'Student Identity Card Credential',
        category: 'Security & Registry',
        slipType: 'STUDENT_ID',
        description: 'Digital institutional barcode ID card',
        type: 'DOCUMENT',
      },
    ].filter(
      (d) =>
        !q ||
        d.title.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        d.description.toLowerCase().includes(q)
    );

    const portalSections = [
      { title: 'Public College Overview', tab: 'public', subSection: 'overview', description: 'About EDOCASTI, departments, mission and campuses' },
      { title: 'Departments & Academic Programmes', tab: 'public', subSection: 'programmes', description: 'Agricultural, Applied Science and Engineering courses' },
      { title: 'Online Admission Screening Form', tab: 'admissions', subSection: 'form', description: 'Submit biodata and O-Level WAEC/NECO results' },
      { title: 'Applicant Screening Register', tab: 'admissions', subSection: 'screening', description: 'Vetting queue for Admissions Committee & Registrar' },
      { title: 'Student Course Registration', tab: 'student', subSection: 'courses', description: 'Enroll semester credit units and submit to HOD' },
      { title: 'Semester Published Results', tab: 'student', subSection: 'results', description: 'View CGPA breakdown and Senate approved grades' },
      { title: 'Bursary Fee Settlement', tab: 'student', subSection: 'finance', description: 'Pay tuition fees online via Remita' },
      { title: 'Continuous Assessment Grade Entry', tab: 'lecturer', subSection: 'scores', description: 'Lecturer marks input for CA (40) and Exam (60)' },
      { title: 'Practical Farm & Lab Attendance', tab: 'lecturer', subSection: 'attendance', description: 'Register attendees for demonstration farms & workshops' },
      { title: 'Executive Management Analytics', tab: 'admin', subSection: 'analytics', description: 'Institutional KPIs, revenue and departmental charts' },
      { title: 'Institutional Settings & Session', tab: 'admin', subSection: 'settings', description: 'Configure academic session, semester and registration windows' },
      { title: 'User Roles & Access Control (RBAC)', tab: 'admin', subSection: 'users', description: 'Manage accounts, lockouts and role provisioning' },
      { title: 'Security & Governance Audit Trail', tab: 'admin', subSection: 'audit', description: 'Tamper-resistant activity logs of all critical actions' },
      { title: 'Content Management Module (CMS)', tab: 'admin', subSection: 'cms', description: 'Publish news articles, manage bulletins and hero slideshow' },
      { title: 'College News & Press Releases', tab: 'public', subSection: 'news', description: 'Official announcements, agriculture research news and campus notices' },
    ].filter(
      (s) =>
        !q ||
        s.title.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tab.toLowerCase().includes(q)
    );

    return res.json({
      success: true,
      query: q,
      results: {
        students: matchedStudents,
        applicants: matchedApplicants,
        courses: matchedCourses,
        documents: standardDocuments,
        sections: portalSections,
      },
    });
  }
);

// ==================== AUTHENTICATION ====================

apiRouter.post('/auth/login', async (req: AuthenticatedRequest, res: Response) => {
  const { email, username, identifier, password } = req.body || {};
  const loginRaw = String(identifier || email || username || '').trim();
  if (!loginRaw || !password) {
    res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Email/username and password are required.' });
  }

  const state = db.getState();
  const reqEmail = loginRaw.toLowerCase();
  const normalizedReqEmail = reqEmail.replace('@edocasti.edu.ng', '@edocas.edu.ng');
  const user = (state.users || []).find((u: any) => {
    const uEmail = String(u.email || '').toLowerCase().trim();
    const uUsername = String(u.username || '').toLowerCase().trim();
    return (
      uEmail === reqEmail ||
      (uUsername && uUsername === reqEmail) ||
      uEmail.replace('@edocasti.edu.ng', '@edocas.edu.ng') === normalizedReqEmail
    );
  });

  const ip = clientIp(req);
  if (!user) {
    db.logAudit({
      action: 'LOGIN_FAILED',
      resource: 'AUTH',
      details: { email, reason: 'User not found' },
      ipAddress: ip,
    });
    res.status(401); return await sendJsonAfterPersistence(res, { success: false, message: 'Invalid email or password.' }, undefined, { persistOnError: true });
  }

  if (user.isLocked) {
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: 'LOGIN_BLOCKED_LOCKED',
      resource: 'AUTH',
      details: { email },
      ipAddress: ip,
    });
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Account is locked. Please contact the ICT Administrator.',
    }, undefined, { persistOnError: true });
  }

  if (user.isActive === false) {
    res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: 'Account is deactivated.' });
  }

  if (!verifyPassword(String(password), String(user.passwordHash || ''))) {
    user.failedLoginAttempts = Number(user.failedLoginAttempts || 0) + 1;
    if (user.failedLoginAttempts >= 5) {
      user.isLocked = true;
    }
    db.saveState();
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: 'LOGIN_FAILED_PASSWORD',
      resource: 'AUTH',
      details: { email, attempts: user.failedLoginAttempts },
      ipAddress: ip,
    });
    res.status(401); return await sendJsonAfterPersistence(res, {
      success: false,
      message: user.isLocked ? 'Account locked after 5 failed attempts.' : 'Invalid email or password.',
    }, undefined, { persistOnError: true });
  }

  user.failedLoginAttempts = 0;
  user.lastLogin = utcNowIso();
  db.saveState();
  const token = generateToken(user);
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: 'LOGIN_SUCCESS',
    resource: 'AUTH',
    details: { role: user.role },
    ipAddress: ip,
  });

  return await sendJsonAfterPersistence(res, {
    success: true,
    token,
    user: serializeAuthUser(state, user),
  });
});

apiRouter.post('/auth/register-applicant', async (req: AuthenticatedRequest, res: Response) => {
  const { email, password, fullName, phone, photoUrl, username } = req.body || {};
  if (!email || !password || !fullName) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Email, password, and full name are required.',
    });
  }

  const state = db.getState();
  const cleanEmail = String(email).toLowerCase().trim();
  const cleanUsername = String(username || cleanEmail.split('@')[0] || '').toLowerCase().trim();
  if ((state.users || []).some((u: any) => String(u.email || '').toLowerCase() === cleanEmail)) {
    res.status(409); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'An account with this email address already exists.',
    });
  }
  if (cleanUsername && (state.users || []).some((u: any) => String(u.username || '').toLowerCase() === cleanUsername)) {
    res.status(409); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'This username is already taken.',
    });
  }

  const newUser = {
    id: `usr-app-${Date.now()}`,
    username: cleanUsername || undefined,
    email: cleanEmail,
    passwordHash: hashPassword(String(password)),
    fullName: String(fullName).trim(),
    phone: phone || '',
    photoUrl: photoUrl || '',
    role: 'APPLICANT',
    isActive: true,
    isLocked: false,
    failedLoginAttempts: 0,
    createdAt: utcNowIso(),
  };
  if (!Array.isArray(state.users)) state.users = [];
  state.users.push(newUser);
  db.saveState();
  db.logAudit({
    userId: newUser.id,
    userEmail: newUser.email,
    action: 'APPLICANT_ACCOUNT_CREATED',
    resource: 'USER',
    details: { fullName: newUser.fullName },
    ipAddress: clientIp(req),
  });
  const token = generateToken(newUser);
  res.status(201); return await sendJsonAfterPersistence(res, {
    success: true,
    token,
    user: serializeAuthUser(state, newUser),
  });
});

apiRouter.get('/auth/me', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  return res.json({
    success: true,
    user: serializeAuthUser(state, req.user!),
  });
});

apiRouter.put('/auth/profile', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const user = (state.users || []).find((u: any) => u.id === req.user!.id);
  if (!user) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'User not found.' });
  }

  const body = req.body || {};
  const std = (state.students || []).find((s: any) => s.userId === user.id);
  const app = (state.applications || []).find((a: any) => a.userId === user.id);

  if ('photoUrl' in body && body.photoUrl !== undefined && body.photoUrl !== null) {
    const photoUrl = String(body.photoUrl);
    const existingPhotos = new Set([
      String(user.photoUrl || ''),
      String(std?.photoUrl || ''),
      String(app?.photoUrl || ''),
    ]);
    if (
      isProfilePhotoLocked(state, user) &&
      (!existingPhotos.has(photoUrl) || photoUrl !== String(user.photoUrl || ''))
    ) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Profile picture cannot be modified after admission has been offered.',
      });
    }
  }

  if ('fullName' in body && body.fullName !== undefined && body.fullName !== null) {
    user.fullName = String(body.fullName).trim();
  }
  if ('phone' in body && body.phone !== undefined && body.phone !== null) {
    user.phone = body.phone;
  }
  if (
    'photoUrl' in body &&
    body.photoUrl !== undefined &&
    body.photoUrl !== null &&
    !isProfilePhotoLocked(state, user)
  ) {
    const photoUrl = body.photoUrl;
    user.photoUrl = photoUrl;
    if (std) std.photoUrl = photoUrl;
    if (app) app.photoUrl = photoUrl;
  }

  db.saveState();
  return await sendJsonAfterPersistence(res, {
    success: true,
    user: serializeAuthUser(state, user),
  });
});

apiRouter.post('/auth/change-password', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { currentPassword = '', newPassword = '' } = req.body || {};
  const user = req.user!;
  if (!verifyPassword(String(currentPassword), String(user.passwordHash || ''))) {
    res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Incorrect current password.' });
  }
  if (!newPassword || String(newPassword).length < 6) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'New password must be at least 6 characters.',
    });
  }

  user.passwordHash = hashPassword(String(newPassword));
  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: 'PASSWORD_CHANGED',
    resource: 'AUTH',
    details: {},
    ipAddress: clientIp(req),
  });
  return await sendJsonAfterPersistence(res, { success: true, message: 'Password updated successfully.' });
});

apiRouter.post('/auth/forgot-password', async (req: AuthenticatedRequest, res: Response) => {
  const cleanEmail = String((req.body || {}).email || '').toLowerCase().trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Please enter a valid email address.',
    });
  }

  const state = db.getState();
  if (!Array.isArray(state.passwordResetTokens)) {
    state.passwordResetTokens = [];
  }
  const nowMs = Date.now();
  state.passwordResetTokens = state.passwordResetTokens.filter(
    (t: any) => !t.usedAt && new Date(t.expiresAt).getTime() > nowMs
  );

  const user = (state.users || []).find(
    (u: any) => String(u.email || '').toLowerCase() === cleanEmail
  );

  let devResetToken: string | undefined;
  if (user && user.isActive !== false) {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(nowMs + 15 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

    // Invalidate any prior active reset tokens for this user
    state.passwordResetTokens = state.passwordResetTokens.filter(
      (t: any) => t.userId !== user.id
    );
    state.passwordResetTokens.push({
      id: `prt-${nowMs}-${randomInt(100, 999)}`,
      userId: user.id,
      email: user.email,
      tokenHash,
      expiresAt,
      createdAt: utcNowIso(),
      usedAt: null,
    });
    db.saveState();
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: 'PASSWORD_RESET_REQUESTED',
      resource: 'AUTH',
      details: { expiresAt },
      ipAddress: clientIp(req),
    });

    const isProd = process.env.NODE_ENV === 'production';
    const disableDemo = process.env.EDOCASTI_DISABLE_DEMO_CONTROLS === 'true';
    if (!isProd && !disableDemo) {
      devResetToken = rawToken;
    }
  } else {
    db.saveState();
  }

  return await sendJsonAfterPersistence(res, {
    success: true,
    message:
      'If an active account matches that email address, a time-limited reset token has been generated (15-minute expiry). In environments without an outbound email relay, contact the ICT/Registry Helpdesk for your reset token.',
    ...(devResetToken
      ? {
          devResetToken,
          expiresInMinutes: 15,
          deliveryMode: 'STAGING_PREVIEW',
        }
      : {}),
  });
});

apiRouter.post('/auth/reset-password', async (req: AuthenticatedRequest, res: Response) => {
  const { token = '', newPassword = '' } = req.body || {};
  const cleanToken = String(token || '').trim();
  const cleanPassword = String(newPassword || '');

  if (!cleanToken || cleanToken.length < 16) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'A valid password reset token is required.',
    });
  }
  if (cleanPassword.length < 6) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'New password must be at least 6 characters long.',
    });
  }

  const state = db.getState();
  if (!Array.isArray(state.passwordResetTokens)) {
    state.passwordResetTokens = [];
  }
  const tokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');
  const record = state.passwordResetTokens.find((t: any) => t.tokenHash === tokenHash);

  if (!record || record.usedAt) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'This password reset token is invalid or has already been used.',
    });
  }
  if (new Date(record.expiresAt).getTime() <= Date.now()) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'This password reset token has expired. Please request a new reset token.',
    });
  }

  const user = (state.users || []).find((u: any) => u.id === record.userId);
  if (!user || user.isActive === false) {
    res.status(404); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Account associated with this reset token was not found or is inactive.',
    });
  }

  user.passwordHash = hashPassword(cleanPassword);
  user.failedLoginAttempts = 0;
  user.isLocked = false;
  record.usedAt = utcNowIso();
  // Invalidate all remaining tokens for this user
  state.passwordResetTokens = state.passwordResetTokens.filter(
    (t: any) => t.userId !== user.id || t.id === record.id
  );

  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: 'PASSWORD_RESET_COMPLETED',
    resource: 'AUTH',
    details: { tokenId: record.id },
    ipAddress: clientIp(req),
  });
  return await sendJsonAfterPersistence(res, {
    success: true,
    message: 'Your password has been reset successfully. You can now sign in with your new password.',
  });
});

// ==================== INSTITUTION SETTINGS ====================

apiRouter.get('/settings', (_req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const currentSettings = db.getState().settings || {};
  return res.json({ success: true, settings: currentSettings });
});

apiRouter.put(
  '/settings',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const incoming = req.body;

    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Settings must be submitted as an object.',
      });
    }

    const stringFields = new Set([
      'institutionName',
      'shortName',
      'motto',
      'state',
      'country',
      'currentSession',
      'currentSemester',
      'contactEmail',
      'contactPhone',
      'websiteUrl',
      'address',
      'bankName',
      'bankAccountNumber',
      'bankAccountName',
      'applicationOpenDate',
      'applicationCloseDate',
      'registrationDeadline',
      'admissionLetterTemplate',
      'admissionLetterFooter',
      'admissionLetterHeading',
      'resultSlipHeading',
      'statementOfResultHeading',
      'transcriptHeading',
      'finalCertificateHeading',
      'resultSlipTemplate',
      'resultSlipFooter',
      'resultSlipRegistrarName',
      'resultSlipRegistrarTitle',
      'resultSlipExamOfficerName',
      'resultSlipExamOfficerTitle',
      'statementOfResultTemplate',
      'statementOfResultFooter',
      'statementOfResultRegistrarName',
      'statementOfResultRegistrarTitle',
      'statementOfResultExamOfficerName',
      'statementOfResultExamOfficerTitle',
      'studentIdCardHeader',
      'studentIdCardBackHeader',
      'studentIdCardTemplate',
      'studentIdCardFooter',
      'studentIdCardRegistrarName',
      'studentIdCardRegistrarTitle',
      'studentIdCardRectorName',
      'studentIdCardRectorTitle',
      'transcriptTemplate',
      'transcriptFooter',
      'transcriptRegistrarName',
      'transcriptRegistrarTitle',
      'transcriptRectorName',
      'transcriptRectorTitle',
      'finalCertificateTemplate',
      'finalCertificateFooter',
      'finalCertificateRegistrarName',
      'finalCertificateRegistrarTitle',
      'finalCertificateRectorName',
      'finalCertificateRectorTitle',
      'notAdmittedDefaultReason',
      'logoUrl',
      'nigeriaLocationDataJson',
      'registrarSignatureUrl',
      'rectorSignatureUrl',
      'bursarSignatureUrl',
      'schoolStampUrl',
      'resultSlipRegistrarSignatureUrl',
      'resultSlipExamOfficerSignatureUrl',
      'resultSlipSchoolStampUrl',
      'statementOfResultRegistrarSignatureUrl',
      'statementOfResultExamOfficerSignatureUrl',
      'statementOfResultSchoolStampUrl',
      'studentIdCardRegistrarSignatureUrl',
      'studentIdCardRectorSignatureUrl',
      'studentIdCardSchoolStampUrl',
      'transcriptRegistrarSignatureUrl',
      'transcriptRectorSignatureUrl',
      'transcriptSchoolStampUrl',
      'finalCertificateRegistrarSignatureUrl',
      'finalCertificateRectorSignatureUrl',
      'finalCertificateSchoolStampUrl',
          'documentStudioTextJson',
      'paymentReceiptHeading',
      'paymentReceiptTemplate',
      'paymentReceiptFooter',
      'paymentReceiptBursarName',
      'paymentReceiptBursarTitle',
      'admissionLetterRegistrarUserId',
      'studentIdCardRegistrarUserId',
      'studentIdCardRectorUserId',
      'resultSlipRegistrarUserId',
      'resultSlipExamOfficerUserId',
      'statementOfResultRegistrarUserId',
      'statementOfResultExamOfficerUserId',
      'transcriptRegistrarUserId',
      'transcriptRectorUserId',
      'finalCertificateRegistrarUserId',
      'finalCertificateRectorUserId',
      'paymentReceiptBursarUserId',
      'paymentReceiptBursarSignatureUrl',
      'paymentReceiptSchoolStampUrl',
]);

    const booleanFields = new Set([
      'admissionsOpen',
      'courseRegistrationOpen',
      'feePaymentRequiredForReg',
    ]);

    const numberFields = new Set([
      'caMaxMarks',
      'examMaxMarks',
      'basicApplicationFee',
      'ndApplicationFee',
      'hndApplicationFee',
      'acceptanceFee',
      'lateRegistrationFee',
      'minJambScore',
      'minOLevelCredits',
      'logoWatermarkOpacity',
    ]);

    const updates: any = {};

    for (const [key, value] of Object.entries(incoming)) {
      // Preserve existing identity and legacy-fee compatibility.
      if (
        key === 'id' ||
        key === 'transcriptFee' ||
        key === 'certificateFee'
      ) {
        continue;
      }

      if (stringFields.has(key)) {
        const largeFields = new Set([
          'logoUrl',
          'registrarSignatureUrl',
          'rectorSignatureUrl',
          'bursarSignatureUrl',
          'schoolStampUrl',
      'resultSlipRegistrarSignatureUrl',
      'resultSlipExamOfficerSignatureUrl',
      'resultSlipSchoolStampUrl',
      'statementOfResultRegistrarSignatureUrl',
      'statementOfResultExamOfficerSignatureUrl',
      'statementOfResultSchoolStampUrl',
      'studentIdCardRegistrarSignatureUrl',
      'studentIdCardRectorSignatureUrl',
      'studentIdCardSchoolStampUrl',
      'transcriptRegistrarSignatureUrl',
      'transcriptRectorSignatureUrl',
      'transcriptSchoolStampUrl',
      'finalCertificateRegistrarSignatureUrl',
      'finalCertificateRectorSignatureUrl',
      'finalCertificateSchoolStampUrl',
          'nigeriaLocationDataJson',
              'paymentReceiptBursarSignatureUrl',
      'paymentReceiptSchoolStampUrl',
]);

        const maxLength = largeFields.has(key) ? 5000000 : 50000;

        if (typeof value !== 'string' || value.length > maxLength) {
          res.status(400); return await sendJsonAfterPersistence(res, {
            success: false,
            message: `${key} must be a valid string within the allowed length.`,
          });
        }

        updates[key] = value;
        continue;
      }

      if (booleanFields.has(key)) {
        if (typeof value !== 'boolean') {
          res.status(400); return await sendJsonAfterPersistence(res, {
            success: false,
            message: `${key} must be a boolean.`,
          });
        }

        updates[key] = value;
        continue;
      }

      if (numberFields.has(key)) {
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          value < 0
        ) {
          res.status(400); return await sendJsonAfterPersistence(res, {
            success: false,
            message: `${key} must be a valid non-negative number.`,
          });
        }

        if (
          (key === 'minJambScore' || key === 'minOLevelCredits') &&
          !Number.isInteger(value)
        ) {
          res.status(400); return await sendJsonAfterPersistence(res, {
            success: false,
            message: `${key} must be a whole number.`,
          });
        }

        if (key === 'logoWatermarkOpacity' && value > 1) {
          res.status(400); return await sendJsonAfterPersistence(res, {
            success: false,
            message: 'Logo watermark opacity must be between 0 and 1.',
          });
        }

        updates[key] = value;
        continue;
      }

      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `Unsupported settings field: ${key}.`,
      });
    }

    const state = db.getState();
    state.settings = {
      ...(state.settings || {}),
      ...updates,
      id: 'default',
    };

    db.saveState();

    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'SETTINGS_UPDATED',
      resource: 'INSTITUTION_PROFILE',
      details: {
        updatedFields: Object.keys(updates),
      },
      ipAddress: clientIp(req),
    });

    return await sendJsonAfterPersistence(res, { success: true, settings: state.settings });
  }
);

apiRouter.put(
  '/academics/current-period',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const currentSession =
      typeof body.currentSession === 'string' ? body.currentSession.trim() : '';
    const currentSemester =
      typeof body.currentSemester === 'string' ? body.currentSemester.trim() : '';

    if (!currentSession || currentSession.length > 40) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A valid academic session (e.g. 2025/2026) is required.',
      });
    }
    if (currentSemester !== 'First Semester' && currentSemester !== 'Second Semester') {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Academic semester must be First Semester or Second Semester.',
      });
    }

    const state = db.getState();
    const prevSession = state.settings?.currentSession || '';
    const prevSemester = state.settings?.currentSemester || '';
    state.settings = {
      ...(state.settings || {}),
      id: 'default',
      currentSession,
      currentSemester,
    };
    db.saveState();

    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'ACADEMIC_PERIOD_UPDATED',
      resource: 'INSTITUTION_PROFILE',
      details: {
        fromSession: prevSession,
        fromSemester: prevSemester,
        currentSession,
        currentSemester,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, settings: state.settings });
  }
);

// ==================== USER MANAGEMENT ====================

apiRouter.get(
  '/users',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  (req: AuthenticatedRequest, res: Response) => {
    const role = req.query.role as string | undefined;
    const search = req.query.search as string | undefined;
    let users = (db.getState().users || []).map((u: any) => ({
      id: u.id,
      username: u.username || '',
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      phone: u.phone,
      photoUrl: u.photoUrl,
      signatureUrl: u.signatureUrl || '',
      designation: u.designation || '',
      schoolId: u.schoolId,
      departmentId: u.departmentId,
      isActive: u.isActive !== false,
      isLocked: Boolean(u.isLocked),
      createdAt: u.createdAt,
      lastLogin: u.lastLogin,
    }));
    if (role) {
      users = users.filter((u: any) => u.role === role);
    }
    if (search) {
      const q = String(search).toLowerCase();
      users = users.filter(
        (u: any) =>
          String(u.fullName || '').toLowerCase().includes(q) ||
          String(u.email || '').toLowerCase().includes(q) ||
          String(u.username || '').toLowerCase().includes(q)
      );
    }
    return res.json({ success: true, users });
  }
);

apiRouter.post(
  '/users',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { email, password, fullName, role } = body;
    if (!email || !password || !fullName || !role) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'All required fields must be provided.',
      });
    }
    const cleanRole = String(role).trim();
    if (!ALLOWED_USER_ROLES.has(cleanRole)) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Invalid user role specified.',
      });
    }
    const actor = req.user!;
    if (cleanRole === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only a SUPER_ADMIN may create or assign the SUPER_ADMIN role.',
      });
    }

    const state = db.getState();
    const cleanEmail = String(email).toLowerCase().trim();
    const cleanUsername = body.username ? String(body.username).toLowerCase().trim() : undefined;
    if ((state.users || []).some((u: any) => String(u.email || '').toLowerCase() === cleanEmail)) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'User with this email already exists.',
      });
    }

    const newUser = {
      id: `usr-${Date.now()}`,
      username: cleanUsername,
      email: cleanEmail,
      passwordHash: hashPassword(String(password)),
      fullName: String(fullName).trim(),
      role: cleanRole,
      phone: body.phone || '',
      schoolId: body.schoolId || (body.departmentId ? getDepartmentSchoolId(state, body.departmentId) : undefined),
      departmentId: body.departmentId,
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: utcNowIso(),
    };
    if (!Array.isArray(state.users)) state.users = [];
    state.users.push(newUser);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'USER_CREATED',
      resource: 'USER',
      details: { newUserId: newUser.id, role: newUser.role, email: newUser.email },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, {
      success: true,
      user: {
        id: newUser.id,
        username: newUser.username || '',
        email: newUser.email,
        fullName: newUser.fullName,
        role: newUser.role,
        schoolId: newUser.schoolId,
        departmentId: newUser.departmentId,
      },
    });
  }
);

apiRouter.patch(
  '/users/:userId/status',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = String(req.params.userId || '');
    const body = req.body || {};
    const state = db.getState();
    const user = (state.users || []).find((u: any) => u.id === userId);
    if (!user) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'User not found.' });
    }
    const actor = req.user!;
    if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only a SUPER_ADMIN may modify a SUPER_ADMIN account.',
      });
    }
    if (user.role === 'SUPER_ADMIN') {
      const willDeactivate = body.isActive === false;
      const willLock = body.isLocked === true;
      if ((willDeactivate || willLock) && user.id === actor.id) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'You cannot deactivate or lock your own SUPER_ADMIN account.',
        });
      }
      if ((willDeactivate || willLock) && countActiveSuperAdmins(state) <= 1) {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'The last active SUPER_ADMIN account cannot be deactivated or locked.',
        });
      }
    }

    if (typeof body.isActive === 'boolean') {
      user.isActive = body.isActive;
    }
    if (typeof body.isLocked === 'boolean') {
      user.isLocked = body.isLocked;
      if (!body.isLocked) {
        user.failedLoginAttempts = 0;
      }
    }

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'USER_STATUS_UPDATED',
      resource: 'USER',
      details: { targetUserId: user.id, isActive: user.isActive, isLocked: user.isLocked },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, message: 'User status updated successfully.' });
  }
);

apiRouter.put(
  '/users/:userId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = String(req.params.userId || '');
    const state = db.getState();
    const user = (state.users || []).find((u: any) => u.id === userId);
    if (!user) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'User not found.' });
    }

    const actor = req.user!;
    const body = req.body || {};
    const previousRole = user.role;
    const requestedRole =
      body.role !== undefined && body.role !== null ? String(body.role).trim() : user.role;

    if (!ALLOWED_USER_ROLES.has(requestedRole)) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Invalid target role specified.',
      });
    }
    if (
      (previousRole === 'SUPER_ADMIN' || requestedRole === 'SUPER_ADMIN') &&
      actor.role !== 'SUPER_ADMIN'
    ) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only a SUPER_ADMIN may assign or modify the SUPER_ADMIN role.',
      });
    }
    if (user.id === actor.id && requestedRole !== previousRole) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You cannot change or demote your own role while signed in.',
      });
    }
    if (
      previousRole === 'SUPER_ADMIN' &&
      (requestedRole !== 'SUPER_ADMIN' || body.isActive === false || body.isLocked === true) &&
      countActiveSuperAdmins(state) <= 1
    ) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Cannot demote or deactivate the last active SUPER_ADMIN account.',
      });
    }

    if (body.fullName !== undefined && body.fullName !== null) {
      user.fullName = String(body.fullName).trim();
    }
    if (body.email !== undefined && body.email !== null) {
      user.email = String(body.email).toLowerCase().trim();
    }
    if (body.role !== undefined && body.role !== null) {
      user.role = requestedRole;
    }
    if (body.phone !== undefined && body.phone !== null) {
      user.phone = body.phone;
    }
    if (body.photoUrl !== undefined && body.photoUrl !== null) {
      user.photoUrl = body.photoUrl;
    }
    if (body.signatureUrl !== undefined && body.signatureUrl !== null) {
      const signatureUrl = String(body.signatureUrl);
      if (signatureUrl && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(signatureUrl)) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Signature must be a PNG, JPEG, or WebP image.',
        });
      }
      if (signatureUrl.length > 2_000_000) {
        res.status(413); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Signature image is too large. Upload a smaller image.',
        });
      }
      user.signatureUrl = signatureUrl;
    }
    if (body.designation !== undefined && body.designation !== null) {
      user.designation = String(body.designation).trim().slice(0, 200);
    }
    if ('schoolId' in body) {
      user.schoolId = body.schoolId;
    }
    if ('departmentId' in body) {
      user.departmentId = body.departmentId;
      if (!('schoolId' in body) && body.departmentId) {
        user.schoolId = getDepartmentSchoolId(state, body.departmentId) || user.schoolId;
      }
    }
    if ('username' in body && body.username !== undefined && body.username !== null) {
      user.username = String(body.username).toLowerCase().trim();
    }
    if (typeof body.isActive === 'boolean') {
      user.isActive = body.isActive;
    }
    if (typeof body.isLocked === 'boolean') {
      user.isLocked = body.isLocked;
      if (!body.isLocked) user.failedLoginAttempts = 0;
    }

    db.saveState();
    if (previousRole !== user.role) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'USER_ROLE_CHANGED',
        resource: 'USER',
        details: {
          targetUserId: user.id,
          targetEmail: user.email,
          targetName: user.fullName,
          previousRole,
          newRole: user.role,
        },
        ipAddress: clientIp(req),
      });
    }
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'USER_UPDATED',
      resource: 'USER',
      details: { targetUserId: user.id, fullName: user.fullName, role: user.role },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, {
      success: true,
      user: {
        id: user.id,
        username: user.username || '',
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        phone: user.phone,
        photoUrl: user.photoUrl,
        schoolId: user.schoolId,
        departmentId: user.departmentId,
        isActive: user.isActive,
        isLocked: user.isLocked,
      },
    });
  }
);

apiRouter.post(
  '/users/:userId/impersonate',
  authenticateToken,
  requireExactSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = String(req.params.userId || '');
    const actor = req.user!;
    if (req.impersonatedBy) {
      return res.status(403).json({
        success: false,
        message: 'An impersonated session cannot start another impersonation.',
      });
    }

    // PostgreSQL-authenticated administrators must receive a durable target
    // session; never fall back to a legacy JWT without a PostgreSQL session ID.
    if (req.authSessionId) {
      try {
        const result = await createPostgresImpersonationSession(
          { id: String(actor.id), role: String(actor.role), email: String(actor.email || '') },
          userId,
          req.authSessionId,
          {
            credentials: postgresUserCredentialRepository,
            auth: postgresAuthRepository,
          },
        );
        return res.json({ success: true, token: result.token, user: result.user });
      } catch (error) {
        if (error instanceof PostgresImpersonationError) {
          const status = error.code === 'FORBIDDEN' ? 403 : error.code === 'NOT_FOUND' ? 404 : 400;
          return res.status(status).json({ success: false, message: error.message });
        }
        console.error('[EDOCASTI] PostgreSQL impersonation failed:', error instanceof Error ? error.message : 'Unknown error');
        return res.status(503).json({ success: false, message: 'Unable to start a secure impersonation session.' });
      }
    }

    const state = db.getState();
    const target = (state.users || []).find((u: any) => u.id === userId);
    if (!target) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Target user not found.' });
    }
    if (target.isActive === false) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Cannot act as a deactivated user account.' });
    }
    if (target.isLocked) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Cannot act as a locked user account. Unlock the account first.',
      });
    }

    const token = generateToken(target, actor.id);
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'USER_IMPERSONATION_STARTED',
      resource: 'USER',
      details: {
        targetUserId: target.id,
        targetEmail: target.email,
        targetRole: target.role,
        impersonatedBy: actor.email,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, {
      success: true,
      token,
      user: serializeAuthUser(state, target),
    });
  }
);

apiRouter.delete(
  '/users/:userId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = String(req.params.userId || '');
    const actor = req.user!;
    if (userId === actor.id) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You cannot delete your own currently active account.',
      });
    }
    const state = db.getState();
    const users = state.users || [];
    const idx = users.findIndex((u: any) => u.id === userId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'User not found.' });
    }
    const target = users[idx];
    if (target.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only a SUPER_ADMIN may delete a SUPER_ADMIN account.',
      });
    }
    if (target.role === 'SUPER_ADMIN' && countActiveSuperAdmins(state) <= 1) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Cannot delete the last active SUPER_ADMIN account.',
      });
    }
    const [removed] = users.splice(idx, 1);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'USER_DELETED',
      resource: 'USER',
      details: { targetUserId: userId, email: removed?.email },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, message: 'User account deleted.' });
  }
);

// ==================== ACADEMICS (4-LEVEL HIERARCHY: SCHOOL > DEPT > PROG > COURSE) ====================

apiRouter.get('/academics/schools', (_req: AuthenticatedRequest, res: Response) => {
  return res.json({ success: true, schools: db.getState().schools || [] });
});

apiRouter.post(
  '/academics/schools',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { code, name } = body;
    if (!code || !name) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'School code and name are required.' });
    }
    const state = db.getState();
    if (!Array.isArray(state.schools)) state.schools = [];
    const newSchool = {
      id: `sch-${Date.now()}`,
      code: String(code).toUpperCase().trim(),
      name: String(name).trim(),
      deanUserId: body.deanUserId || undefined,
      deanName: body.deanName || undefined,
      description: String(body.description || '').trim(),
      isActive: body.isActive !== false,
    };
    state.schools.push(newSchool);
    db.saveState();
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, school: newSchool });
  }
);

apiRouter.put(
  '/academics/schools/:schoolId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const schoolId = String(req.params.schoolId || '');
    const state = db.getState();
    const school = (state.schools || []).find((s: any) => s.id === schoolId);
    if (!school) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'School not found.' });
    }
    const body = req.body || {};
    if (body.code !== undefined) school.code = String(body.code).toUpperCase().trim();
    if (body.name !== undefined) school.name = String(body.name).trim();
    if (body.description !== undefined) school.description = String(body.description).trim();
    if ('deanUserId' in body) {
      school.deanUserId = body.deanUserId || undefined;
      const dean = (state.users || []).find((u: any) => u.id === body.deanUserId);
      school.deanName = dean ? dean.fullName : body.deanName || undefined;
    }
    if (typeof body.isActive === 'boolean') school.isActive = body.isActive;
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, school });
  }
);

apiRouter.delete(
  '/academics/schools/:schoolId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const schoolId = String(req.params.schoolId || '');
    const schools = db.getState().schools || [];
    const idx = schools.findIndex((s: any) => s.id === schoolId);
    if (idx === -1) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'School not found.' });
    }
    schools.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'School deleted.' });
  }
);

apiRouter.get('/academics/departments', (req: AuthenticatedRequest, res: Response) => {
  const schoolId = req.query.schoolId as string | undefined;
  let departments = db.getState().departments || [];
  if (schoolId) {
    departments = departments.filter((d: any) => d.schoolId === schoolId);
  }
  return res.json({ success: true, departments });
});

apiRouter.get('/academics/programmes', (req: AuthenticatedRequest, res: Response) => {
  const schoolId = req.query.schoolId as string | undefined;
  const deptId = req.query.departmentId as string | undefined;
  const certLevel = req.query.certificationLevel as string | undefined;
  const activeOnly = req.query.activeOnly === 'true';
  const state = db.getState();
  let programmes = state.programmes || [];
  if (schoolId) {
    programmes = programmes.filter(
      (p: any) => (p.schoolId || getDepartmentSchoolId(state, p.departmentId)) === schoolId
    );
  }
  if (deptId) {
    programmes = programmes.filter((p: any) => p.departmentId === deptId);
  }
  if (certLevel) {
    const norm = certLevel.toUpperCase();
    programmes = programmes.filter(
      (p: any) => String(p.certificationLevel || p.qualification || '').toUpperCase() === norm
    );
  }
  if (activeOnly) {
    programmes = programmes.filter((p: any) => p.isActive !== false);
  }
  return res.json({ success: true, programmes });
});

apiRouter.get('/academics/courses', (req: AuthenticatedRequest, res: Response) => {
  const schoolId = req.query.schoolId as string | undefined;
  const deptId = req.query.departmentId as string | undefined;
  const progId = req.query.programmeId as string | undefined;
  const level = req.query.level as string | undefined;
  const semester = req.query.semester as string | undefined;
  const publishedOnly = req.query.publishedOnly === 'true';
  const state = db.getState();
  let courses = state.courses || [];
  if (schoolId) {
    courses = courses.filter(
      (c: any) => (c.schoolId || getDepartmentSchoolId(state, c.departmentId)) === schoolId
    );
  }
  if (deptId) courses = courses.filter((c: any) => c.departmentId === deptId);
  if (progId) courses = courses.filter((c: any) => c.programmeId === progId);
  if (level) courses = courses.filter((c: any) => c.level === level);
  if (semester) courses = courses.filter((c: any) => c.semester === semester);
  if (publishedOnly) courses = courses.filter((c: any) => c.isPublished !== false);
  return res.json({ success: true, courses });
});

apiRouter.get(
  '/academics/my-courses',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD', 'LECTURER'),
  (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const allCourses = state.courses || [];
    const actor = req.user!;
    if (['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'].includes(actor.role)) {
      return res.json({ success: true, courses: allCourses });
    }
    if (actor.role === 'DEAN') {
      const courses = allCourses.filter(
        (c: any) => canDeanAccessSchoolRecord(state, actor, c.schoolId, c.departmentId)
      );
      return res.json({ success: true, courses });
    }
    if (actor.role === 'HOD') {
      const courses = allCourses.filter((c: any) => c.departmentId === actor.departmentId);
      return res.json({ success: true, courses });
    }
    const courses = allCourses.filter((c: any) => c.lecturerId === actor.id);
    return res.json({ success: true, courses });
  }
);

apiRouter.get(
  '/academics/courses/:courseId/roster',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD', 'LECTURER'),
  (req: AuthenticatedRequest, res: Response) => {
    const courseId = String(req.params.courseId || '').trim();
    const sessionFilter = String(req.query.session || '').trim();
    const state = db.getState();
    const course = (state.courses || []).find((c: any) => c.id === courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found.' });
    }

    const actor = req.user!;
    if (actor.role === 'LECTURER' && course.lecturerId !== actor.id) {
      return res.status(403).json({
        success: false,
        message: 'You can only access rosters for courses assigned to you.',
      });
    }
    if (actor.role === 'HOD' && course.departmentId !== actor.departmentId) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, course.schoolId, course.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }

    const approvedRegs = (state.registrations || []).filter(
      (r: any) =>
        (r.status === 'APPROVED_BY_HOD' || r.status === 'SUBMITTED') &&
        Array.isArray(r.courseIds) &&
        r.courseIds.includes(course.id) &&
        (!sessionFilter || r.session === sessionFilter)
    );

    const regByStudentId = new Map<string, any>();
    for (const reg of approvedRegs) {
      const prev = regByStudentId.get(reg.studentId);
      if (!prev || String(reg.approvedAt || reg.createdAt || '') > String(prev.approvedAt || prev.createdAt || '')) {
        regByStudentId.set(reg.studentId, reg);
      }
    }

    const students: any[] = [];
    for (const [studentId, reg] of regByStudentId.entries()) {
      const student = (state.students || []).find((s: any) => s.id === studentId);
      if (!student) continue;
      const user = (state.users || []).find((u: any) => u.id === student.userId);
      const prog = (state.programmes || []).find((p: any) => p.id === student.programmeId);
      const dept = (state.departments || []).find((d: any) => d.id === student.departmentId);
      students.push({
        id: student.id,
        matricNumber: student.matricNumber,
        fullName: user?.fullName || 'Student',
        level: student.level,
        programmeId: student.programmeId,
        programmeName: prog?.name || null,
        departmentId: student.departmentId,
        departmentName: dept?.name || null,
        registrationId: reg.id,
        registrationStatus: reg.status,
        registrationSession: reg.session,
        registrationSemester: reg.semester,
        registrationLevel: reg.level,
      });
    }

    students.sort((a, b) =>
      String(a.matricNumber || '').localeCompare(String(b.matricNumber || ''))
    );

    const courseResults = (state.results || [])
      .filter(
        (r: any) =>
          r.courseId === course.id &&
          (!sessionFilter || r.session === sessionFilter)
      )
      .map((r: any) => enrichResultWithCourse(state, r));

    return res.json({
      success: true,
      course,
      students,
      results: courseResults,
    });
  }
);

apiRouter.get(
  '/academics/lecturers',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'REGISTRAR', 'HOD'),
  (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const lecturers = (state.users || []).filter(
      (u: any) => u.role === 'LECTURER' && u.isActive !== false
    );
    if (req.user!.role === 'HOD' && req.user!.departmentId) {
      const deptId = req.user!.departmentId;
      lecturers.sort((a: any, b: any) => {
        const aRank = a.departmentId === deptId ? 0 : 1;
        const bRank = b.departmentId === deptId ? 0 : 1;
        if (aRank !== bRank) return aRank - bRank;
        return String(a.fullName || '').toLowerCase().localeCompare(String(b.fullName || '').toLowerCase());
      });
    }
    return res.json({
      success: true,
      lecturers: lecturers.map((l: any) => ({
        id: l.id,
        fullName: l.fullName,
        email: l.email,
        role: l.role,
        departmentId: l.departmentId,
      })),
    });
  }
);

apiRouter.post(
  '/academics/courses',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const actor = req.user!;
    const deptId = body.departmentId || (actor.role === 'HOD' ? actor.departmentId : '');
    const { programmeId: progId, code, title, creditUnits } = body;

    if (actor.role === 'HOD') {
      if (!actor.departmentId || deptId !== actor.departmentId) {
        res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
      }
    }

    if (!deptId || !progId || !code || !title || !creditUnits) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Department, programme, course code, title, and credit units are required.',
      });
    }
    if (isPlaceholderCourseTitle(title)) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Please provide the full official course title instead of an abbreviation or placeholder code.',
      });
    }

    const state = db.getState();
    const dept = (state.departments || []).find((d: any) => d.id === deptId);
    if (!dept) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Selected department does not exist.' });
    }
    const prog = (state.programmes || []).find((p: any) => p.id === progId);
    if (!prog) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Selected programme does not exist.' });
    }
    if (prog.departmentId !== deptId) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Selected programme does not belong to the selected department.',
      });
    }

    const reqLecturerId = body.lecturerId;
    let lecturerId: string | null = null;
    let lecturerName = 'Unassigned (Pending HOD Allocation)';
    if (reqLecturerId && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'].includes(actor.role)) {
      const lecturerUser = (state.users || []).find(
        (u: any) => u.id === reqLecturerId && u.role === 'LECTURER' && u.isActive !== false
      );
      if (!lecturerUser) {
        res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select an active lecturer account.' });
      }
      lecturerId = lecturerUser.id;
      lecturerName = lecturerUser.fullName;
    }

    const cleanSlug = String(code).toLowerCase().replace(/[^a-z0-9]/g, '');
    const newCourse = {
      id: `crs-${cleanSlug}-${String(Date.now()).slice(-4)}`,
      schoolId: dept.schoolId || prog.schoolId || '',
      departmentId: deptId,
      programmeId: progId,
      code: String(code).toUpperCase().trim(),
      title: String(title).trim(),
      creditUnits: Number.parseInt(String(creditUnits), 10),
      level: body.level || 'ND I',
      semester: body.semester || requireSetting(state, 'currentSemester', 'Current Semester'),
      lecturerId,
      lecturerName,
      isCompulsory: body.isCompulsory !== undefined && body.isCompulsory !== null ? Boolean(body.isCompulsory) : true,
      isPublished: body.isPublished !== false,
    };
    if (!Array.isArray(state.courses)) state.courses = [];
    state.courses.push(newCourse);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'COURSE_CREATED',
      resource: 'COURSE',
      details: {
        code: newCourse.code,
        title: newCourse.title,
        departmentId: deptId,
        programmeId: progId,
      },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, course: newCourse });
  }
);

apiRouter.put(
  '/academics/courses/:courseId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const courseId = String(req.params.courseId || '');
    const state = db.getState();
    const course = (state.courses || []).find((c: any) => c.id === courseId);
    if (!course) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Course not found.' });
    }

    const actor = req.user!;
    const body = req.body || {};
    const nextDeptId =
      body.departmentId !== undefined && body.departmentId !== null
        ? String(body.departmentId).trim()
        : course.departmentId;
    const nextProgId =
      body.programmeId !== undefined && body.programmeId !== null
        ? String(body.programmeId).trim()
        : course.programmeId || '';

    if (actor.role === 'HOD') {
      if (!actor.departmentId || course.departmentId !== actor.departmentId || nextDeptId !== actor.departmentId) {
        res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
      }
    }

    if (!nextDeptId || !nextProgId) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Course must be linked to both a department and a programme.',
      });
    }
    const dept = (state.departments || []).find((d: any) => d.id === nextDeptId);
    if (!dept) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Selected department does not exist.' });
    }
    const prog = (state.programmes || []).find((p: any) => p.id === nextProgId);
    if (!prog) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Selected programme does not exist.' });
    }
    if (prog.departmentId !== nextDeptId) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Selected programme does not belong to the selected department.',
      });
    }

    if ('lecturerId' in body) {
      const reqLecturerId = body.lecturerId || null;
      if (['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'].includes(actor.role)) {
        if (reqLecturerId) {
          const lecturerUser = (state.users || []).find(
            (u: any) => u.id === reqLecturerId && u.role === 'LECTURER' && u.isActive !== false
          );
          if (!lecturerUser) {
            res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select an active lecturer account.' });
          }
          course.lecturerId = lecturerUser.id;
          course.lecturerName = lecturerUser.fullName;
        } else {
          course.lecturerId = null;
          course.lecturerName = 'Unassigned (Pending HOD Allocation)';
        }
      }
    }

    course.schoolId = dept.schoolId || prog.schoolId || course.schoolId || '';
    course.departmentId = nextDeptId;
    course.programmeId = nextProgId;
    if (body.code !== undefined && body.code !== null) course.code = String(body.code).toUpperCase().trim();
    if (body.title !== undefined && body.title !== null) {
      if (isPlaceholderCourseTitle(body.title)) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Please provide the full official course title instead of an abbreviation or placeholder code.',
        });
      }
      course.title = String(body.title).trim();
    }
    if (body.creditUnits !== undefined && body.creditUnits !== null) {
      course.creditUnits = Number.parseInt(String(body.creditUnits), 10);
    }
    if (body.level !== undefined && body.level !== null) course.level = body.level;
    if (body.semester !== undefined && body.semester !== null) course.semester = body.semester;
    if (typeof body.isCompulsory === 'boolean') course.isCompulsory = body.isCompulsory;
    if (typeof body.isPublished === 'boolean') course.isPublished = body.isPublished;

    reassessAllNdStudentsGraduation(state, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'CURRICULUM_COURSE_UPDATED',
    });
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, course });
  }
);

apiRouter.patch(
  '/academics/courses/:courseId/publish',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const courseId = String(req.params.courseId || '');
    const state = db.getState();
    const course = (state.courses || []).find((c: any) => c.id === courseId);
    if (!course) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Course not found.' });
    }
    const actor = req.user!;
    if (actor.role === 'HOD' && (!actor.departmentId || course.departmentId !== actor.departmentId)) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    const nextPublished =
      typeof (req.body || {}).isPublished === 'boolean'
        ? (req.body || {}).isPublished
        : course.isPublished === false;
    course.isPublished = Boolean(nextPublished);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: course.isPublished ? 'COURSE_PUBLISHED' : 'COURSE_UNPUBLISHED',
      resource: 'COURSE',
      details: { courseId: course.id, code: course.code, isPublished: course.isPublished },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, course });
  }
);

apiRouter.patch(
  '/academics/courses/:courseId/assign-lecturer',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const courseId = String(req.params.courseId || '');
    const lecturerId = (req.body || {}).lecturerId;
    const state = db.getState();
    const course = (state.courses || []).find((c: any) => c.id === courseId);
    if (!course) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Course not found.' });
    }

    const actor = req.user!;
    if (actor.role === 'HOD') {
      const actorDept = actor.departmentId;
      const deptExists = Boolean(actorDept && (state.departments || []).some((d: any) => d.id === actorDept));
      if (deptExists && course.departmentId !== actorDept) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: PERMISSION_DENIED_MESSAGE,
        });
      }
    }

    const lecturerUser = lecturerId
      ? (state.users || []).find(
          (u: any) => u.id === lecturerId && u.role === 'LECTURER' && u.isActive !== false
        )
      : null;
    if (lecturerId && !lecturerUser) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select an active lecturer account.' });
    }

    course.lecturerId = lecturerUser ? lecturerUser.id : null;
    course.lecturerName = lecturerUser ? lecturerUser.fullName : 'Unassigned (Pending HOD Allocation)';
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'COURSE_LECTURER_ASSIGNED',
      resource: 'COURSE',
      details: { courseId: course.id, code: course.code, lecturerName: course.lecturerName },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, course });
  }
);

apiRouter.delete(
  '/academics/courses/:courseId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const courseId = String(req.params.courseId || '');
    const state = db.getState();
    const courses = state.courses || [];
    const idx = courses.findIndex((c: any) => c.id === courseId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Course not found.' });
    }
    const actor = req.user!;
    if (actor.role === 'HOD' && (!actor.departmentId || courses[idx].departmentId !== actor.departmentId)) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    courses.splice(idx, 1);
    reassessAllNdStudentsGraduation(state, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'CURRICULUM_COURSE_DELETED',
    });
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Course deleted.' });
  }
);

apiRouter.post(
  '/academics/departments',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { code, name, description, schoolId, hodId } = body;
    if (!code || !name) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Department code and name are required.',
      });
    }
    const newDept: Record<string, any> = {
      id: `dept-${Date.now()}`,
      schoolId: schoolId || 'sch-agric',
      code: String(code).toUpperCase().trim(),
      name: String(name).trim(),
    };
    if (hodId) newDept.hodId = String(hodId);
    if (description !== undefined && description !== null) {
      newDept.description = String(description).trim();
    }
    const state = db.getState();
    if (!Array.isArray(state.departments)) state.departments = [];
    state.departments.push(newDept);
    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'DEPARTMENT_CREATED',
      resource: 'DEPARTMENT',
      details: { code: newDept.code, name: newDept.name, schoolId: newDept.schoolId },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, department: newDept });
  }
);

apiRouter.put(
  '/academics/departments/:deptId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const deptId = String(req.params.deptId || '');
    const dept = (db.getState().departments || []).find((d: any) => d.id === deptId);
    if (!dept) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Department not found.' });
    }
    const body = req.body || {};
    if (body.schoolId !== undefined && body.schoolId !== null) dept.schoolId = String(body.schoolId);
    if ('hodId' in body) dept.hodId = body.hodId || undefined;
    if (body.code !== undefined && body.code !== null) dept.code = String(body.code).toUpperCase().trim();
    if (body.name !== undefined && body.name !== null) dept.name = String(body.name).trim();
    if (body.description !== undefined && body.description !== null) {
      dept.description = String(body.description).trim();
    }
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, department: dept });
  }
);

apiRouter.delete(
  '/academics/departments/:deptId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const deptId = String(req.params.deptId || '');
    const depts = db.getState().departments || [];
    const idx = depts.findIndex((d: any) => d.id === deptId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Department not found.' });
    }
    depts.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Department deleted.' });
  }
);

function isValidProgrammeAcademicStructure(value: any): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const stages = value.stages;
  if (!Array.isArray(stages) || stages.length === 0) return false;
  for (const st of stages) {
    if (
      !st ||
      typeof st !== 'object' ||
      typeof st.code !== 'string' ||
      typeof st.label !== 'string' ||
      typeof st.yearIndex !== 'number' ||
      !Number.isInteger(st.yearIndex) ||
      !Array.isArray(st.periods) ||
      st.periods.length === 0
    ) {
      return false;
    }
    for (const pr of st.periods) {
      if (!pr || typeof pr !== 'object' || typeof pr.code !== 'string' || typeof pr.label !== 'string') {
        return false;
      }
    }
  }
  return true;
}

apiRouter.post(
  '/academics/programmes',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { departmentId: deptId, code, name } = body;
    if (!deptId || !code || !name) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Department, code, and name are required.',
      });
    }

    const state = db.getState();
    const dept = (state.departments || []).find((d: any) => d.id === deptId);
    if (!dept) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Selected department does not exist.' });
    }
    const academicStructure = body.academicStructure;
    if (
      'academicStructure' in body &&
      academicStructure !== undefined &&
      academicStructure !== null &&
      !isValidProgrammeAcademicStructure(academicStructure)
    ) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Invalid academic structure.' });
    }

    const qual = body.qualification || body.certificationLevel || 'ND';
    const newProg: Record<string, any> = {
      id: `prog-${Date.now()}`,
      schoolId: body.schoolId || dept.schoolId || 'sch-agric',
      departmentId: deptId,
      code: String(code).toUpperCase().trim(),
      name: String(name).trim(),
      qualification: qual,
      certificationLevel: qual,
      durationYears: Number.parseInt(String(body.durationYears || (qual === 'Basic' ? 1 : 2)), 10),
      description: String(body.description || '').trim(),
      requirements: Array.isArray(body.requirements) ? body.requirements : [],
      isActive: body.isActive !== false,
    };
    if (body.semester === 'First Semester' || body.semester === 'Second Semester') {
      newProg.semester = body.semester;
    }
    if (academicStructure !== undefined && academicStructure !== null) {
      newProg.academicStructure = academicStructure;
    }

    if (!Array.isArray(state.programmes)) state.programmes = [];
    state.programmes.push(newProg);
    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'PROGRAMME_CREATED',
      resource: 'PROGRAMME',
      details: { code: newProg.code, name: newProg.name, departmentId: deptId },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, programme: newProg });
  }
);

apiRouter.put(
  '/academics/programmes/:progId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const progId = String(req.params.progId || '');
    const state = db.getState();
    const prog = (state.programmes || []).find((p: any) => p.id === progId);
    if (!prog) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Programme not found.' });
    }

    const body = req.body || {};
    if (
      'academicStructure' in body &&
      body.academicStructure !== undefined &&
      body.academicStructure !== null &&
      !isValidProgrammeAcademicStructure(body.academicStructure)
    ) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Invalid academic structure.' });
    }

    if (body.departmentId !== undefined && body.departmentId !== null) {
      const dept = (state.departments || []).find((d: any) => d.id === body.departmentId);
      if (!dept) {
        res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Selected department does not exist.' });
      }
      prog.departmentId = body.departmentId;
      prog.schoolId = body.schoolId || dept.schoolId || prog.schoolId;
    }
    if (body.schoolId !== undefined && body.schoolId !== null) prog.schoolId = body.schoolId;
    if (body.code !== undefined && body.code !== null) prog.code = String(body.code).toUpperCase().trim();
    if (body.name !== undefined && body.name !== null) prog.name = String(body.name).trim();
    if (body.qualification !== undefined && body.qualification !== null) {
      prog.qualification = body.qualification;
      prog.certificationLevel = body.qualification;
    }
    if (body.certificationLevel !== undefined && body.certificationLevel !== null) {
      prog.certificationLevel = body.certificationLevel;
      prog.qualification = body.certificationLevel;
    }
    if (typeof body.isActive === 'boolean') prog.isActive = body.isActive;
    if (body.semester === 'First Semester' || body.semester === 'Second Semester') {
      prog.semester = body.semester;
    } else if (body.semester === null || body.semester === '') {
      delete prog.semester;
    }
    if (body.durationYears !== undefined && body.durationYears !== null) {
      prog.durationYears = Number.parseInt(String(body.durationYears), 10);
    }
    if (body.description !== undefined && body.description !== null) {
      prog.description = String(body.description).trim();
    }
    if (Array.isArray(body.requirements)) prog.requirements = body.requirements;
    if (body.academicStructure !== undefined && body.academicStructure !== null) {
      prog.academicStructure = body.academicStructure;
    }

    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, programme: prog });
  }
);

apiRouter.delete(
  '/academics/programmes/:progId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const progId = String(req.params.progId || '');
    const progs = db.getState().programmes || [];
    const idx = progs.findIndex((p: any) => p.id === progId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Programme not found.' });
    }
    progs.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Programme deleted.' });
  }
);

// ==================== CMS: SUPPORTING DOCUMENT CONFIGS ====================

apiRouter.get('/cms/supporting-documents', (req: AuthenticatedRequest, res: Response) => {
  const appliesTo = req.query.appliesTo as string | undefined;
  const activeOnly = req.query.activeOnly === 'true';
  let configs = [...(db.getState().supportingDocumentConfigs || [])];
  if (activeOnly) {
    configs = configs.filter((c: any) => c.isActive !== false);
  }
  if (appliesTo) {
    const norm = appliesTo.toUpperCase();
    configs = configs.filter((c: any) => c.appliesTo === 'ALL' || String(c.appliesTo || '').toUpperCase() === norm);
  }
  configs.sort((a: any, b: any) => Number(a.displayOrder || 0) - Number(b.displayOrder || 0));
  configs = configs.map((c: any) => ({ ...c, key: c.key || c.code || c.id, code: c.code || c.key || c.id }));
  return res.json({ success: true, configs });
});

apiRouter.post(
  '/cms/supporting-documents',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Document name is required.' });
    }
    const state = db.getState();
    if (!Array.isArray(state.supportingDocumentConfigs)) state.supportingDocumentConfigs = [];
    const key = String(body.key || body.code || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
    const cfg = {
      id: `doccfg-${Date.now()}`,
      key,
      code: String(body.code || key).toUpperCase(),
      name,
      description: String(body.description || '').trim(),
      appliesTo: String(body.appliesTo || 'ALL').toUpperCase(),
      isCompulsory: body.isCompulsory !== false,
      allowedFileTypes: Array.isArray(body.allowedFileTypes) && body.allowedFileTypes.length > 0
        ? body.allowedFileTypes
        : ['pdf', 'jpg', 'jpeg', 'png'],
      maxSizeMb: Math.max(0.5, Number(body.maxSizeMb || 5)),
      displayOrder: Number(body.displayOrder || state.supportingDocumentConfigs.length + 1),
      isActive: body.isActive !== false,
      notes: String(body.notes || '').trim() || undefined,
    };
    state.supportingDocumentConfigs.push(cfg);
    db.saveState();
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, config: cfg });
  }
);

apiRouter.put(
  '/cms/supporting-documents/:docConfigId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.docConfigId || '');
    const state = db.getState();
    const cfg = (state.supportingDocumentConfigs || []).find((c: any) => c.id === id);
    if (!cfg) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Document configuration not found.' });
    }
    const body = req.body || {};
    if (body.name !== undefined) cfg.name = String(body.name).trim();
    if (body.description !== undefined) cfg.description = String(body.description).trim();
    if (body.appliesTo !== undefined) cfg.appliesTo = String(body.appliesTo).toUpperCase();
    if (typeof body.isCompulsory === 'boolean') cfg.isCompulsory = body.isCompulsory;
    if (Array.isArray(body.allowedFileTypes) && body.allowedFileTypes.length > 0) {
      cfg.allowedFileTypes = body.allowedFileTypes;
    }
    if (body.maxSizeMb !== undefined) cfg.maxSizeMb = Math.max(0.5, Number(body.maxSizeMb || 5));
    if (body.displayOrder !== undefined) cfg.displayOrder = Number(body.displayOrder || 1);
    if (typeof body.isActive === 'boolean') cfg.isActive = body.isActive;
    if (body.notes !== undefined) cfg.notes = String(body.notes).trim();
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, config: cfg });
  }
);

apiRouter.delete(
  '/cms/supporting-documents/:docConfigId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.docConfigId || '');
    const list = db.getState().supportingDocumentConfigs || [];
    const idx = list.findIndex((c: any) => c.id === id);
    if (idx === -1) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Document configuration not found.' });
    }
    list.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Supporting document rule deleted.' });
  }
);

// ==================== ADMISSIONS ====================

function isFeeManagementEnabled(): boolean {
  return process.env.FEE_MANAGEMENT_ENABLED === 'true';
}

function buildMatriculationNumber(state: Record<string, any>, qual: string, session: string): string {
  const levelCode = qual.toUpperCase() === 'BASIC' ? 'BASIC' : qual.toUpperCase() === 'HND' ? 'HND' : 'ND';
  const year = String(session || '2026').slice(0, 4);
  const seq = String((state.students || []).length + 1).padStart(4, '0');
  return `ECANR/${year}/${levelCode}/${seq}`;
}

async function migrateApplicantToStudent(
  state: Record<string, any>,
  app: Record<string, any>,
  applicantUser: Record<string, any>
): Promise<Record<string, any>> {
  const prog = (state.programmes || []).find((p: any) => p.id === app.programmeId);
  const dept = (state.departments || []).find((d: any) => d.id === prog?.departmentId);

  const linkVerifiedApplicationFeePayment = (student: Record<string, any>) => {
    const applicationPaymentReference = String(
      app.paymentDetails?.transactionReference || ''
    ).trim();

    if (!applicationPaymentReference) return;

    const applicationFeePayment = (state.payments || []).find((payment: any) =>
      payment.applicationId === app.id &&
      payment.userId === applicantUser.id &&
      String(payment.reference || '').trim() === applicationPaymentReference &&
      String(payment.provider || '').toLowerCase() === 'paystack' &&
      String(payment.feeType || '').toUpperCase() === 'APPLICATION_FEE' &&
      String(payment.status || '').toUpperCase() === 'PAID' &&
      isVerifiedApplicationFeeSource(payment.verificationSource)
    );

    if (
      applicationFeePayment &&
      (!applicationFeePayment.studentId || applicationFeePayment.studentId === student.id)
    ) {
      applicationFeePayment.studentId = student.id;
    }
  };

  const existingStudent = (state.students || []).find((s: any) => s.userId === applicantUser.id);
  if (existingStudent) {
    if (!existingStudent.photoUrl && (app.photoUrl || applicantUser.photoUrl)) {
      existingStudent.photoUrl = app.photoUrl || applicantUser.photoUrl;
    }
    linkVerifiedApplicationFeePayment(existingStudent);
    applicantUser.role = 'STUDENT';
    return existingStudent;
  }

  const admissionSession = String(app.session || state.settings?.currentSession || requireSetting(state, 'currentSession', 'Academic Session')).trim();
  const qual = prog?.certificationLevel || prog?.qualification || app.certificationLevel || 'ND';
  const admissionLevel = `${qual} I`;
  const stage = qual === 'Basic' ? 'BASIC_I' : qual === 'HND' ? 'HND_I' : 'ND_I';
  const matric = app.admittedMatricNumber || buildMatriculationNumber(state, qual, admissionSession);
  const nok = app.nextOfKin
    ? `${app.nextOfKin.firstName || ''} ${app.nextOfKin.lastName || ''} (${app.nextOfKin.relationship || 'Next of Kin'})`.trim()
    : 'Parent/Guardian';

  const nowMs = Date.now();
  const acceptanceFeeAmount = await resolveAcceptanceFeeAmountFromRegistry();
  if (acceptanceFeeAmount == null || !Number.isFinite(acceptanceFeeAmount) || acceptanceFeeAmount <= 0) {
    throw new Error('Acceptance Fee is not configured in the Fee Item catalogue. Student creation cannot continue.');
  }
  const studentRecord: Record<string, any> = {
    id: `std-${nowMs}`,
    matricNumber: matric,
    userId: applicantUser.id,
    photoUrl: app.photoUrl || applicantUser.photoUrl || '',
    schoolId: dept?.schoolId || prog?.schoolId || app.schoolId || 'sch-agric',
    programmeId: app.programmeId,
    departmentId: dept ? dept.id : 'dept-agric',
    level: admissionLevel,
    sessionAdmitted: admissionSession,
    progressionSession: admissionSession,
    academicStatus: 'Good Standing',
    progressionStage: stage,
    progressionStatus: 'ACTIVE',
    extensionYear: 0,
    gender: app.gender,
    dob: app.dob,
    emergencyContact: app.nextOfKin?.phone || app.phone,
    nextOfKin: nok,
    cgpa: 0.0,
    totalCreditsEarned: 0,
    acceptanceFeePaid: Boolean(app.acceptanceFeePaid),
    acceptanceFeeAmount,
    postAdmissionDocuments: Array.isArray(app.uploadedDocuments)
      ? app.uploadedDocuments.map((d: any) => ({ ...d }))
      : [],
  };
  if (!Array.isArray(state.students)) state.students = [];
  state.students.push(studentRecord);
  applicantUser.role = 'STUDENT';
  if (!applicantUser.photoUrl && app.photoUrl) {
    applicantUser.photoUrl = app.photoUrl;
  }


  linkVerifiedApplicationFeePayment(studentRecord);
  return studentRecord;
}

async function attemptAdmissionFeeActivation(
  app: Record<string, any>,
  student: Record<string, any>,
  actorUserId: string,
  ipAddress: string
): Promise<boolean> {
  if (!app.feeActivationRequiredAt || !isFeeManagementEnabled()) return true;
  try {
    const prog = (db.getState().programmes || []).find((p: any) => p.id === app.programmeId);
    const level = student.level || `${prog?.qualification || 'ND'} I`;
    await activateAdmissionFeeObligations({
      applicationId: app.id,
      studentId: student.id,
      programmeId: app.programmeId,
      session: app.session,
      level,
      activatedBy: actorUserId,
      ipAddress: ipAddress || 'unknown',
    });
    return true;
  } catch {
    return false;
  }
}

apiRouter.get(
  '/admissions',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'ADMISSIONS_OFFICER', 'EXAM_OFFICER', 'DEAN'),
  (req: AuthenticatedRequest, res: Response) => {
    const status = req.query.status as string | undefined;
    const progId = req.query.programmeId as string | undefined;
    const session = req.query.session as string | undefined;
    const state = db.getState();
    let apps = state.applications || [];
    if (req.user!.role === 'DEAN') {
      apps = apps.filter((a: any) => {
        const p = (state.programmes || []).find((pr: any) => pr.id === a.programmeId);
        return canDeanAccessSchoolRecord(state, req.user, a.schoolId || p?.schoolId, p?.departmentId);
      });
    }
    if (status) apps = apps.filter((a: any) => a.status === status);
    if (progId) apps = apps.filter((a: any) => a.programmeId === progId);
    if (session) apps = apps.filter((a: any) => a.session === session);
    const enriched = apps.map((a: any) => {
      const prog = (state.programmes || []).find((p: any) => p.id === a.programmeId);
      return {
        ...a,
        programmeName: prog ? prog.name : a.programmeName || a.programmeId,
      };
    });
    return res.json({ success: true, applications: enriched });
  }
);

apiRouter.get('/admissions/my-application', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const app = (state.applications || []).find((a: any) => a.userId === req.user!.id);
  if (!app) {
    return res.status(404).json({
      success: false,
      message: 'No application record found for this user.',
    });
  }
  const prog = (state.programmes || []).find((p: any) => p.id === app.programmeId);
  return res.json({
    success: true,
    application: {
      ...app,
      programmeName: prog ? prog.name : app.programmeName || app.programmeId,
    },
  });
});

apiRouter.get(
  '/admissions/fee-activation-retries',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!isFeeManagementEnabled()) {
      return res.status(503).json({
        success: false,
        message: 'The new fee management system is not enabled.',
      });
    }
    try {
      const rawLimit = String(req.query.limit || '50');
      const limit = /^\d+$/.test(rawLimit) ? Number.parseInt(rawLimit, 10) : 50;
      const items = await listRetryableAdmissionFeeActivations(limit);
      return res.json({ success: true, items });
    } catch {
      return res.status(500).json({
        success: false,
        message: 'Admission fee activation records could not be loaded.',
      });
    }
  }
);

const ADMISSION_UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'uploads', 'admissions');
const MAX_ADMISSION_DOC_BYTES = 5 * 1024 * 1024;
const ADMISSION_STAFF_ROLES = new Set([
  'SUPER_ADMIN',
  'INSTITUTION_ADMIN',
  'RECTOR',
  'REGISTRAR',
  'ADMISSIONS_OFFICER',
  'EXAM_OFFICER',
  'DEAN',
]);

function detectAllowedDocumentType(
  buffer: Buffer
): { ext: string; mimeType: string } | null {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { ext: '.pdf', mimeType: 'application/pdf' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: '.jpg', mimeType: 'image/jpeg' };
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: '.png', mimeType: 'image/png' };
  }
  return null;
}

function sanitizeUploadedDocumentList(
  rawDocs: unknown
): { docs: any[]; error?: string } {
  if (rawDocs === undefined || rawDocs === null) return { docs: [] };
  if (!Array.isArray(rawDocs)) {
    return { docs: [], error: 'Supporting documents must be a valid list.' };
  }
  const clean: any[] = [];
  for (const item of rawDocs) {
    if (!item || typeof item !== 'object') {
      return { docs: [], error: 'Each supporting document entry must be an object.' };
    }
    const label = String((item as any).label || '').trim();
    const url = String((item as any).url || '').trim();
    const fileName = String((item as any).fileName || '').trim();
    const id = String((item as any).id || '').trim();
    if (!label) {
      return {
        docs: [],
        error: 'Each additional supporting document must include a document name.',
      };
    }
    if (!url || !fileName || !id) {
      return {
        docs: [],
        error: `Please upload a valid file for supporting document "${label}".`,
      };
    }
    clean.push({
      id,
      configId: (item as any).configId || undefined,
      configKey: (item as any).configKey || undefined,
      label,
      fileName,
      mimeType: String((item as any).mimeType || 'application/octet-stream'),
      fileSize: Number((item as any).fileSize || 0) || undefined,
      url,
      uploadedAt: String((item as any).uploadedAt || utcNowIso()),
      verificationStatus: (item as any).verificationStatus || 'PENDING',
      rejectionReason: (item as any).rejectionReason || undefined,
    });
  }
  return { docs: clean };
}

function handleDocumentUploadPayload(
  state: Record<string, any>,
  body: Record<string, any>,
  uploaderUserId: string
): { status: number; payload: Record<string, any> } {
  if (process.env.EDOCASTI_READ_ONLY_DATA === 'true') {
    return {
      status: 403,
      payload: { success: false, message: 'Uploads are disabled in read-only mode.' },
    };
  }
  const label = String(body.label || '').trim();
  const configId = body.configId ? String(body.configId).trim() : '';
  const configKey = body.configKey ? String(body.configKey).trim() : '';
  const fileName = path.basename(String(body.fileName || '').trim());
  const rawBase64 = String(body.base64Data || '').trim();

  if (!label || label.length > 120) {
    return { status: 400, payload: { success: false, message: 'A document name (up to 120 characters) is required.' } };
  }
  if (!fileName || !rawBase64) {
    return { status: 400, payload: { success: false, message: 'A valid file name and file payload are required.' } };
  }

  const docConfig = (state.supportingDocumentConfigs || []).find(
    (c: any) =>
      (configId && c.id === configId) ||
      (configKey && (c.key === configKey || c.code === configKey))
  );
  const maxBytes = docConfig?.maxSizeMb ? Number(docConfig.maxSizeMb) * 1024 * 1024 : MAX_ADMISSION_DOC_BYTES;

  const base64Payload = rawBase64.includes(',') ? rawBase64.split(',').slice(1).join(',') : rawBase64;
  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64Payload, 'base64');
  } catch {
    return { status: 400, payload: { success: false, message: 'Invalid file encoding.' } };
  }
  if (!buffer || buffer.length === 0) {
    return { status: 400, payload: { success: false, message: 'Uploaded file is empty.' } };
  }
  if (buffer.length > maxBytes) {
    const maxMbLabel = docConfig?.maxSizeMb || 5;
    return {
      status: 400,
      payload: { success: false, message: `Uploaded file "${label}" exceeds the ${maxMbLabel}MB size limit.` },
    };
  }

  const detected = detectAllowedDocumentType(buffer);
  if (!detected) {
    return {
      status: 400,
      payload: { success: false, message: 'Accepted formats are PDF, JPG, and PNG only.' },
    };
  }

  if (docConfig && Array.isArray(docConfig.allowedFileTypes) && docConfig.allowedFileTypes.length > 0) {
    const allowedExts = new Set(
      docConfig.allowedFileTypes.map((t: string) => t.toLowerCase().replace('.', '').replace('jpeg', 'jpg'))
    );
    const detectedNorm = detected.ext.replace('.', '').replace('jpeg', 'jpg');
    if (!allowedExts.has(detectedNorm)) {
      return {
        status: 400,
        payload: {
          success: false,
          message: `Invalid file type for "${docConfig.name}". Allowed: ${docConfig.allowedFileTypes.join(', ').toUpperCase()}.`,
        },
      };
    }
  }

  const docId = `doc-${crypto.randomUUID()}`;
  const draftToken = crypto.randomBytes(16).toString('hex');
  const storedName = `${crypto.randomUUID()}${detected.ext}`;
  fs.mkdirSync(ADMISSION_UPLOAD_DIR, { recursive: true });
  const targetPath = path.resolve(ADMISSION_UPLOAD_DIR, storedName);
  if (!targetPath.startsWith(ADMISSION_UPLOAD_DIR + path.sep)) {
    return { status: 400, payload: { success: false, message: 'Invalid storage path.' } };
  }
  fs.writeFileSync(targetPath, buffer);

  if (!Array.isArray(state.uploadedDocuments)) state.uploadedDocuments = [];
  const now = utcNowIso();
  state.uploadedDocuments.push({
    id: docId,
    uploadedByUserId: uploaderUserId,
    draftToken,
    configId: docConfig?.id || configId || undefined,
    configKey: docConfig?.key || docConfig?.code || configKey || undefined,
    label,
    fileName,
    storedName,
    mimeType: detected.mimeType,
    fileSize: buffer.length,
    uploadedAt: now,
  });
  db.saveState();

  return {
    status: 201,
    payload: {
      success: true,
      draftToken,
      document: {
        id: docId,
        configId: docConfig?.id || configId || undefined,
        configKey: docConfig?.key || docConfig?.code || configKey || undefined,
        label,
        fileName,
        mimeType: detected.mimeType,
        fileSize: buffer.length,
        url: uploaderUserId === 'guest'
          ? `/api/v1/admissions/documents/${docId}?draftToken=${draftToken}`
          : `/api/v1/admissions/documents/${docId}`,
        uploadedAt: now,
        verificationStatus: 'PENDING',
      },
    },
  };
}

apiRouter.post('/admissions/upload-guest-document', async (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const actor = await resolveOptionalUserFromReq(req, res);
  if (res.headersSent) return;
  const result = handleDocumentUploadPayload(state, req.body || {}, actor ? actor.id : 'guest');
  res.status(result.status); return await sendJsonAfterPersistence(res, result.payload);
});

apiRouter.post(
  '/admissions/upload-document',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const result = handleDocumentUploadPayload(state, req.body || {}, req.user!.id);
    if (result.status === 201) {
      const doc = result.payload.document;
      db.logAudit({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'ADMISSION_DOCUMENT_UPLOADED',
        resource: 'ADMISSION_DOCUMENT',
        details: { documentId: doc.id, label: doc.label, fileName: doc.fileName, mimeType: doc.mimeType, fileSize: doc.fileSize },
        ipAddress: clientIp(req),
      });
    }
    res.status(result.status); return await sendJsonAfterPersistence(res, result.payload);
  }
);

apiRouter.get('/admissions/documents/:docId', async (req: AuthenticatedRequest, res: Response) => {
  const docId = String(req.params.docId || '').trim();
  if (!docId || !/^[a-zA-Z0-9_-]+$/.test(docId)) {
    return res.status(400).json({ success: false, message: 'Invalid document ID.' });
  }
  const state = db.getState();
  const record = (state.uploadedDocuments || []).find((d: any) => d.id === docId);
  if (!record) {
    return res.status(404).json({ success: false, message: 'Document not found.' });
  }

  const draftToken = String(req.query.draftToken || req.headers['x-draft-token'] || '');
  const actor = await resolveOptionalUserFromReq(req, res);
  if (res.headersSent) return;
  const draftAuthorized = Boolean(draftToken && record.draftToken && draftToken === record.draftToken);

  if (!actor && !draftAuthorized) {
    return res.status(401).json({ success: false, message: 'Authentication required to view this document.' });
  }

  if (actor) {
    const ownsLinkedApp = (state.applications || []).some(
      (a: any) =>
        a.userId === actor.id &&
        Array.isArray(a.uploadedDocuments) &&
        a.uploadedDocuments.some((d: any) => d.id === docId)
    );
    const isAdminOrOwner =
      ADMISSION_STAFF_ROLES.has(actor.role) ||
      record.uploadedByUserId === actor.id ||
      ownsLinkedApp ||
      draftAuthorized;
    if (!isAdminOrOwner) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to access this supporting document.',
      });
    }
  }

  const targetPath = path.resolve(ADMISSION_UPLOAD_DIR, String(record.storedName || ''));
  if (!targetPath.startsWith(ADMISSION_UPLOAD_DIR + path.sep) || !fs.existsSync(targetPath)) {
    return res.status(404).json({ success: false, message: 'Document file not found on storage.' });
  }

  const safeFileName = path
    .basename(String(record.fileName || 'document'))
    .replace(/["\r\n]/g, '_');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', record.mimeType || 'application/octet-stream');
  {
    // ASCII-only fallback (Node setHeader rejects non-Latin-1 chars)
    const asciiFallback = safeFileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\;]/g, '_');
    // RFC 5987 UTF-8 encoding for filename*=UTF-8''...
    const encodedName = encodeURIComponent(safeFileName).replace(
      /['()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
    );
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`
    );
  }
  return res.sendFile(targetPath);
});

const CREDIT_GRADES = new Set(['A1', 'B2', 'B3', 'C4', 'C5', 'C6']);

function countOLevelCreditsFromSitting(academicDetails: Record<string, any>) {
  const subjects: Array<{ subject: string; grade: string }> = [];
  if (academicDetails.firstSitting?.subjects) {
    for (const s of academicDetails.firstSitting.subjects) subjects.push(s);
  }
  if (academicDetails.secondSitting?.subjects) {
    for (const s of academicDetails.secondSitting.subjects) subjects.push(s);
  }
  let creditCount = 0;
  let hasEnglishCredit = false;
  let hasMathCredit = false;
  for (const s of subjects) {
    const grade = String(s.grade || '').toUpperCase().trim();
    const subj = String(s.subject || '').toLowerCase().trim();
    if (CREDIT_GRADES.has(grade)) {
      creditCount += 1;
      if (subj.includes('english')) hasEnglishCredit = true;
      if (subj.includes('math')) hasMathCredit = true;
    }
  }
  return { creditCount, hasEnglishCredit, hasMathCredit };
}

apiRouter.post('/admissions/apply', async (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const body = req.body || {};
  let user = await resolveOptionalUserFromReq(req, res);
  if (res.headersSent) return;
  let issuedToken: string | undefined;
  let createdApplicantUser = false;

  if (!Array.isArray(state.applications)) state.applications = [];
  if (!Array.isArray(state.users)) state.users = [];

  if (!user) {
    const email = String(body.email || '').toLowerCase().trim();
    const username = String(body.username || '').toLowerCase().trim();
    const password = String(body.password || '');
    const confirmPassword = String(body.confirmPassword || '');
    const fullName = `${String(body.firstName || '').trim()} ${String(body.middleName || '').trim()} ${String(body.lastName || '').trim()}`.replace(/\s+/g, ' ').trim();

    if (!email || !username || !password || !fullName) {
      return res.status(400).json({
        success: false,
        message: 'First Name, Last Name, Username, Email Address, and Password are required.',
      });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
    }
    if (confirmPassword && password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Password and Confirm Password do not match.' });
    }
    const duplicateUser = state.users.find(
      (u: any) => String(u.email || '').toLowerCase() === email || (u.username && String(u.username).toLowerCase() === username)
    );
    if (duplicateUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email or username already exists. Please sign in to continue or update your application.',
      });
    }

    user = {
      id: `usr-app-${Date.now()}`,
      username,
      email,
      passwordHash: hashPassword(password),
      fullName,
      phone: String(body.phone || '').trim(),
      photoUrl: body.photoUrl || '',
      role: 'APPLICANT',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: utcNowIso(),
    };
    createdApplicantUser = true;
  }

  const apps = state.applications;
  const existing = apps.find((a: any) => a.userId === user!.id);
  if (
    existing &&
    (existing.admissionDecisionStatus === 'ADMITTED' || existing.status === 'ACCEPTED') &&
    !existing.isUnlockedForEdit
  ) {
    return res.status(403).json({
      success: false,
      message: 'Your admission application is locked because admission has been offered. Contact the Registrar if edits are required.',
    });
  }

  const settings = state.settings || {};
  const isV2 = Boolean(body.v2Application || body.certificationLevel || body.academicDetails || body.nextOfKin || body.applicationFeePayment || body.paymentDetails);
  const currentSession = String(body.session || settings.currentSession || requireSetting(state, 'currentSession', 'Academic Session')).trim();
  const programmeId = String(body.programmeId || existing?.programmeId || 'prog-nd-agric').trim();
  const programme = (state.programmes || []).find((p: any) => p.id === programmeId);
  if (!programme) {
    return res.status(400).json({ success: false, message: 'Selected programme does not exist.' });
  }

  const certificationLevelByKey: Record<string, 'Basic' | 'ND' | 'HND'> = {
    BASIC: 'Basic',
    ND: 'ND',
    HND: 'HND',
  };
  const programmeLevelKey = String(
    programme.certificationLevel || programme.qualification || ''
  ).trim().toUpperCase();
  const certLevel = certificationLevelByKey[programmeLevelKey];

  if (!certLevel) {
    return res.status(400).json({
      success: false,
      message: 'The selected programme has no valid certification level configured. Please contact the institution.',
    });
  }

  if (body.certificationLevel !== undefined &&
      body.certificationLevel !== null &&
      String(body.certificationLevel).trim() !== '') {
    const submittedLevelKey = String(body.certificationLevel).trim().toUpperCase();

    if (!certificationLevelByKey[submittedLevelKey] ||
        submittedLevelKey !== programmeLevelKey) {
      return res.status(400).json({
        success: false,
        message: 'The submitted certification level does not match the selected programme.',
      });
    }
  }
  const entryMode = body.entryMode === 'Part-Time' ? 'Part-Time' : 'Full-Time';

  if (body.secondChoiceProgrammeId) {
    const secondProg = (state.programmes || []).find((p: any) => p.id === body.secondChoiceProgrammeId);
    if (!secondProg) {
      return res.status(400).json({ success: false, message: 'Selected second choice programme does not exist.' });
    }
    const secondLevelKey = String(
      secondProg.certificationLevel || secondProg.qualification || ''
    ).trim().toUpperCase();
    const secondLevel = certificationLevelByKey[secondLevelKey];

    if (!secondLevel || secondLevel !== certLevel) {
      return res.status(400).json({
        success: false,
        message: 'Second choice course must belong to the same certification level.',
      });
    }
  }

  const parsedDocs: { docs: any[]; error?: string } =
    'uploadedDocuments' in body
      ? sanitizeUploadedDocumentList(body.uploadedDocuments)
      : { docs: Array.isArray(existing?.uploadedDocuments) ? existing.uploadedDocuments : [] };
  if (parsedDocs.error) {
    return res.status(400).json({ success: false, message: parsedDocs.error });
  }

  const flags: string[] = [];
  if (isV2) {
    if (!body.firstName || !body.lastName || !body.gender || !body.dob || !body.phone || !body.email || !body.stateOfOrigin || !body.lga || !body.permanentHomeAddress) {
      return res.status(400).json({
        success: false,
        message: 'Please complete all compulsory personal details fields.',
      });
    }
    const nok = body.nextOfKin || {};
    if (!nok.firstName || !nok.lastName || !nok.relationship || !nok.phone || !nok.address) {
      return res.status(400).json({
        success: false,
        message: 'Please complete all compulsory Next of Kin fields.',
      });
    }

    const acad = body.academicDetails || {};
    const awaitingResult = Boolean(acad.awaitingResult);
    const minCredits = Number(settings.minOLevelCredits ?? 4);
    const minJamb = Number(settings.minJambScore ?? 100);

    if (certLevel === 'ND') {
      const jambNum = acad.jambRegNumber || acad.jambNumber;
      if (!jambNum || !acad.jambYear || acad.jambScore === undefined || acad.jambScore === null || acad.jambScore === '') {
        return res.status(400).json({
          success: false,
          message: 'JAMB Registration Number, JAMB Year, and JAMB Score are compulsory for ND applicants.',
        });
      }
      if (Number(acad.jambScore) < minJamb) {
        return res.status(400).json({
          success: false,
          message: `Minimum JAMB score for ND is ${minJamb}`,
        });
      }
      if (awaitingResult) {
        flags.push('Awaiting Result');
      } else {
        if (!acad.firstSitting?.examName || !acad.firstSitting?.examNumber || !acad.firstSitting?.examType) {
          return res.status(400).json({
            success: false,
            message: 'First Sitting O-Level details (Exam Name, Exam Number, Exam Type) are compulsory for ND applicants.',
          });
        }
        const check = countOLevelCreditsFromSitting(acad);
        if (check.creditCount < minCredits || !check.hasEnglishCredit || !check.hasMathCredit) {
          return res.status(400).json({
            success: false,
            message: `Minimum ${minCredits} credits including English and Mathematics in not more than 2 sittings required (or select Awaiting Result).`,
          });
        }
      }
    } else if (certLevel === 'HND') {
      const hnd = acad.hndDetails || acad;
      const gradYear = hnd.yearOfGraduation || hnd.ndGraduationYear;
      if (!hnd.previousQualification || !hnd.previousInstitution || !hnd.courseStudiedInNd || !gradYear || !hnd.ndGrade || !hnd.ndCertificateNumber) {
        return res.status(400).json({
          success: false,
          message: 'Previous ND/NCE qualification details and Certificate Number are compulsory for HND applicants.',
        });
      }
      if (hnd.ndGrade === 'Pass') {
        flags.push('Pass grade - may require 2 years IT or Pre-HND');
      }
      if (awaitingResult) {
        flags.push('Awaiting Result');
      } else {
        const check = countOLevelCreditsFromSitting(acad);
        if (check.creditCount < minCredits || !check.hasEnglishCredit || !check.hasMathCredit) {
          return res.status(400).json({
            success: false,
            message: `Minimum ${minCredits} credits including English and Mathematics in not more than 2 sittings required.`,
          });
        }
      }
    } else if (certLevel === 'Basic') {
      if (awaitingResult) {
        flags.push('Awaiting Result');
      }
    }

    const levelNorm = certLevel.toUpperCase();
    const activeConfigs = (state.supportingDocumentConfigs || []).filter(
      (c: any) =>
        c.isActive !== false &&
        c.isCompulsory === true &&
        (c.key || c.code) !== 'jamb_admission_letter' &&
        (c.key || c.code) !== 'ND_JAMB_ADMISSION_LETTER' &&
        (c.appliesTo === 'ALL' || String(c.appliesTo || '').toUpperCase() === levelNorm)
    );
    for (const cfg of activeConfigs) {
      const cfgKey = cfg.key || cfg.code || cfg.id;
      const matched = parsedDocs.docs.some(
        (d: any) =>
          d.configId === cfg.id ||
          (cfgKey && d.configKey === cfgKey) ||
          String(d.label || '').toLowerCase() === String(cfg.name || '').toLowerCase()
      );
      if (!matched) {
        return res.status(400).json({
          success: false,
          message: `Missing Compulsory Document: ${cfg.name}`,
        });
      }
    }

    if (!body.declarationAccepted || !String(body.applicantSignature || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'You must accept the declaration and enter your full name signature before submitting.',
      });
    }
  }

  const levelCode = certLevel.toUpperCase() === 'BASIC' ? 'BASIC' : certLevel.toUpperCase() === 'HND' ? 'HND' : 'ND';
  const sessionYear = currentSession.slice(0, 4);
  const appNumber = existing?.applicationNumber?.startsWith('ECANR/')
    ? existing.applicationNumber
    : `ECANR/${sessionYear}/${levelCode}/${String(apps.length + 1).padStart(4, '0')}`;

  const applicationFeeLevel = certLevel === 'Basic' ? 'Basic' : certLevel === 'HND' ? 'HND' : 'ND';
  const cmsFeeAmount = Number((await resolveApplicationFeeAmountFromRegistry(applicationFeeLevel)) ?? 0);

  if (!Number.isFinite(cmsFeeAmount) || cmsFeeAmount <= 0) {
    return res.status(400).json({
      success: false,
      message: 'The application fee for this programme is not configured. Please contact the institution.',
    });
  }

  let verifiedApplicationFeePayment: any = null;
  if (isV2) {
    const proof = body.applicationFeePayment || {};
    const reference = String(proof.reference || '').trim();
    const credential = String(proof.credential || '');
    const applicantEmail = String(body.email || user.email || '').trim().toLowerCase();
    if (applicantEmail !== String(user.email || '').trim().toLowerCase()) {
      return res.status(400).json({ success: false, message: 'The application email must match the email used for the verified application-fee payment.' });
    }

    if (reference && credential) {
      const attempt = (state.payments || []).find((p: any) =>
        p.reference === reference &&
        String(p.provider || '').toLowerCase() === 'paystack' &&
        String(p.feeType || '').toUpperCase() === 'APPLICATION_FEE'
      );
      if (!attempt) return res.status(402).json({ success: false, message: 'No matching Paystack application-fee payment attempt was found.' });
      const suppliedHash = crypto.createHash('sha256').update(credential).digest();
      const storedHash = Buffer.from(String(attempt.credentialHash || ''), 'hex');
      if (!attempt.credentialHash || storedHash.length !== suppliedHash.length || !crypto.timingSafeEqual(storedHash, suppliedHash)) {
        return res.status(403).json({ success: false, message: 'The application-fee verification credential is invalid.' });
      }
      const alreadyUsedByThisApplication = Boolean(
        attempt.usedAt &&
        existing &&
        attempt.applicationId === existing.id &&
        attempt.userId === user.id
      );
      if (attempt.usedAt && !alreadyUsedByThisApplication) {
        return res.status(409).json({ success: false, message: 'This application-fee payment credential has already been used.' });
      }
      const credentialExpiry = Date.parse(String(attempt.credentialExpiresAt || ''));
      if (
        !alreadyUsedByThisApplication &&
        (!Number.isFinite(credentialExpiry) || credentialExpiry <= Date.now())
      ) {
        return res.status(410).json({ success: false, message: 'The application-fee verification credential has expired. Please restart checkout.' });
      }
      if (
        String(attempt.status || '').toUpperCase() !== 'PAID' ||
        !isVerifiedApplicationFeeSource(attempt.verificationSource) ||
        !attempt.verifiedAt ||
        String(attempt.email || '').trim().toLowerCase() !== applicantEmail ||
        String(attempt.level || '').toUpperCase() !== String(certLevel).toUpperCase() ||
        Number(attempt.amount) !== cmsFeeAmount
      ) {
        return res.status(402).json({ success: false, message: 'The application-fee payment is not verified for this applicant, programme level, and current CMS fee.' });
      }
      verifiedApplicationFeePayment = attempt;
    } else if (existing) {
      verifiedApplicationFeePayment = (state.payments || []).find((p: any) =>
        p.applicationId === existing.id &&
        p.userId === user.id &&
        String(p.email || '').trim().toLowerCase() === String(user.email || '').trim().toLowerCase() &&
        String(p.feeType || '').toUpperCase() === 'APPLICATION_FEE' &&
        String(p.status || '').toUpperCase() === 'PAID' &&
        String(p.provider || '').toLowerCase() === 'paystack' &&
        isVerifiedApplicationFeeSource(p.verificationSource) &&
        p.verifiedAt &&
        Number(p.amount) === cmsFeeAmount &&
        String(p.level || '').toUpperCase() === String(certLevel).toUpperCase()
      ) || null;
    }
    if (!verifiedApplicationFeePayment) {
      return res.status(402).json({ success: false, message: 'A verified application-fee payment is required before submitting this application.' });
    }
  }

  const passportDoc = parsedDocs.docs.find(
    (d: any) =>
      d.configKey === 'passport_photo' ||
      d.configKey === 'PASSPORT_PHOTO' ||
      String(d.label || '').toLowerCase().includes('passport')
  );
  const resolvedPhoto = body.photoUrl || passportDoc?.url || existing?.photoUrl || user.photoUrl || '';
  if (resolvedPhoto && !isProfilePhotoLocked(state, user)) {
    const usr = (state.users || []).find((u: any) => u.id === user!.id);
    if (usr) usr.photoUrl = resolvedPhoto;
    else if (createdApplicantUser) user.photoUrl = resolvedPhoto;
  }

  const dobDate = body.dob ? new Date(body.dob) : null;
  const computedAge =
    dobDate && !Number.isNaN(dobDate.getTime())
      ? Math.max(0, new Date().getUTCFullYear() - dobDate.getUTCFullYear())
      : body.age;

  const now = utcNowIso();
  const appData: Record<string, any> = {
    ...(existing || {}),
    id: existing ? existing.id : `app-${Date.now()}`,
    applicationNumber: appNumber,
    userId: user.id,
    certificationLevel: certLevel,
    schoolId: programme.schoolId || getDepartmentSchoolId(state, programme.departmentId) || '',
    departmentId: programme.departmentId,
    programmeId,
    secondChoiceProgrammeId: body.secondChoiceProgrammeId || undefined,
    entryMode,
    session: currentSession,
    firstName: body.firstName || String(user.fullName || 'Applicant').split(' ')[0],
    lastName: body.lastName || String(user.fullName || '').split(' ').slice(1).join(' '),
    middleName: body.middleName || body.otherNames || '',
    otherNames: body.otherNames || body.middleName || '',
    username: user.username || body.username || '',
    gender: body.gender || 'Male',
    dob: body.dob || '2005-01-01',
    age: computedAge,
    phone: body.phone || user.phone || '',
    email: body.email || user.email,
    photoUrl: resolvedPhoto,
    nationality: body.nationality || 'Nigerian',
    country: body.country || 'Nigeria',
    stateOfOrigin: body.stateOfOrigin || 'Edo State',
    lga: body.lga || 'Oredo',
    maritalStatus: body.maritalStatus || 'Single',
    religion: body.religion || '',
    hasDisability: Boolean(body.hasDisability),
    disabilityDetails: body.disabilityDetails || '',
    permanentHomeAddress: body.permanentHomeAddress || body.residentialAddress || '',
    residentialAddress: body.residentialAddress || body.permanentHomeAddress || '',
    previousSchoolAttended: body.previousSchoolAttended || '',
    yearOfGraduation: body.yearOfGraduation || '',
    howDidYouHearAboutUs: body.howDidYouHearAboutUs || '',
    guardianName: body.guardianName || '',
    guardianPhone: body.guardianPhone || '',
    nextOfKin: body.nextOfKin || existing?.nextOfKin,
    academicDetails: body.academicDetails || existing?.academicDetails,
    oLevelResults:
      body.oLevelResults ||
      (body.academicDetails?.firstSitting?.subjects
        ? body.academicDetails.firstSitting.subjects.map((s: any) => ({
            subject: s.subject,
            grade: s.grade,
            examNumber: body.academicDetails.firstSitting.examNumber,
            examType: body.academicDetails.firstSitting.examType,
          }))
        : existing?.oLevelResults || []),
    uploadedDocuments: parsedDocs.docs,
    paymentDetails: isV2
      ? {
          feeAmount: cmsFeeAmount,
          paymentMethod: 'Paystack',
          transactionReference: verifiedApplicationFeePayment.reference,
          paymentDate: verifiedApplicationFeePayment.verifiedAt || now,
          provider: verifiedApplicationFeePayment.provider || 'PAYSTACK',
        }
      : existing?.paymentDetails,
    applicationFeePaid: isV2 ? true : Boolean(existing?.applicationFeePaid),
    feePaid: isV2 ? true : Boolean(existing?.feePaid),
    paymentStatus: isV2 ? 'PAID' : existing?.paymentStatus,
    applicationFeeAmount: isV2 ? cmsFeeAmount : existing?.applicationFeeAmount,
    declarationAccepted: Boolean(body.declarationAccepted ?? true),
    applicantSignature: String(body.applicantSignature || `${body.firstName || ''} ${body.lastName || ''}`).trim(),
    declarationDate: now,
    status: isV2 ? 'PENDING' : 'SUBMITTED',
    stageStatus: 'SUBMITTED',
    flags: flags.length > 0 ? flags : undefined,
    isUnlockedForEdit: false,
    submittedAt: now,
    screeningNotes: flags.length > 0 ? `Flags: ${flags.join('; ')}` : 'Your application is under review.',
  };

  if (createdApplicantUser) {
    state.users.push(user);
    issuedToken = generateToken(user);
  }
  if (isV2 && verifiedApplicationFeePayment) {
    verifiedApplicationFeePayment.applicationId = existing?.id || appData.id;
    verifiedApplicationFeePayment.userId = user.id;
    verifiedApplicationFeePayment.usedAt = now;
  }

  if (existing) {
    const idx = apps.findIndex((a: any) => a.id === existing.id);
    apps[idx] = appData;
  } else {
    apps.push(appData);
  }

  try {
  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: 'ADMISSION_APPLICATION_SUBMITTED',
    resource: 'APPLICATION',
    details: {
      applicationNumber: appNumber,
      certificationLevel: certLevel,
      programmeId,
      supportingDocumentsCount: parsedDocs.docs.length,
      flags,
    },
    ipAddress: clientIp(req),
  });
    await db.flushPendingWrites();
  } catch (error) {
    console.error('[EDOCASTI] Application submission persistence failed:', error);
    return res.status(503).json({
      success: false,
      message: 'Application submission could not be confirmed as saved. Please contact the institution before retrying.'
    });
  }

  return res.json({
    success: true,
    application: appData,
    ...(issuedToken ? { token: issuedToken, user: serializeAuthUser(state, user) } : {}),
  });
});

apiRouter.patch(
  '/admissions/:appId/documents/:docId/verify',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'ADMISSIONS_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const docId = String(req.params.docId || '');
    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId);
    if (!app) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found.' });
    }
    const doc = (app.uploadedDocuments || []).find((d: any) => d.id === docId);
    if (!doc) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Document not found on application.' });
    }
    const status = String((req.body || {}).verificationStatus || '').toUpperCase();
    if (!['VERIFIED', 'REJECTED', 'PENDING'].includes(status)) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Status must be VERIFIED, REJECTED, or PENDING.' });
    }
    const reason = String((req.body || {}).rejectionReason || '').trim();
    if (status === 'REJECTED' && reason.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Provide a clear reason when rejecting a document.' });
    }
    doc.verificationStatus = status;
    doc.rejectionReason = status === 'REJECTED' ? reason : undefined;
    doc.verifiedBy = `${req.user!.fullName} (${req.user!.role})`;
    doc.verifiedAt = utcNowIso();
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, application: app, document: doc });
  }
);

apiRouter.post(
  '/admissions/:appId/reupload-document',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId && a.userId === req.user!.id);
    if (!app) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found or unauthorized.' });
    }
    const { replaceDocId, newDocument } = req.body || {};
    if (!newDocument || !newDocument.id || !newDocument.url) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'A replacement document payload is required.' });
    }
    if (!Array.isArray(app.uploadedDocuments)) app.uploadedDocuments = [];
    const idx = app.uploadedDocuments.findIndex((d: any) => d.id === replaceDocId);
    const updatedEntry = {
      ...newDocument,
      verificationStatus: 'PENDING',
      rejectionReason: undefined,
      uploadedAt: utcNowIso(),
    };
    if (idx !== -1) {
      app.uploadedDocuments[idx] = updatedEntry;
    } else {
      app.uploadedDocuments.push(updatedEntry);
    }
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, application: app });
  }
);

apiRouter.patch(
  '/admissions/:appId/unlock',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId);
    if (!app) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found.' });
    }
    app.isUnlockedForEdit = Boolean((req.body || {}).unlocked ?? true);
    db.saveState();
    db.logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: app.isUnlockedForEdit ? 'APPLICATION_UNLOCKED_FOR_EDIT' : 'APPLICATION_LOCKED',
      resource: 'APPLICATION',
      details: { applicationId: app.id, applicationNumber: app.applicationNumber },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, application: app });
  }
);

apiRouter.put(
  '/admissions/:appId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'ADMISSIONS_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const app = (db.getState().applications || []).find((a: any) => a.id === appId);
    if (!app) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found.' });
    }
    const body = req.body || {};
    if ('uploadedDocuments' in body) {
      const parsedDocs = sanitizeUploadedDocumentList(body.uploadedDocuments);
      if (parsedDocs.error) {
        res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: parsedDocs.error });
      }
      body.uploadedDocuments = parsedDocs.docs;
    }
    const savedId = app.id;
    Object.assign(app, body);
    app.id = savedId;
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, application: app });
  }
);

apiRouter.delete(
  '/admissions/:appId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const apps = db.getState().applications || [];
    const idx = apps.findIndex((a: any) => a.id === appId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found.' });
    }
    apps.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Application deleted.' });
  }
);

// Frontend never decides payment; it only calls these and reads back state.
// ============================================================================

// GET authoritative payment status for current user
apiRouter.get(
  '/admissions/payment-status',
  authenticateToken,
  (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const user = req.user!;
    const app = (state.applications || []).find((a: any) => a.userId === user.id);
    const student = (state.students || []).find((s: any) => s.userId === user.id);
    const payments = (state.payments || []).filter((p: any) =>
      (app && p.applicationId === app.id) || p.userId === user.id
    );
    const appFeePaid = payments.some((p: any) =>
      String(p.feeType || '').toUpperCase() === 'APPLICATION_FEE' &&
      String(p.status || '').toUpperCase() === 'PAID' &&
      String(p.provider || '').toLowerCase() === 'paystack' &&
      isVerifiedApplicationFeeSource(p.verificationSource) &&
      Boolean(p.verifiedAt) &&
      Boolean(p.providerTransactionId)
    );
    const acceptanceFeePaid = hasStudentPaidAcceptanceFee(state, student);
    const safePayments = payments.map((payment: any) => {
      const safePayment = { ...payment };
      delete safePayment.credentialHash;
      delete safePayment.authorizationUrl;
      delete safePayment.accessCode;
      return safePayment;
    });
    return res.json({
      success: true,
      applicationFeePaid: appFeePaid,
      acceptanceFeePaid,
      applicationId: app?.id || null,
      application: app || null,
      payments: safePayments,
    });
  }
);


apiRouter.get(
  '/admissions/:appId',
  authenticateToken,
  (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId);
    if (!app) {
      return res.status(404).json({ success: false, message: 'Application not found.' });
    }

    const actor = req.user!;
    const allowedStaff = new Set([
      'SUPER_ADMIN',
      'INSTITUTION_ADMIN',
      'RECTOR',
      'REGISTRAR',
      'ADMISSIONS_OFFICER',
      'EXAM_OFFICER',
      'DEAN',
    ]);
    if (!allowedStaff.has(actor.role) && app.userId !== actor.id) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view this applicant profile.',
      });
    }

    const prog = (state.programmes || []).find((p: any) => p.id === app.programmeId);
    const linkedUser = (state.users || []).find((u: any) => u.id === app.userId);
    const enriched = {
      ...app,
      programmeName: prog ? prog.name : app.programmeName || app.programmeId,
      phone: app.phone || linkedUser?.phone || '',
      email: app.email || linkedUser?.email || '',
      photoUrl: app.photoUrl || linkedUser?.photoUrl || '',
      uploadedDocuments: Array.isArray(app.uploadedDocuments) ? app.uploadedDocuments : [],
      screeningHistory: Array.isArray(app.screeningHistory) ? app.screeningHistory : [],
    };

    if (allowedStaff.has(actor.role)) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'ADMISSION_PROFILE_VIEWED',
        resource: 'APPLICATION',
        details: { applicationId: app.id, applicationNumber: app.applicationNumber },
        ipAddress: clientIp(req),
      });
    }
    return res.json({ success: true, application: enriched });
  }
);

apiRouter.patch(
  '/admissions/:appId/decision',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'ADMISSIONS_OFFICER', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const { status, screeningNotes } = req.body || {};
    const validStatuses = new Set(['PENDING', 'UNDER_REVIEW', 'WAITLISTED', 'ADMITTED', 'OFFERED', 'NOT_ADMITTED', 'REJECTED']);
    if (!validStatuses.has(String(status || ''))) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Decision status must be PENDING, UNDER_REVIEW, WAITLISTED, ADMITTED, OFFERED, NOT_ADMITTED, or REJECTED.',
      });
    }

    const cleanNotes = typeof screeningNotes === 'string' ? screeningNotes.trim() : '';
    if ((status === 'REJECTED' || status === 'NOT_ADMITTED') && cleanNotes.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A clear reason / comment is required before declining an application.',
      });
    }

    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId);
    if (!app) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found.' });
    }
    if (app.status === 'ACCEPTED' && !['PENDING', 'UNDER_REVIEW'].includes(String(status))) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'An accepted admission offer cannot be rejected.',
      });
    }

    const actor = req.user!;
    const now = utcNowIso();

    if (status === 'PENDING' || status === 'UNDER_REVIEW') {
      resetApplicationAdmissionState(state, app, status);
    } else if (status === 'ADMITTED' || status === 'OFFERED') {
      app.admissionDecisionStatus = 'ADMITTED';
      app.admissionDecisionAt = now;
      app.admissionDecisionBy = `${actor.fullName} (${actor.role})`;
    } else if (status === 'NOT_ADMITTED' || status === 'REJECTED') {
      app.admissionDecisionStatus = 'NOT_ADMITTED';
      app.admissionDecisionAt = now;
      app.admissionDecisionBy = `${actor.fullName} (${actor.role})`;
    } else if (status === 'WAITLISTED') {
      app.admissionDecisionStatus = 'WAITLISTED';
      app.admissionDecisionAt = now;
      app.admissionDecisionBy = `${actor.fullName} (${actor.role})`;
    }

    // Reissuing an official offer resets any previous applicant response.
    if (status === 'ADMITTED' || status === 'OFFERED') {
      app.offerResponse = null;
      app.offerRespondedAt = null;
    }

    // Withdraw admission artefacts when an unaccepted offer is reversed.
    if (status === 'NOT_ADMITTED' || status === 'REJECTED' || status === 'WAITLISTED') {
      delete app.admittedMatricNumber;
      delete app.admissionLetterRendered;
      delete app.admissionLetterTemplateSnapshot;
      delete app.admissionLetterRegistrarSignatureSnapshot;
      delete app.admissionLetterSchoolStampSnapshot;
      delete app.admissionLetterFooterSnapshot;
      delete app.admissionLetterRegistrarNameSnapshot;
      delete app.admissionLetterIssuedAt;
      app.isUnlockedForEdit = true;
      app.offerResponse = null;
      app.offerRespondedAt = null;
    }
    if (cleanNotes) {
      app.screeningNotes = cleanNotes;
    }
    app.reviewedBy = `${actor.fullName} (${actor.role})`;
    app.decisionAt = now;
    app.notificationStatus = 'PORTAL_STATUS_RECORDED';

    if (app.admissionDecisionStatus === 'ADMITTED') {
      const prog = (state.programmes || []).find((p: any) => p.id === app.programmeId);
      const dept = (state.departments || []).find((d: any) => d.id === prog?.departmentId);
      const school = (state.schools || []).find((s: any) => s.id === (dept?.schoolId || prog?.schoolId));
      const qual = prog?.certificationLevel || prog?.qualification || app.certificationLevel || 'ND';
      if (!app.admittedMatricNumber) {
        app.admittedMatricNumber = buildMatriculationNumber(state, qual, app.session || state.settings?.currentSession || requireSetting(state, 'currentSession', 'Academic Session'));
      }
      app.isUnlockedForEdit = false;
      const tpl = state.settings?.admissionLetterTemplate || 'Congratulations {{fullName}}! You have been offered provisional admission into {{programmeName}} ({{departmentName}}, {{schoolName}}) for the {{session}} Academic Session. Matriculation Number: {{matricNumber}}.';
      app.admissionLetterTemplateSnapshot = String(tpl);
      app.documentCmsSnapshot = snapshotDocumentCmsSettings(state.settings || {});

      // Preserve the admission branding as it exists when this offer is issued.
      // Later CMS changes must not alter an already-issued admission letter.
      // Preserve the active Registrar identity with this issued admission letter.
      const activeRegistrar = (state.users || []).find((user: any) =>
        String(user.role || '').toUpperCase() === 'REGISTRAR' &&
        user.isActive !== false &&
        user.active !== false &&
        !user.isLocked &&
        String(user.fullName || '').trim()
      );

      const configuredRegistrarId = String(state.settings?.admissionLetterRegistrarUserId || '');
      const assignedRegistrar = configuredRegistrarId
        ? (state.users || []).find((user: any) =>
            user.id === configuredRegistrarId &&
            String(user.role || '').toUpperCase() === 'REGISTRAR' &&
            user.isActive !== false &&
            !user.isLocked &&
            String(user.fullName || '').trim()
          )
        : activeRegistrar;

      app.admissionLetterRegistrarUserIdSnapshot = String(assignedRegistrar?.id || '');
      app.admissionLetterRegistrarNameSnapshot = String(assignedRegistrar?.fullName || '').trim();
      app.admissionLetterRegistrarTitleSnapshot = String(assignedRegistrar?.designation || '').trim();
      app.admissionLetterRegistrarSignatureSnapshot = String(assignedRegistrar?.signatureUrl || '');
      app.admissionLetterSchoolStampSnapshot =
        String(state.settings?.schoolStampUrl || '');

      const defaultAdmissionFooter =
        `Official System Record generated from the ${state.settings?.shortName || 'Institution'} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`;

      app.admissionLetterFooterSnapshot =
        String(state.settings?.admissionLetterFooter || defaultAdmissionFooter);
      const fullName = `${app.firstName || ''} ${app.middleName || ''} ${app.lastName || ''}`.replace(/\s+/g, ' ').trim();
      app.admissionLetterRendered = tpl
        .replace(/\{\{fullName\}\}/g, fullName)
        .replace(/\{\{programmeName\}\}/g, prog?.name || app.programmeName || 'Programme')
        .replace(/\{\{departmentName\}\}/g, dept?.name || 'Academic Department')
        .replace(/\{\{schoolName\}\}/g, school?.name || 'Academic School')
        .replace(/\{\{session\}\}/g, app.session || requireSetting(state, 'currentSession', 'Academic Session'))
        .replace(/\{\{certificationLevel\}\}/g, prog?.certificationLevel || prog?.qualification || app.certificationLevel || '')
        .replace(/\{\{matricNumber\}\}/g, app.admittedMatricNumber);
    }

    if (!Array.isArray(app.screeningHistory)) {
      app.screeningHistory = [];
    }
    app.screeningHistory.push({
      id: `scr-${Date.now()}-${randomInt(100, 999)}`,
      status,
      notes: cleanNotes || app.screeningNotes || undefined,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      timestamp: now,
    });

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'ADMISSION_DECISION_RECORDED',
      resource: 'APPLICATION',
      details: {
        applicationId: appId,
        applicationNumber: app.applicationNumber,
        applicationStatus: app.status,
        admissionDecisionStatus: app.admissionDecisionStatus ?? null,
        requestedDecision: status,
        matricNumber: app.admittedMatricNumber || null,
        reason: cleanNotes || null,
        decisionBy: app.admissionDecisionBy || app.reviewedBy,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, application: app });
  }
);

apiRouter.post('/admissions/:appId/decline-offer', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const appId = String(req.params.appId || '');
  const state = db.getState();
  const app = (state.applications || []).find((a: any) => a.id === appId && a.userId === req.user!.id);
  if (!app) {
    res.status(404);
    return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found or unauthorized.' });
  }
  if (app.status === 'ACCEPTED' || app.offerResponse === 'ACCEPTED') {
    res.status(409); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'An accepted admission offer cannot be declined.',
    });
  }
  if (app.admissionDecisionStatus !== 'ADMITTED') {
    res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'An official admission offer is required before it can be declined.' });
  }
  app.offerResponse = 'DECLINED';
  app.offerRespondedAt = utcNowIso();
  db.saveState();
  return await sendJsonAfterPersistence(res, { success: true, application: app, message: 'Admission offer declined.' });
});

// Applicant-supplied references are not proof of payment. This endpoint remains fail-closed
// until acceptance-fee checkout is routed through the verified payment-provider workflow.
apiRouter.post(
  '/admissions/:appId/pay-acceptance',
  authenticateToken,
  (_req: AuthenticatedRequest, res: Response) => paymentProviderUnavailable(_req, res)
);

apiRouter.post('/admissions/:appId/accept-offer', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const appId = String(req.params.appId || '');
  const user = req.user!;
  const state = db.getState();
  const app = (state.applications || []).find((a: any) => a.id === appId && a.userId === user.id);
  if (!app) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found or unauthorized.' });
  }
  if (app.offerResponse === 'DECLINED') {
    res.status(409); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'This offer was declined. An authorised admissions officer must reissue the offer before it can be accepted.',
    });
  }
  if (app.admissionDecisionStatus !== 'ADMITTED') {
    res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'An official admission offer is required before it can be accepted.' });
  }
  if (!String(app.session || '').trim()) {
    app.session = state.settings?.currentSession || requireSetting(state, 'currentSession', 'Academic Session');
  }

  const feeEnabled = isFeeManagementEnabled();
  if (!feeEnabled) {
    res.status(503);
    return await sendJsonAfterPersistence(res, {
      success: false,
      code: 'FEE_MANAGEMENT_DISABLED',
      message: 'Admissions are temporarily unavailable because Fee Management is disabled. Enable Fee Management and configure the applicable fees in the Fee Item catalogue before accepting applicants.',
    });
  }
  const existingStudent = (state.students || []).some((s: any) => s.userId === user.id);
  const applicantUser = (state.users || []).find((u: any) => u.id === user.id) || user;
  try {
    app.status = 'ACCEPTED';
    app.offerResponse = 'ACCEPTED';
    app.offerRespondedAt = utcNowIso();
    const studentRecord = await migrateApplicantToStudent(state, app, applicantUser);
    if (feeEnabled && !existingStudent) {
      app.feeActivationRequiredAt = utcNowIso();
    }
    db.saveState();
    const newToken = generateToken(applicantUser, req.impersonatedBy);

    let auditLogged = true;
    const ip = clientIp(req);
    try {
      db.logAudit({
        userId: applicantUser.id,
        userEmail: applicantUser.email,
        action: 'ADMISSION_OFFER_ACCEPTED',
        resource: 'APPLICATION',
        details: {
          matricNumber: studentRecord.matricNumber,
          studentId: studentRecord.id,
          feeActivationRequired: Boolean(app.feeActivationRequiredAt),
        },
        ipAddress: ip,
      });
    } catch {
      auditLogged = false;
    }

    const activationOk = await attemptAdmissionFeeActivation(app, studentRecord, applicantUser.id, ip);
    const activationPending = Boolean(app.feeActivationRequiredAt) && !activationOk;
    const msg = activationPending
      ? 'Admission accepted. Fee activation is pending and can be retried by an authorised administrator.'
      : !auditLogged
      ? 'Admission accepted, but its audit entry could not be saved. Please notify an administrator.'
      : 'Admission offer accepted successfully! Account migrated to Student.';

    res.status(activationPending ? 202 : 200); return await sendJsonAfterPersistence(res, {
      success: true,
      feeActivationPending: activationPending,
      message: msg,
      auditWarning: !auditLogged,
      student: studentRecord,
      token: newToken,
      user: serializeAuthUser(state, applicantUser),
    });
  } catch {
    res.status(500); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Admission processing could not be completed. Please contact the admissions office.',
    });
  }
});

apiRouter.post(
  '/admissions/:appId/migrate-student',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId);
    if (!app) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found.' });
    }

    const applicantUser = (state.users || []).find((u: any) => u.id === app.userId);
    if (!applicantUser) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Linked applicant user account not found.' });
    }
    if (app.offerResponse === 'DECLINED') {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'This offer was declined. An authorised admissions officer must reissue the offer before student migration.',
      });
    }
    if (app.admissionDecisionStatus !== 'ADMITTED') {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'An official admission decision is required before an applicant can be migrated.',
      });
    }
    if (!String(app.session || '').trim()) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'The application admission session is missing.',
      });
    }

    const feeEnabled = isFeeManagementEnabled();
    const programme = (state.programmes || []).find((p: any) => p.id === app.programmeId);
    const admissionLevel = `${programme?.qualification || 'ND'} I`;
    const existingStudent = (state.students || []).some((s: any) => s.userId === applicantUser.id);

    if (!feeEnabled) {
      res.status(503);
      return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'FEE_MANAGEMENT_DISABLED',
        message: 'Admissions are temporarily unavailable because Fee Management is disabled. Enable Fee Management and configure the applicable fees in the Fee Item catalogue before accepting applicants.',
      });
    }
    const actor = req.user!;
    const ip = clientIp(req);
    try {
      app.status = 'ACCEPTED';
      const studentRecord = await migrateApplicantToStudent(state, app, applicantUser);
      if (feeEnabled && !existingStudent) {
        app.feeActivationRequiredAt = utcNowIso();
      }
      db.saveState();

      let auditLogged = true;
      try {
        db.logAudit({
          userId: actor.id,
          userEmail: actor.email,
          action: 'APPLICANT_MIGRATED_TO_STUDENT',
          resource: 'STUDENT',
          details: {
            studentId: studentRecord.id,
            matricNumber: studentRecord.matricNumber,
            feeActivationRequired: Boolean(app.feeActivationRequiredAt),
          },
          ipAddress: ip,
        });
      } catch {
        auditLogged = false;
      }

      const activationOk = await attemptAdmissionFeeActivation(app, studentRecord, actor.id, ip);
      const activationPending = Boolean(app.feeActivationRequiredAt) && !activationOk;
      const msg = activationPending
        ? 'Student migration completed. Fee activation is pending and can be retried by an authorised administrator.'
        : !auditLogged
        ? 'Student migration completed, but its audit entry could not be saved. Please notify an administrator.'
        : 'Applicant migrated successfully.';

      res.status(activationPending ? 202 : 200); return await sendJsonAfterPersistence(res, {
        success: true,
        feeActivationPending: activationPending,
        message: msg,
        auditWarning: !auditLogged,
        student: studentRecord,
        application: app,
      });
    } catch {
      res.status(500); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Student migration could not be completed. Please try again or contact support.',
      });
    }
  }
);

apiRouter.post(
  '/admissions/:appId/retry-fee-activation',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!isFeeManagementEnabled()) {
      return res.status(503).json({
        success: false,
        message: 'The new fee management system is not enabled.',
      });
    }
    const appId = String(req.params.appId || '');
    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId);
    if (!app) {
      return res.status(404).json({ success: false, message: 'Application not found.' });
    }
    if (app.status !== 'ACCEPTED' || !app.feeActivationRequiredAt) {
      return res.status(409).json({
        success: false,
        message: 'This application is not marked for new fee activation.',
      });
    }

    const student = (state.students || []).find((s: any) => s.userId === app.userId);
    if (!student || student.programmeId !== app.programmeId) {
      return res.status(409).json({
        success: false,
        message: 'The accepted application does not have a matching student record.',
      });
    }

    const succeeded = await attemptAdmissionFeeActivation(app, student, req.user!.id, clientIp(req));
    if (!succeeded) {
      return res.status(503).json({
        success: false,
        message: 'Fee activation is still pending. Check the fee database and retry later.',
      });
    }
    return res.json({
      success: true,
      feeActivationPending: false,
      message: 'Admission fee obligations activated successfully.',
      applicationId: app.id,
      studentId: student.id,
    });
  }
);

// ==================== STUDENTS ====================
// Static /students/me* routes MUST come before /students/:studentId

apiRouter.get('/students/me', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === user.id);
  if (!student) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student profile not found.' });
  }

  const gradSync = reassessAndSyncNdGraduation(state, student.id, {
    actor: `${user.fullName} (${user.role})`,
    trigger: 'STUDENT_ME_LOAD',
  });
  let feeSummary:any;
  let acceptanceAmount:number;
  if(db.getDatabaseAdapter()==='mysql'){
    try{
      const obligations=await getStudentFeesPg(String(student.id)) as any[];
      const compulsory=obligations.filter((row:any)=>String(row.fee_category_snapshot)==='COMPULSORY'&&Number(row.balance)>0);
      if(obligations.some((row:any)=>!Number.isFinite(Number(row.balance))))throw new Error('Invalid relational fee balance.');
      const acceptance=obligations.find((row:any)=>String(row.fee_code||'')==='ACCEPTANCE_FEE');
      const acceptanceFeePaid=Boolean(acceptance&&Number(acceptance.balance)<=0);
      acceptanceAmount=acceptance?Number(acceptance.amount_due):0;
      const totalOutstandingCompulsory=compulsory.reduce((sum:number,row:any)=>sum+Number(row.balance),0);
      feeSummary={
        acceptanceFeePaid,
        idCardEligible:acceptanceFeePaid&&totalOutstandingCompulsory<=0,
        totalOutstandingCompulsory,
        outstandingCompulsoryItems:compulsory.map((row:any)=>({id:String(row.id),title:String(row.fee_name_snapshot),balance:Number(row.balance)})),
      };
    }catch(error){
      console.error('[EDOCASTI] Relational student profile fee gate failed:',error instanceof Error?error.message:'Unknown error');
      res.status(503); return await sendJsonAfterPersistence(res, {success:false,code:'RELATIONAL_FEE_GATE_UNAVAILABLE',message:'Student financial eligibility cannot be verified right now.'});
    }
    if(gradSync.changed)db.saveState();
  }else{
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (gradSync.changed || rec.changed) db.saveState();
    feeSummary=buildStudentFeeSummary(state, student);
    acceptanceAmount=student.acceptanceFeeAmount||resolveAcceptanceFeeAmount(state,student);
  }

  const prog = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  const dept = (state.departments || []).find((d: any) => d.id === student.departmentId);
  const app = (state.applications || []).find((a: any) => a.userId === user.id);

  return await sendJsonAfterPersistence(res, {
    success: true,
    student: {
      ...student,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      photoUrl: student.photoUrl || user.photoUrl || app?.photoUrl || '',
      programmeName: prog ? prog.name : null,
      departmentName: dept ? dept.name : null,
      graduationStatus:
        gradSync.eligibility.currentStage === 'GRADUATED' ? 'GRADUATED' : 'NOT_GRADUATED',
      acceptanceFeePaid: feeSummary.acceptanceFeePaid,
      acceptanceFeeAmount: acceptanceAmount,
      idCardEligible: feeSummary.idCardEligible,
      totalOutstandingCompulsory: feeSummary.totalOutstandingCompulsory,
      outstandingCompulsoryItems: feeSummary.outstandingCompulsoryItems.map((item:any) => ({
        id: item.id,
        title: item.title,
        balance: item.balance ?? item.balanceRemaining,
      })),
    },
  });
});

apiRouter.get('/students/me/id-card', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found.' });
  }

  let totalOutstandingCompulsory:number;
  let outstandingCompulsoryItems:Array<{id:string;title:string;balance:number}>;
  let acceptanceFeePaid:boolean;
  let acceptanceAmount:number;
  let idCardFeeSettled:boolean;
  if(db.getDatabaseAdapter()==='mysql'){
    try{
      const obligations=await getStudentFeesPg(String(student.id)) as any[];
      const items=obligations.map((row:any)=>({id:String(row.id),title:String(row.fee_name_snapshot),balance:Number(row.balance),category:String(row.fee_category_snapshot),feeCode:String(row.fee_code||'')}));
      if(items.some(item=>!Number.isFinite(item.balance)))throw new Error('Invalid relational fee balance.');
      const acceptance=items.find(item=>item.feeCode==='ACCEPTANCE_FEE');
      acceptanceFeePaid=Boolean(acceptance&&acceptance.balance<=0);
      acceptanceAmount=acceptance?Number(obligations.find((row:any)=>String(row.id)===acceptance.id)?.amount_due||0):0;
      const idCardItem=items.find(item=>item.feeCode==='STUDENT_ID_CARD');
      idCardFeeSettled=Boolean(idCardItem&&idCardItem.balance<=0);
      const outstanding=items.filter(item=>item.category==='COMPULSORY'&&item.balance>0);
      totalOutstandingCompulsory=outstanding.reduce((sum,item)=>sum+item.balance,0);
      outstandingCompulsoryItems=outstanding.map(({id,title,balance})=>({id,title,balance}));
    }catch(error){
      console.error('[EDOCASTI] Relational ID-card eligibility check failed:',error instanceof Error?error.message:'Unknown error');
      return res.status(503).json({success:false,code:'RELATIONAL_FEE_GATE_UNAVAILABLE',message:'Student ID Card eligibility cannot be verified right now. No access has been granted.'});
    }
  }else{
    const relationalObligations = db.withSqliteDatabase((database) =>
      listSqliteStudentFeeObligations(database, String(student.id))
    );

    const obligationsById = new Map<string, any>();

    for (const obligation of state.studentFeeObligations || []) {
      if (obligation && obligation.id) {
        obligationsById.set(String(obligation.id), obligation);
      }
    }

    for (const obligation of relationalObligations) {
      obligationsById.set(String(obligation.id), obligation);
    }

    const summaryState = {
      ...state,
      studentFeeObligations: Array.from(obligationsById.values()),
    };

    const feeSummary=buildStudentFeeSummary(summaryState,student);
    totalOutstandingCompulsory=feeSummary.totalOutstandingCompulsory;
    outstandingCompulsoryItems=feeSummary.outstandingCompulsoryItems.map(i=>({id:i.id,title:i.title,balance:i.balanceRemaining}));
    acceptanceFeePaid=feeSummary.acceptanceFeePaid;
    acceptanceAmount=student.acceptanceFeeAmount||resolveAcceptanceFeeAmount(state,student);

    const idCardItem=feeSummary.items.find(i=>i.feeCode==='STUDENT_ID_CARD');
    idCardFeeSettled=Boolean(idCardItem&&idCardItem.balanceRemaining<=0);
  }
  if (totalOutstandingCompulsory > 0 || !acceptanceFeePaid || !idCardFeeSettled) {
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: 'ID_CARD_ACCESS_DENIED',
      resource: 'STUDENT_ID_CARD',
      details: {
        studentId: student.id,
        totalOutstandingCompulsory,
        acceptanceFeePaid,
        idCardFeeSettled,
        unpaidItems: outstandingCompulsoryItems,
      },
      ipAddress: clientIp(req),
    });
    return res.status(403).json({
      success: false,
      code: !idCardFeeSettled ? 'ID_CARD_FEE_REQUIRED' : 'COMPULSORY_FEES_REQUIRED',
      acceptanceFeeAmount: acceptanceAmount,
      totalOutstandingCompulsory,
      outstandingCompulsoryItems,
      message:
        (!idCardFeeSettled ? 'Your Student ID Card is locked until the Student ID Card Fee is paid in full or fully waived.' : 'Your Student ID Card is locked until all compulsory school and departmental fees are paid in full.'),
    });
  }

  const prog = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  const dept = (state.departments || []).find((d: any) => d.id === student.departmentId);
  const app = (state.applications || []).find((a: any) => a.userId === user.id);

  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: 'ID_CARD_ACCESSED',
    resource: 'STUDENT_ID_CARD',
    details: { studentId: student.id, matricNumber: student.matricNumber },
    ipAddress: clientIp(req),
  });

  const configuredRegistrarId = String(state.settings?.studentIdCardRegistrarUserId || '');
  const configuredRectorId = String(state.settings?.studentIdCardRectorUserId || '');
  const registrarUser = configuredRegistrarId
    ? (state.users || []).find((u: any) => u.id === configuredRegistrarId && u.role === 'REGISTRAR' && u.isActive !== false && u.active !== false && !u.isLocked)
    : (state.users || []).find((u: any) => u.role === 'REGISTRAR' && u.isActive !== false && u.active !== false && !u.isLocked);
  const rectorUser = configuredRectorId
    ? (state.users || []).find((u: any) => u.id === configuredRectorId && u.role === 'RECTOR' && u.isActive !== false && u.active !== false && !u.isLocked)
    : (state.users || []).find((u: any) => u.role === 'RECTOR' && u.isActive !== false && u.active !== false && !u.isLocked);
  const registrarDisplayName = String(registrarUser?.fullName || '');
  const rectorDisplayName = String(rectorUser?.fullName || '');
  const brandingSnapshotKey = [String(student.id), String(student.matricNumber || '')].join('|');
  const brandingSnapshots = Array.isArray(state.documentBrandingSnapshots)
    ? state.documentBrandingSnapshots
    : [];
  let brandingSnapshot = brandingSnapshots.find((item: any) =>
    item &&
    item.docType === 'STUDENT_ID' &&
    item.snapshotKey === brandingSnapshotKey
  ) || null;

  if (!brandingSnapshot && String(req.query.issue || '').toLowerCase() === 'true') {
    const brandingSettings = state.settings || {};
    brandingSnapshot = {
      id: crypto.randomUUID(),
      docType: 'STUDENT_ID',
      snapshotKey: brandingSnapshotKey,
      studentId: String(student.id),
      matricNumber: String(student.matricNumber || ''),
      registrarDisplayName,
      rectorDisplayName,
      registrarUserId: String(registrarUser?.id || ''),
      rectorUserId: String(rectorUser?.id || ''),
      registrarTitle: String(registrarUser?.designation || ''),
      rectorTitle: String(rectorUser?.designation || ''),
      registrarSignatureUrl: String(registrarUser?.signatureUrl || ''),
      rectorSignatureUrl: String(rectorUser?.signatureUrl || ''),
      schoolStampUrl: String(brandingSettings.studentIdCardSchoolStampUrl || ''),
      documentCmsSnapshot: snapshotDocumentCmsSettings(brandingSettings),
      template: String(brandingSettings.studentIdCardTemplate || ''),
      footer: String(brandingSettings.studentIdCardFooter || ''),
      issuedAt: utcNowIso(),
    };

    state.documentBrandingSnapshots = [...brandingSnapshots, brandingSnapshot];
    db.saveState();
  }

  return res.json({
    success: true,
    student: {
      ...student,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      photoUrl: student.photoUrl || user.photoUrl || app?.photoUrl || '',
      programmeName: prog ? prog.name : null,
      departmentName: dept ? dept.name : null,
      acceptanceFeePaid,
      acceptanceFeeAmount: acceptanceAmount,
      idCardEligible: true,
      registrarDisplayName,
      rectorDisplayName,
      brandingSnapshot,
      totalOutstandingCompulsory,
      outstandingCompulsoryItems,
    },
  });
});

apiRouter.get('/students/me/documents', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === req.user!.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found.' });
  }
  const app = (state.applications || []).find((a: any) => a.userId === req.user!.id);
  const docs = Array.isArray(student.postAdmissionDocuments)
    ? student.postAdmissionDocuments
    : Array.isArray(app?.uploadedDocuments)
    ? app.uploadedDocuments
    : [];
  return res.json({ success: true, documents: docs });
});

apiRouter.post('/students/me/documents', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === req.user!.id);
  if (!student) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student profile not found.' });
  }
  const result = handleDocumentUploadPayload(state, req.body || {}, req.user!.id);
  if (result.status !== 201) {
    res.status(result.status); return await sendJsonAfterPersistence(res, result.payload);
  }
  if (!Array.isArray(student.postAdmissionDocuments)) {
    const app = (state.applications || []).find((a: any) => a.userId === req.user!.id);
    student.postAdmissionDocuments = Array.isArray(app?.uploadedDocuments) ? [...app.uploadedDocuments] : [];
  }
  const doc = result.payload.document;
  const existingIdx = student.postAdmissionDocuments.findIndex(
    (d: any) => (doc.configKey && d.configKey === doc.configKey) || d.label === doc.label
  );
  if (existingIdx !== -1) {
    student.postAdmissionDocuments[existingIdx] = doc;
  } else {
    student.postAdmissionDocuments.push(doc);
  }
  db.saveState();
  res.status(201); return await sendJsonAfterPersistence(res, { success: true, document: doc, documents: student.postAdmissionDocuments });
});

apiRouter.get(
  '/students',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'REGISTRAR', 'BURSAR', 'LECTURER', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const deptId = req.query.departmentId as string | undefined;
    const progId = req.query.programmeId as string | undefined;
    const level = req.query.level as string | undefined;
    const search = req.query.search as string | undefined;

    const state = db.getState();
    const syncOutcome = reassessAllNdStudentsGraduation(state, {
      actor: `${req.user!.fullName} (${req.user!.role})`,
      trigger: 'STUDENTS_ROSTER_LOAD',
    });
    if (syncOutcome.changed) {
      db.saveState();
    }
    let students = (state.students || []).map((std: any) => {
      const usr = (state.users || []).find((u: any) => u.id === std.userId);
      const app = (state.applications || []).find((a: any) => a.userId === std.userId);
      const prog = (state.programmes || []).find((p: any) => p.id === std.programmeId);
      const dept = (state.departments || []).find((d: any) => d.id === std.departmentId);
      return {
        ...std,
        schoolId: std.schoolId || dept?.schoolId || prog?.schoolId || '',
        fullName: usr ? usr.fullName || 'Unknown Student' : 'Unknown Student',
        email: usr ? usr.email || '' : '',
        phone: usr ? usr.phone || '' : '',
        photoUrl: std.photoUrl || usr?.photoUrl || app?.photoUrl || '',
        programmeName: prog ? prog.name || '' : '',
        departmentName: dept ? dept.name || '' : '',
        graduationStatus:
          std.progressionStage === 'GRADUATED' ||
          std.progressionStatus === 'GRADUATED' ||
          std.academicStatus === 'Graduated'
            ? 'GRADUATED'
            : 'NOT_GRADUATED',
        acceptanceFeePaid: hasStudentPaidAcceptanceFee(state, std),
        acceptanceFeeAmount: std.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, std),
      };
    });

    if (deptId) students = students.filter((s: any) => s.departmentId === deptId);
    if (progId) students = students.filter((s: any) => s.programmeId === progId);
    if (level) students = students.filter((s: any) => s.level === level);
    if (search) {
      const q = String(search).toLowerCase();
      students = students.filter(
        (s: any) =>
          String(s.fullName || '').toLowerCase().includes(q) ||
          String(s.matricNumber || '').toLowerCase().includes(q)
      );
    }

    const role = req.user!.role;
    if (role === 'DEAN') {
      students = students.filter((s: any) =>
        canDeanAccessSchoolRecord(state, req.user, s.schoolId, s.departmentId)
      );
    }
    if (role === 'HOD') {
      const actorDept = req.user!.departmentId;
      students = actorDept ? students.filter((s: any) => s.departmentId === actorDept) : [];
    }
    if (role === 'LECTURER') {
      const assignedCourseIds = new Set(
        (state.courses || []).filter((c: any) => c.lecturerId === req.user!.id).map((c: any) => c.id)
      );
      const enrolledStudentIds = new Set(
        (state.registrations || [])
          .filter(
            (r: any) =>
              (r.status === 'APPROVED_BY_HOD' || r.status === 'SUBMITTED') &&
              (r.courseIds || []).some((cid: string) => assignedCourseIds.has(cid))
          )
          .map((r: any) => r.studentId)
      );
      students = students.filter((s: any) => enrolledStudentIds.has(s.id));
    }

    if (role === 'EXAM_OFFICER') {
      const actorDept = req.user!.departmentId;
      students = actorDept ? students.filter((s: any) => s.departmentId === actorDept) : [];
    }

    if (['HOD', 'EXAM_OFFICER', 'LECTURER', 'BURSAR'].includes(role)) {
      students = students.map((s: any) => ({
        ...s,
        email: '',
        phone: '',
        photoUrl: '',
        gender: '',
        dob: '',
        emergencyContact: '',
        nextOfKin: '',
      }));
    }

    return await sendJsonAfterPersistence(res, { success: true, students });
  }
);

apiRouter.post(
  '/students',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { fullName, email, programmeId } = body;
    if (!fullName || !email || !programmeId) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Full name, email, and programme are required.',
      });
    }

    const state = db.getState();
    const cleanEmail = String(email).toLowerCase().trim();
    let user = (state.users || []).find((u: any) => String(u.email || '').toLowerCase() === cleanEmail);
    const nowMs = Date.now();
    if (!user) {
      user = {
        id: `usr-std-${nowMs}`,
        email: cleanEmail,
        passwordHash: hashPassword(String(body.password || 'Password123!')),
        fullName: String(fullName).trim(),
        role: 'STUDENT',
        phone: body.phone || '',
        photoUrl: body.photoUrl || '',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: utcNowIso(),
      };
      if (!Array.isArray(state.users)) state.users = [];
      state.users.push(user);
    } else {
      user.role = 'STUDENT';
      if (body.photoUrl) user.photoUrl = body.photoUrl;
    }

    const prog = (state.programmes || []).find((p: any) => p.id === programmeId);
    const dept = (state.departments || []).find((d: any) => d.id === prog?.departmentId);
    const qual = prog?.qualification || 'ND';
    const currentSession = state.settings?.currentSession || requireSetting(state, 'currentSession', 'Academic Session');
    const matric = `EDOCASTI/${qual}/${currentSession.slice(0, 4)}/${String((state.students || []).length + 101).padStart(4, '0')}`;

    const student = {
      id: `std-${nowMs}`,
      matricNumber: matric,
      userId: user.id,
      photoUrl: body.photoUrl || user.photoUrl || '',
      programmeId,
      departmentId: dept ? dept.id : 'dept-agric',
      level: body.level || `${qual} I`,
      sessionAdmitted: currentSession,
      academicStatus: 'Good Standing',
      progressionStage: 'ND_I',
      progressionStatus: 'ACTIVE',
      extensionYear: 0,
      gender: body.gender || 'Male',
      dob: body.dob || '2004-01-01',
      emergencyContact: body.phone || '',
      nextOfKin: 'Parent/Guardian',
      cgpa: 0,
      totalCreditsEarned: 0,
    };
    if (!Array.isArray(state.students)) state.students = [];
    state.students.push(student);
    db.saveState();
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, student });
  }
);

apiRouter.put(
  '/students/:studentId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const studentId = String(req.params.studentId || '');
    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === studentId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }

    const body = req.body || {};
    if (body.matricNumber !== undefined && body.matricNumber !== null) {
      student.matricNumber = String(body.matricNumber).trim();
    }
    if (body.level !== undefined && body.level !== null) student.level = body.level;
    if (body.academicStatus !== undefined && body.academicStatus !== null) {
      student.academicStatus = body.academicStatus;
    }
    if (body.cgpa !== undefined && body.cgpa !== null) student.cgpa = Number(body.cgpa);
    if (body.totalCreditsEarned !== undefined && body.totalCreditsEarned !== null) {
      student.totalCreditsEarned = Number(body.totalCreditsEarned);
    }
    if (body.emergencyContact !== undefined && body.emergencyContact !== null) {
      student.emergencyContact = body.emergencyContact;
    }
    if (body.nextOfKin !== undefined && body.nextOfKin !== null) student.nextOfKin = body.nextOfKin;
    if (body.photoUrl !== undefined && body.photoUrl !== null) student.photoUrl = body.photoUrl;
    if (body.programmeId !== undefined && body.programmeId !== null) student.programmeId = body.programmeId;
    if (body.departmentId !== undefined && body.departmentId !== null) student.departmentId = body.departmentId;

    const usr = (state.users || []).find((u: any) => u.id === student.userId);
    if (usr) {
      if (body.fullName !== undefined && body.fullName !== null) usr.fullName = String(body.fullName).trim();
      if (body.phone !== undefined && body.phone !== null) usr.phone = body.phone;
      if (body.photoUrl !== undefined && body.photoUrl !== null) usr.photoUrl = body.photoUrl;
    }

    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, student });
  }
);

apiRouter.delete(
  '/students/:studentId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const studentId = String(req.params.studentId || '');
    const students = db.getState().students || [];
    const idx = students.findIndex((s: any) => s.id === studentId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }
    students.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Student record deleted.' });
  }
);

// ==================== COURSE REGISTRATION ====================

function hodCanAccessReg(state: Record<string, any>, actor: Record<string, any>, reg: Record<string, any>): boolean {
  const deptId = actor.departmentId;
  if (!deptId) return false;
  const regStudent = (state.students || []).find((s: any) => s.id === reg.studentId);
  const allowedCourseIds = new Set(
    (state.courses || []).filter((c: any) => c.departmentId === deptId).map((c: any) => c.id)
  );
  return Boolean(
    (regStudent && regStudent.departmentId === deptId) ||
      (reg.courseIds || []).every((cid: string) => allowedCourseIds.has(cid))
  );
}

apiRouter.get(
  '/registrations',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'HOD', 'LECTURER', 'REGISTRAR'),
  (req: AuthenticatedRequest, res: Response) => {
    const session = req.query.session as string | undefined;
    const semester = req.query.semester as string | undefined;
    const studentId = req.query.studentId as string | undefined;
    const state = db.getState();
    let regs = state.registrations || [];
    const actor = req.user!;
    const role = actor.role;

    if (role === 'DEAN') {
      regs = regs.filter((r: any) => {
        const regStudent = (state.students || []).find((s: any) => s.id === r.studentId);
        return regStudent && canDeanAccessSchoolRecord(state, actor, regStudent.schoolId, regStudent.departmentId);
      });
    }

    if (role === 'HOD') {
      const deptId = actor.departmentId;
      const deptCourseIds = new Set(
        (state.courses || []).filter((c: any) => c.departmentId === deptId).map((c: any) => c.id)
      );
      if (deptId) {
        regs = regs.filter((r: any) => {
          const regStudent = (state.students || []).find((s: any) => s.id === r.studentId);
          return (
            (regStudent && regStudent.departmentId === deptId) ||
            (r.courseIds || []).every((cid: string) => deptCourseIds.has(cid))
          );
        });
      } else {
        regs = [];
      }
    }

    if (role === 'LECTURER') {
      const assignedCourseIds = new Set(
        (state.courses || []).filter((c: any) => c.lecturerId === actor.id).map((c: any) => c.id)
      );
      regs = regs
        .filter(
          (r: any) =>
            r.status === 'APPROVED_BY_HOD' &&
            (r.courseIds || []).some((cid: string) => assignedCourseIds.has(cid))
        )
        .map((r: any) => ({
          ...r,
          courseIds: (r.courseIds || []).filter((cid: string) => assignedCourseIds.has(cid)),
        }));
    }

    if (session) regs = regs.filter((r: any) => r.session === session);
    if (semester) regs = regs.filter((r: any) => r.semester === semester);
    if (studentId) regs = regs.filter((r: any) => r.studentId === studentId);

    const enriched = regs.map((reg: any) => {
      const student = (state.students || []).find((s: any) => s.id === reg.studentId);
      const usr = student ? (state.users || []).find((u: any) => u.id === student.userId) : null;
      const courses = (reg.courseIds || [])
        .map((cid: string) => (state.courses || []).find((item: any) => item.id === cid))
        .filter(Boolean)
        .map((c: any) => ({
          id: c.id,
          code: c.code,
          title: c.title,
          creditUnits: c.creditUnits,
          level: c.level,
          semester: c.semester,
          lecturerName: c.lecturerName,
        }));
      const prog = student ? (state.programmes || []).find((p: any) => p.id === student.programmeId) : null;
      const dept = student ? (state.departments || []).find((d: any) => d.id === student.departmentId) : null;
      return {
        ...reg,
        studentName: usr ? usr.fullName || 'Unknown Student' : 'Unknown Student',
        matricNumber: student ? student.matricNumber || '' : '',
        programmeName: prog ? prog.name || '' : '',
        departmentName: dept ? dept.name || '' : '',
        courses,
      };
    });
    return res.json({ success: true, registrations: enriched });
  }
);

apiRouter.get(
  '/registrations/course-report',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD', 'REGISTRAR'),
  (req: AuthenticatedRequest, res: Response) => {
    const courseId = String(req.query.courseId || '').trim();
    const state = db.getState();
    const course = (state.courses || []).find((c: any) => c.id === courseId);
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const actor = req.user!;
    if (actor.role === 'HOD' && course.departmentId !== actor.departmentId) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, course.schoolId, course.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }

    const activeSession = String(req.query.session || state.settings?.currentSession || requireSetting(state, 'currentSession', 'Academic Session')).trim();
    const activeSemester = String(req.query.semester || course.semester || state.settings?.currentSemester || requireSetting(state, 'currentSemester', 'Current Semester')).trim();

    const cohortStudents = (state.students || []).filter(
      (s: any) =>
        s.programmeId === course.programmeId &&
        String(s.level || '').trim() === String(course.level || '').trim() &&
        s.progressionStatus !== 'GRADUATED' &&
        s.progressionStage !== 'GRADUATED'
    );

    const regMap = new Map<string, any>();
    for (const reg of state.registrations || []) {
      if (
        reg.session === activeSession &&
        reg.semester === activeSemester &&
        Array.isArray(reg.courseIds) &&
        reg.courseIds.includes(courseId) &&
        reg.status !== 'REJECTED'
      ) {
        regMap.set(reg.studentId, reg);
      }
    }

    const registeredStudents: any[] = [];
    const notRegisteredStudents: any[] = [];
    for (const s of cohortStudents) {
      const u = (state.users || []).find((usr: any) => usr.id === s.userId);
      const reg = regMap.get(s.id);
      const summary = {
        id: s.id,
        matricNumber: s.matricNumber,
        fullName: u?.fullName || 'Student',
        level: s.level,
        status: reg ? 'REGISTERED' : 'NOT-REGISTERED',
        registrationStatus: reg?.status || null,
        submittedAt: reg?.createdAt || null,
      };
      if (reg) registeredStudents.push(summary);
      else notRegisteredStudents.push(summary);
    }

    return res.json({
      success: true,
      course,
      session: activeSession,
      semester: activeSemester,
      registeredStudents,
      notRegisteredStudents,
    });
  }
);

apiRouter.get('/registrations/my-registration', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === req.user!.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student record not found.' });
  }

  const qSem = String(req.query.semester || '').trim();
  const qSession = String(req.query.session || '').trim();
  const targetSemester = qSem || state.settings?.currentSemester || requireSetting(state, 'currentSemester', 'Current Semester');
  const activeLevel = String(student.level || '').trim();
  const activeSession = qSession || String(student.progressionSession || state.settings?.currentSession || '').trim();
  const studentRegs = (state.registrations || []).filter(
    (r: any) =>
      r.studentId === student.id &&
      r.session === activeSession &&
      String(r.level || '').trim() === activeLevel
  );
  const reg = studentRegs.find((r: any) => r.semester === targetSemester) || null;
  return res.json({
    success: true,
    registration: reg,
    registrations: studentRegs,
    activeLevel,
    activeSession,
    activeSemester: state.settings?.currentSemester || requireSetting(state, 'currentSemester', 'Current Semester'),
    registrationDeadline: state.settings?.registrationDeadline || '',
  });
});

apiRouter.post('/registrations/register', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === req.user!.id);
  if (!student) {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Only active students can register courses.',
    });
  }
  // Acceptance-fee eligibility is enforced server-side; frontend checks are not trusted.
  try {
    let acceptanceFeePaid = false;

    if (db.getDatabaseAdapter() === 'mysql') {
      const obligations = await getStudentFeesPg(String(student.id)) as any[];

      acceptanceFeePaid = evaluateMysqlAcceptanceFeeEligibility(
        obligations,
        String(student.id)
      );
    } else {
      acceptanceFeePaid = hasStudentPaidAcceptanceFee(state, student);
    }

    if (!acceptanceFeePaid) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'ACCEPTANCE_FEE_REQUIRED',
        message: 'Pay your admission acceptance fee before registering courses.',
      });
    }
  } catch (error) {
    console.error(
      '[EDOCASTI] Course-registration acceptance-fee verification failed:',
      error instanceof Error ? error.message : 'Unknown error'
    );

    res.status(503); return await sendJsonAfterPersistence(res, {
      success: false,
      code: 'ACCEPTANCE_FEE_STATUS_UNAVAILABLE',
      message: 'Acceptance-fee status cannot be verified right now. Please try again later.',
    });
  }

  if (student.progressionStatus === 'GRADUATED' || student.progressionStage === 'GRADUATED' || student.academicStatus === 'Graduated') {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Graduated students cannot register for new courses.',
    });
  }

  const settings = state.settings || {};
  const deadline = String(settings.registrationDeadline || '').trim();
  if (deadline) {
    const todayStr = new Date().toISOString().slice(0, 10);
    if (todayStr > deadline) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'REGISTRATION_CLOSED',
        message: 'Registration Closed',
      });
    }
  }

  const body = req.body || {};
  const courseIds = body.courseIds;
  const activeSemester = settings.currentSemester || requireSetting(state, 'currentSemester', 'Current Semester');
  if (body.semester && String(body.semester).trim() !== activeSemester) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: `Course registration is locked to the institution's single active semester: ${activeSemester}.`,
    });
  }
  const targetSemester = activeSemester;

  if (!Array.isArray(courseIds) || courseIds.length === 0) {
    res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Must select at least one course.' });
  }

  const uniqueIds = Array.from(new Set(courseIds.map((cid) => String(cid))));
  const courses = (state.courses || []).filter((c: any) => uniqueIds.includes(c.id));
  if (courses.length !== uniqueIds.length) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'One or more selected courses are invalid.',
    });
  }

  const unpublishedCourse = courses.find((c: any) => c.isPublished === false);
  if (unpublishedCourse) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: `Course ${unpublishedCourse.code} is not currently published for registration.`,
    });
  }

  const wrongProg = courses.find((c: any) => c.programmeId && c.programmeId !== student.programmeId);
  if (wrongProg && !body.crossProgrammeOverride) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: `Course ${wrongProg.code} does not belong to your programme.`,
    });
  }

  const wrongSem = courses.find((c: any) => c.semester !== targetSemester);
  if (wrongSem) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: `Course ${wrongSem.code} belongs to ${wrongSem.semester}, not ${targetSemester}.`,
    });
  }

  const isExtensionStudent =
    String(student.level || '').includes('Ext') ||
    student.progressionStatus === 'EXTENSION';
  if (!isExtensionStudent) {
    const wrongLevel = courses.find(
      (c: any) => c.level && String(c.level).trim() !== String(student.level || '').trim()
    );
    if (wrongLevel) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `Course ${wrongLevel.code} (${wrongLevel.level}) does not match your current academic level (${student.level}).`,
      });
    }
  }

  const totalCredits = courses.reduce((sum: number, c: any) => sum + Number.parseInt(String(c.creditUnits || 0), 10), 0);
  const currentSession = String(settings.currentSession || student.progressionSession || requireSetting(state, 'currentSession', 'Academic Session')).trim();
  const activeLevel = String(student.level || '').trim();
  if (!Array.isArray(state.registrations)) state.registrations = [];
  const regs = state.registrations;
  const existing = regs.find(
    (r: any) =>
      r.studentId === student.id &&
      r.session === currentSession &&
      String(r.level || '').trim() === activeLevel &&
      r.semester === targetSemester
  );
  if (existing && existing.status !== 'REJECTED') {
    res.status(409); return await sendJsonAfterPersistence(res, {
      success: false,
      message: `Your ${activeLevel} ${targetSemester} course registration has already been submitted. It cannot be changed unless rejected by your HOD.`,
      registration: existing,
    });
  }

  const actor = req.user!;
  const now = utcNowIso();
  const prevHistory = Array.isArray(existing?.statusHistory) ? existing.statusHistory : [];
  const regData = {
    id: existing ? existing.id : `reg-${Date.now()}`,
    studentId: student.id,
    session: currentSession,
    semester: targetSemester,
    level: activeLevel,
    courseIds: uniqueIds,
    totalCredits,
    status: 'SUBMITTED',
    statusHistory: [
      ...prevHistory,
      {
        status: 'SUBMITTED',
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        comment: existing ? 'Resubmitted after rejection.' : 'Submitted for HOD review.',
        timestamp: now,
      },
    ],
    createdAt: existing?.createdAt || now,
  };
  if (existing) {
    const idx = regs.findIndex((r: any) => r.id === existing.id);
    regs[idx] = regData;
  } else {
    regs.push(regData);
  }

  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'COURSE_REGISTRATION_SUBMITTED',
    resource: 'REGISTRATION',
    details: { level: activeLevel, session: currentSession, semester: targetSemester, totalCredits, coursesCount: uniqueIds.length },
    ipAddress: clientIp(req),
  });
  return await sendJsonAfterPersistence(res, { success: true, registration: regData });
});

apiRouter.post(
  '/registrations/approve-bulk',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { registrationIds: regIds, session, semester } = body;
    if (!Array.isArray(regIds) && !session && !semester) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Provide registrationIds or a session/semester filter.',
      });
    }

    const state = db.getState();
    const selectedIds = Array.isArray(regIds) ? new Set(regIds) : null;
    const now = utcNowIso();
    let approvedCount = 0;
    const actor = req.user!;
    const isHod = actor.role === 'HOD';

    for (const reg of state.registrations || []) {
      const selected =
        selectedIds !== null
          ? selectedIds.has(reg.id)
          : (!session || reg.session === session) && (!semester || reg.semester === semester);
      const withinDept = !isHod || hodCanAccessReg(state, actor, reg);
      if (selected && withinDept && reg.status === 'SUBMITTED') {
        reg.status = 'APPROVED_BY_HOD';
        reg.approvedAt = now;
        reg.approvedBy = `${actor.fullName} (${actor.role})`;
        approvedCount += 1;
      }
    }

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'COURSE_REGISTRATIONS_BULK_APPROVED',
      resource: 'REGISTRATION',
      details: {
        approvedCount,
        registrationIds: Array.isArray(regIds) ? regIds : null,
        session,
        semester,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, approvedCount });
  }
);

apiRouter.patch(
  '/registrations/:regId/approve',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const regId = String(req.params.regId || '');
    const state = db.getState();
    const reg = (state.registrations || []).find((r: any) => r.id === regId);
    if (!reg) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Registration not found.' });
    }

    const actor = req.user!;
    if (actor.role === 'HOD' && !hodCanAccessReg(state, actor, reg)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only approve registrations for your department.',
      });
    }
    if (reg.status === 'APPROVED_BY_HOD') {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'This registration has already been approved.',
      });
    }
    if (reg.status !== 'SUBMITTED') {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only submitted registrations can be approved.',
      });
    }

    reg.status = 'APPROVED_BY_HOD';
    reg.approvedAt = utcNowIso();
    reg.approvedBy = `${actor.fullName} (${actor.role})`;
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'COURSE_REGISTRATION_APPROVED',
      resource: 'REGISTRATION',
      details: { registrationId: regId, approvedBy: reg.approvedBy },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, registration: reg });
  }
);

apiRouter.patch(
  '/registrations/:regId/reject',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const regId = String(req.params.regId || '');
    const state = db.getState();
    const reg = (state.registrations || []).find((r: any) => r.id === regId);
    if (!reg) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Registration not found.' });
    }
    const actor = req.user!;
    if (actor.role === 'HOD' && !hodCanAccessReg(state, actor, reg)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only reject registrations for your department.',
      });
    }
    if (reg.status === 'REJECTED') {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'This course registration has already been rejected.',
      });
    }
    if (reg.status !== 'SUBMITTED') {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only submitted registrations can be rejected.',
      });
    }

    const body = req.body || {};
    const rawComment = typeof body.comment === 'string' ? body.comment : typeof body.reason === 'string' ? body.reason : '';
    const comment = rawComment.trim();
    if (comment.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A clear rejection comment is required when rejecting a course registration.',
      });
    }

    const now = utcNowIso();
    reg.status = 'REJECTED';
    reg.rejectionComment = comment;
    reg.rejectedBy = `${actor.fullName} (${actor.role})`;
    reg.rejectedAt = now;
    reg.notificationStatus = 'PORTAL_STATUS_RECORDED';
    delete reg.approvedAt;
    delete reg.approvedBy;
    if (!Array.isArray(reg.statusHistory)) {
      reg.statusHistory = [];
    }
    reg.statusHistory.push({
      status: 'REJECTED',
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment,
      timestamp: now,
    });

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'COURSE_REGISTRATION_REJECTED',
      resource: 'REGISTRATION',
      details: {
        registrationId: regId,
        studentId: reg.studentId,
        rejectedBy: reg.rejectedBy,
        comment,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, registration: reg });
  }
);

apiRouter.put(
  '/registrations/:regId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const regId = String(req.params.regId || '');
    const state = db.getState();
    const reg = (state.registrations || []).find((r: any) => r.id === regId);
    if (!reg) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Registration not found.' });
    }
    const actor = req.user!;
    if (actor.role === 'HOD' && !hodCanAccessReg(state, actor, reg)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only edit registrations for your department.',
      });
    }
    if (reg.status === 'APPROVED_BY_HOD') {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Approved registrations are locked against changes.',
      });
    }

    const body = req.body || {};
    if ('courseIds' in body) {
      const cids = body.courseIds;
      if (!Array.isArray(cids) || cids.length === 0) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'At least one course must be selected.',
        });
      }
      const courses = (state.courses || []).filter((c: any) => cids.includes(c.id));
      if (courses.length !== new Set(cids).size) {
        res.status(400); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'One or more selected courses are invalid.',
        });
      }
      reg.courseIds = cids;
      reg.totalCredits = courses.reduce(
        (sum: number, c: any) => sum + Number.parseInt(String(c.creditUnits || 0), 10),
        0
      );
    }
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, registration: reg });
  }
);

apiRouter.delete(
  '/registrations/:regId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const regId = String(req.params.regId || '');
    const regs = db.getState().registrations || [];
    const idx = regs.findIndex((r: any) => r.id === regId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Registration not found.' });
    }
    regs.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Registration deleted.' });
  }
);

// ==================== RESULTS & EXAMINATIONS ====================

function recalculateStudentAcademicTotals(state: Record<string, any>, studentId: string): void {
  const studentResults = (state.results || []).filter(
    (r: any) => r.studentId === studentId && r.status === 'PUBLISHED'
  );
  const student = (state.students || []).find((s: any) => s.id === studentId);
  if (!student) return;
  if (studentResults.length === 0) {
    student.cgpa = 0;
    student.totalCreditsEarned = 0;
    return;
  }

  let totalWeighted = 0;
  let totalUnits = 0;
  let earnedCredits = 0;
  for (const r of studentResults) {
    const crs = (state.courses || []).find((c: any) => c.id === r.courseId);
    const units = crs ? Number.parseInt(String(crs.creditUnits ?? 3), 10) : 3;
    const gp = Number(r.gradePoint || 0);
    totalWeighted += gp * units;
    totalUnits += units;
    if (gp > 0) earnedCredits += units;
  }
  if (totalUnits > 0) {
    student.cgpa = Math.round((totalWeighted / totalUnits) * 100) / 100;
    student.totalCreditsEarned = earnedCredits;
  }
}

apiRouter.get(
  '/results',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER', 'DEAN', 'HOD', 'LECTURER'),
  (req: AuthenticatedRequest, res: Response) => {
    const courseId = req.query.courseId as string | undefined;
    const session = req.query.session as string | undefined;
    const semester = req.query.semester as string | undefined;
    const studentId = req.query.studentId as string | undefined;
    const status = req.query.status as string | undefined;

    const state = db.getState();
    let results = state.results || [];
    if (courseId) results = results.filter((r: any) => r.courseId === courseId);
    if (session) results = results.filter((r: any) => r.session === session);
    if (semester) results = results.filter((r: any) => r.semester === semester);
    if (studentId) results = results.filter((r: any) => r.studentId === studentId);
    if (status) results = results.filter((r: any) => r.status === status);

    const actor = req.user!;
    const role = actor.role;
    if (role === 'LECTURER') {
      const assignedIds = new Set(
        (state.courses || []).filter((c: any) => c.lecturerId === actor.id).map((c: any) => c.id)
      );
      results = results.filter((r: any) => assignedIds.has(r.courseId));
    }
    if (role === 'HOD') {
      const deptId = actor.departmentId;
      const deptCourseIds = new Set(
        (state.courses || []).filter((c: any) => c.departmentId === deptId).map((c: any) => c.id)
      );
      results = deptId ? results.filter((r: any) => deptCourseIds.has(r.courseId)) : [];
    }
    if (role === 'DEAN') {
      results = results.filter((r: any) => {
        const c = (state.courses || []).find((crs: any) => crs.id === r.courseId);
        return c && canDeanAccessSchoolRecord(state, actor, c.schoolId, c.departmentId);
      });
    }

    return res.json({
      success: true,
      results: results.map((r: any) => enrichResultWithCourse(state, r)),
    });
  }
);

apiRouter.get(
  '/results/neon-attempts',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const state = db.getState();
      const allowedStatuses = new Set([
        'SUBMITTED',
        'VERIFIED',
        'APPROVED',
        'PUBLISHED',
        'INVALIDATED',
        'CANCELLED',
      ]);
      for (const [label, maxLen] of [
        ['studentId', 200],
        ['courseId', 200],
        ['session', 40],
      ] as const) {
        if (label in req.query) {
          const val = String(req.query[label] || '');
          if (!val.trim() || val.trim().length > maxLen) {
            return res.status(400).json({ success: false, message: `Invalid ${label} filter.` });
          }
        }
      }
      const semArg = req.query.semester as string | undefined;
      if (semArg !== undefined && semArg !== 'First Semester' && semArg !== 'Second Semester') {
        return res.status(400).json({ success: false, message: 'Invalid semester filter.' });
      }
      const statusArg = req.query.status as string | undefined;
      if (statusArg !== undefined && !allowedStatuses.has(statusArg)) {
        return res.status(400).json({ success: false, message: 'Invalid result status filter.' });
      }

      const attempts = await listAcademicResultAttempts({
        studentId: String(req.query.studentId || '').trim() || null,
        courseId: String(req.query.courseId || '').trim() || null,
        academicSession: String(req.query.session || '').trim() || null,
        semester: semArg || null,
      });

      const actor = req.user!;
      const assignedCourseIds =
        actor.role === 'LECTURER'
          ? new Set((state.courses || []).filter((c: any) => c.lecturerId === actor.id).map((c: any) => c.id))
          : null;

      const out: any[] = [];
      for (const att of attempts) {
        if (assignedCourseIds !== null && !assignedCourseIds.has(String(att.course_id))) continue;
        if (statusArg !== undefined && att.latest_event_type !== statusArg) continue;
        const student = (state.students || []).find((s: any) => s.id === att.student_id);
        const usr = student ? (state.users || []).find((u: any) => u.id === student.userId) : null;
        out.push({
          id: att.result_attempt_id,
          legacyResultId: att.legacy_result_id,
          courseId: att.course_id,
          studentId: att.student_id,
          matricNumber: student ? student.matricNumber || '' : '',
          studentName: usr ? usr.fullName || 'Student' : 'Student',
          session: att.academic_session,
          semester: att.semester,
          attemptNumber: att.attempt_number,
          caScore: Number(att.ca_score),
          examScore: Number(att.exam_score),
          totalScore: Number(att.total_score),
          grade: att.grade,
          gradePoint: Number(att.grade_point),
          status: att.latest_event_type,
          submittedBy: att.entered_by,
          latestEvent: {
            actorUserId: att.latest_event_actor_user_id,
            reason: att.latest_event_reason,
            at: att.latest_event_at,
          },
          createdAt: att.created_at,
        });
      }
      return res.json({ success: true, results: out, source: 'NEON_ATTEMPT_LEDGER' });
    } catch {
      return res.status(503).json({
        success: false,
        message: 'Neon result attempts are temporarily unavailable.',
      });
    }
  }
);

apiRouter.post(
  '/results/neon-attempts/:attemptId/events',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const cleanId = String(req.params.attemptId || '').trim();
    const { eventType, idempotencyKey: idem, reason } = req.body || {};
    if (!cleanId || cleanId.length > 200) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'A valid result attempt ID is required.' });
    }
    if (eventType !== 'VERIFIED' && eventType !== 'APPROVED' && eventType !== 'PUBLISHED') {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only VERIFIED, APPROVED, or PUBLISHED events may be recorded here.',
      });
    }
    if (typeof idem !== 'string' || !idem.trim() || idem.trim().length > 200) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'A valid idempotency key is required.' });
    }
    if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > 1000)) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'The reason must be text no longer than 1000 characters.',
      });
    }

    const actor = req.user!;
    try {
      const outcome = await appendAcademicResultEvent({
        resultAttemptId: cleanId,
        eventType,
        actorUserId: actor.id,
        idempotencyKey: idem.trim(),
        reason: typeof reason === 'string' ? reason.trim() : null,
      });
      if (outcome.created) {
        try {
          db.logAudit({
            userId: actor.id,
            userEmail: actor.email,
            action: `ACADEMIC_RESULT_${eventType}`,
            resource: 'ACADEMIC_RESULT_ATTEMPT',
            details: { resultAttemptId: cleanId, eventId: outcome.event.id },
            ipAddress: clientIp(req),
          });
        } catch (auditError) {
          console.error(
            '[EDOCASTI] Result-event audit persistence failed:',
            auditError instanceof Error ? auditError.message : 'Unknown audit error'
          );
          res.status(503); return await sendJsonAfterPersistence(res, {
            success: false,
            message:
              'The result event was recorded, but its audit entry could not be persisted.',
          });
        }
      }
      const ev = outcome.event;
      res.status(outcome.created ? 201 : 200); return await sendJsonAfterPersistence(res, {
        success: true,
        created: outcome.created,
        event: {
          id: ev.id,
          resultAttemptId: ev.result_attempt_id,
          eventType: ev.event_type,
          actorUserId: ev.actor_user_id,
          createdAt: ev.created_at,
        },
      });
    } catch (err: any) {
      if (err?.message === 'Academic result attempt not found.') {
        res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Academic result attempt not found.' });
      }
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message:
          'The result workflow transition was rejected. Check the current stage and use a new idempotency key only for a new action.',
      });
    }
  }
);

apiRouter.get('/results/my-results', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === req.user!.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student record not found.' });
  }

  // STRICT STUDENT PRIVACY RULE: Never expose caScore, examScore, or score breakdown to students.
  const out = (state.results || [])
    .filter((r: any) => r.studentId === student.id)
    .map((r: any) => sanitizeResultForStudent(state, r));
  return res.json({ success: true, results: out });
});

// ==================== RESULT COMPLAINTS WORKFLOW ====================

apiRouter.get('/complaints', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const actor = req.user!;
  const role = actor.role;
  let complaints = [...(state.resultComplaints || [])];

  if (role === 'STUDENT') {
    const std = (state.students || []).find((s: any) => s.userId === actor.id);
    complaints = std ? complaints.filter((c: any) => c.studentId === std.id) : [];
  } else if (role === 'LECTURER') {
    const myCourseIds = new Set(
      (state.courses || []).filter((c: any) => c.lecturerId === actor.id).map((c: any) => c.id)
    );
    complaints = complaints.filter((c: any) => myCourseIds.has(c.courseId));
  } else if (role === 'HOD') {
    complaints = actor.departmentId
      ? complaints.filter((c: any) => c.departmentId === actor.departmentId)
      : [];
  } else if (role === 'DEAN') {
    complaints = complaints.filter((c: any) =>
      canDeanAccessSchoolRecord(state, actor, c.schoolId, c.departmentId)
    );
  } else if (!['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'EXAM_OFFICER', 'REGISTRAR'].includes(role)) {
    return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
  }

  return res.json({ success: true, complaints });
});

apiRouter.post('/complaints', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const actor = req.user!;
  const student = (state.students || []).find((s: any) => s.userId === actor.id);
  if (actor.role !== 'STUDENT' || !student) {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Only students may submit result complaints.',
    });
  }

  const body = req.body || {};
  const courseId = String(body.courseId || '').trim();
  const complaintType = String(body.complaintType || '').trim();
  const details = String(body.details || '').trim();
  const session = String(body.session || state.settings?.currentSession || requireSetting(state, 'currentSession', 'Academic Session')).trim();
  const semester = String(body.semester || state.settings?.currentSemester || requireSetting(state, 'currentSemester', 'Current Semester')).trim();

  if (!courseId || !complaintType || details.length < 5) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Course, complaint type, and detailed description (min 5 characters) are required.',
    });
  }

  const course = (state.courses || []).find((c: any) => c.id === courseId);
  if (!course) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Course not found.' });
  }

  if (!Array.isArray(state.resultComplaints)) state.resultComplaints = [];
  const duplicate = state.resultComplaints.find(
    (c: any) =>
      c.studentId === student.id &&
      c.courseId === courseId &&
      c.session === session &&
      c.semester === semester &&
      (c.status === 'SUBMITTED' || c.status === 'UNDER_REVIEW')
  );
  if (duplicate) {
    res.status(409); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'An active complaint for this course and session is already under review.',
    });
  }

  const complaint = {
    id: `cmp-${Date.now()}`,
    studentId: student.id,
    studentName: actor.fullName,
    matricNumber: student.matricNumber,
    courseId: course.id,
    courseCode: course.code,
    courseTitle: course.title,
    schoolId: course.schoolId || getDepartmentSchoolId(state, course.departmentId) || student.schoolId || '',
    departmentId: course.departmentId || student.departmentId,
    session,
    semester,
    complaintType,
    details,
    supportingDocument: body.supportingDocument || undefined,
    status: 'SUBMITTED',
    createdAt: utcNowIso(),
  };
  state.resultComplaints.unshift(complaint);
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'RESULT_COMPLAINT_SUBMITTED',
    resource: 'RESULT_COMPLAINT',
    details: { complaintId: complaint.id, courseCode: course.code, complaintType, session, semester },
    ipAddress: clientIp(req),
  });
  res.status(201); return await sendJsonAfterPersistence(res, { success: true, complaint });
});

apiRouter.patch(
  '/complaints/:complaintId/status',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD', 'EXAM_OFFICER', 'LECTURER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const complaintId = String(req.params.complaintId || '');
    const state = db.getState();
    const complaint = (state.resultComplaints || []).find((c: any) => c.id === complaintId);
    if (!complaint) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Complaint not found.' });
    }

    const actor = req.user!;
    if (actor.role === 'HOD' && complaint.departmentId !== actor.departmentId) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === 'DEAN' && !canDeanAccessSchoolRecord(state, actor, complaint.schoolId, complaint.departmentId)) {
      res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === 'LECTURER') {
      const course = (state.courses || []).find((c: any) => c.id === complaint.courseId);
      if (!course || course.lecturerId !== actor.id) {
        res.status(403); return await sendJsonAfterPersistence(res, { success: false, message: PERMISSION_DENIED_MESSAGE });
      }
    }

    const body = req.body || {};
    const nextStatus = String(body.status || '').toUpperCase();
    if (!['UNDER_REVIEW', 'RESOLVED', 'REJECTED'].includes(nextStatus)) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Status must be UNDER_REVIEW, RESOLVED, or REJECTED.' });
    }
    const resolutionNotes = String(body.resolutionNotes || '').trim();
    if ((nextStatus === 'RESOLVED' || nextStatus === 'REJECTED') && resolutionNotes.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Provide resolution notes when resolving or rejecting a complaint.' });
    }

    complaint.status = nextStatus;
    if (resolutionNotes) complaint.resolutionNotes = resolutionNotes;
    complaint.resolvedBy = `${actor.fullName} (${actor.role})`;
    if (nextStatus === 'RESOLVED' || nextStatus === 'REJECTED') {
      complaint.resolvedAt = utcNowIso();
    }
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULT_COMPLAINT_UPDATED',
      resource: 'RESULT_COMPLAINT',
      details: { complaintId: complaint.id, status: nextStatus, resolvedBy: complaint.resolvedBy },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, complaint });
  }
);

apiRouter.post(
  '/results/score-entry',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { courseId, studentId } = body;
    if (!courseId || !studentId) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Course and student must be specified.',
      });
    }

    const state = db.getState();
    const targetCourse = (state.courses || []).find((c: any) => c.id === courseId);
    if (!targetCourse) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Course not found.' });
    }
    const actor = req.user!;
    if (actor.role === 'LECTURER' && targetCourse.lecturerId !== actor.id) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only enter scores for courses assigned to you.',
      });
    }

    const settings = state.settings || {};
    const approvedReg = (state.registrations || []).find(
      (r: any) =>
        r.studentId === studentId &&
        r.status === 'APPROVED_BY_HOD' &&
        Array.isArray(r.courseIds) &&
        r.courseIds.includes(courseId)
    );
    const targetSession = body.session || approvedReg?.session || settings.currentSession || requireSetting(state, 'currentSession', 'Academic Session');
    const targetSemester = targetCourse.semester || body.semester || settings.currentSemester || requireSetting(state, 'currentSemester', 'Current Semester');
    const caMax = Number(requireSetting(state, 'caMaxMarks', 'CA Max Marks'));
    const exMax = Number(requireSetting(state, 'examMaxMarks', 'Exam Max Marks'));
    const ca = Math.max(0, Math.min(Number(body.caScore || 0), caMax));
    const ex = Math.max(0, Math.min(Number(body.examScore || 0), exMax));
    const total = ca + ex;
    const gpInfo = computeGradeAndPoints(total);

    if (!Array.isArray(state.results)) state.results = [];
    const results = state.results;
    const existing = results.find(
      (r: any) =>
        r.courseId === courseId &&
        r.studentId === studentId &&
        r.session === targetSession &&
        (r.semester === targetSemester || targetCourse.semester === r.semester)
    );

    const now = utcNowIso();
    const prevHistory = Array.isArray(existing?.moderationHistory) ? existing.moderationHistory : [];
    const resultRecord = {
      id: existing ? existing.id : `res-${Date.now()}-${randomInt(0, 99)}`,
      courseId,
      studentId,
      matricNumber: body.matricNumber || existing?.matricNumber || 'EDOCASTI/ND/2024/0000',
      studentName: body.studentName || existing?.studentName || 'Student',
      session: targetSession,
      semester: targetSemester,
      caScore: ca,
      examScore: ex,
      totalScore: total,
      grade: gpInfo.grade,
      gradePoint: gpInfo.gradePoint,
      status: 'SUBMITTED',
      submittedBy: `${actor.fullName} (${actor.role})`,
      submittedAt: now,
      moderationHistory: [
        ...prevHistory,
        {
          id: `mod-${Date.now()}-${randomInt(100, 999)}`,
          action: existing ? 'RESUBMITTED' : 'SUBMITTED',
          fromStatus: existing?.status,
          toStatus: 'SUBMITTED',
          actorId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          comment: existing
            ? `Resubmitted scores (CA ${ca}, Exam ${ex}, Total ${total}).`
            : `Submitted scores (CA ${ca}, Exam ${ex}, Total ${total}).`,
          updatedScores: { caScore: ca, examScore: ex, totalScore: total, grade: gpInfo.grade },
          timestamp: now,
        },
      ],
    };
    if (existing) {
      const idx = results.findIndex((r: any) => r.id === existing.id);
      results[idx] = resultRecord;
    } else {
      results.push(resultRecord);
    }

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULT_SCORE_ENTERED',
      resource: 'RESULT',
      details: { courseId, studentId, ca, exam: ex, total, grade: gpInfo.grade },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, result: enrichResultWithCourse(state, resultRecord) });
  }
);

apiRouter.post(
  '/results/hod-approve-bulk',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { resultIds, courseId } = body;
    if (
      resultIds !== undefined &&
      resultIds !== null &&
      (!Array.isArray(resultIds) || resultIds.some((i) => typeof i !== 'string'))
    ) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Result IDs must be an array of valid IDs.',
      });
    }
    const requestedIds = new Set<string>(resultIds || []);
    const hasCourse = typeof courseId === 'string' && courseId.trim().length > 0;
    if (requestedIds.size === 0 && !hasCourse) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Select submitted results or specify a course.',
      });
    }

    const actor = req.user!;
    const isAdminOverride = ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'].includes(actor.role);
    const deptId = actor.departmentId;
    if (!isAdminOverride && !deptId) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Your account has no assigned department.',
      });
    }

    const state = db.getState();
    const deptCourseIds = new Set(
      (state.courses || [])
        .filter((c: any) => isAdminOverride || c.departmentId === deptId)
        .map((c: any) => c.id)
    );
    if (!isAdminOverride && hasCourse && !deptCourseIds.has(courseId)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only approve results for courses in your department.',
      });
    }

    const now = utcNowIso();
    const eligible: any[] = [];
    for (const r of state.results || []) {
      const crs = (state.courses || []).find((c: any) => c.id === r.courseId);
      if (
        canHodApproveResult(actor, crs, r) &&
        (isAdminOverride || deptCourseIds.has(r.courseId)) &&
        (requestedIds.has(r.id) || (hasCourse && r.courseId === courseId))
      ) {
        eligible.push(r);
      }
    }

    for (const r of eligible) {
      r.status = 'HOD_APPROVED';
      r.hodApprovedAt = now;
      r.hodApprovedBy = `${actor.fullName} (${actor.role})`;
    }

    if (eligible.length > 0) db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULTS_HOD_BULK_APPROVED',
      resource: 'RESULT',
      details: { count: eligible.length, resultIds: eligible.map((r) => r.id) },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, {
      success: true,
      approvedCount: eligible.length,
      skippedCount: Math.max(0, requestedIds.size - eligible.length),
    });
  }
);

apiRouter.post(
  '/results/approve-bulk',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { resultIds, courseId } = body;
    if (
      resultIds !== undefined &&
      resultIds !== null &&
      (!Array.isArray(resultIds) || resultIds.some((i) => typeof i !== 'string'))
    ) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Result IDs must be an array of valid IDs.',
      });
    }
    const requestedIds = new Set<string>(resultIds || []);
    const hasCourse = typeof courseId === 'string' && courseId.trim().length > 0;
    if (requestedIds.size === 0 && !hasCourse) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Select submitted results or specify a course.',
      });
    }

    const state = db.getState();
    const actor = req.user!;
    const now = utcNowIso();
    const touchedStudents = new Set<string>();
    const eligible: any[] = [];
    for (const r of state.results || []) {
      if (!isHodApprovedForPublication(r)) continue;
      if (actor.role === 'EXAM_OFFICER') {
        const crs = (state.courses || []).find((c: any) => c.id === r.courseId);
        if (!canExamOfficerModerateResult(actor, crs, r)) continue;
      }
      if (requestedIds.has(r.id) || (hasCourse && r.courseId === courseId)) {
        eligible.push(r);
      }
    }

    for (const r of eligible) {
      r.status = 'PUBLISHED';
      r.publishedAt = now;
      r.approvedBy = `${actor.fullName} (${actor.role})`;
      touchedStudents.add(r.studentId);
    }

    for (const sid of touchedStudents) {
      recalculateStudentAcademicTotals(state, sid);
      reassessAndSyncNdGraduation(state, sid, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: 'RESULTS_BULK_PUBLISHED',
      });
    }
    if (eligible.length > 0) db.saveState();

    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULTS_BULK_APPROVED',
      resource: 'RESULT',
      details: {
        count: eligible.length,
        requestedCount: requestedIds.size,
        courseId: hasCourse ? courseId : null,
        resultIds: eligible.map((r) => r.id),
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, {
      success: true,
      approvedCount: eligible.length,
      skippedCount: Math.max(0, requestedIds.size - eligible.length),
    });
  }
);

apiRouter.delete(
  '/results/student/:studentId',
  authenticateToken,
  requireRoles('SUPER_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const studentId = String(req.params.studentId || '');
    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === studentId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }

    const originalCount = (state.results || []).length;
    state.results = (state.results || []).filter((r: any) => r.studentId !== studentId);
    const deletedCount = originalCount - state.results.length;
    student.cgpa = 0;
    student.totalCreditsEarned = 0;
    const actor = req.user!;
    reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'STUDENT_RESULTS_CLEARED',
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'STUDENT_RESULTS_CLEARED',
      resource: 'RESULT',
      details: {
        studentId: student.id,
        matricNumber: student.matricNumber,
        studentName: student.matricNumber,
        deletedCount,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, {
      success: true,
      message:
        deletedCount > 0
          ? 'Student results cleared.'
          : 'No result records were found for this student.',
      deletedCount,
    });
  }
);

apiRouter.patch(
  '/results/:resId/hod-approve',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resId = String(req.params.resId || '');
    const state = db.getState();
    const result = (state.results || []).find((r: any) => r.id === resId);
    if (!result) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result not found.' });
    }

    const actor = req.user!;
    const course = (state.courses || []).find((c: any) => c.id === result.courseId);
    if (!canHodApproveResult(actor, course, result)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only approve submitted results for courses in your department.',
      });
    }

    const now = utcNowIso();
    const prevStatus = result.status;
    result.status = 'HOD_APPROVED';
    result.hodApprovedAt = now;
    result.hodApprovedBy = `${actor.fullName} (${actor.role})`;
    delete result.rejectionComment;
    delete result.rejectedBy;
    delete result.rejectedAt;
    delete result.returnedComment;
    delete result.returnedBy;
    delete result.returnedAt;
    if (!Array.isArray(result.moderationHistory)) result.moderationHistory = [];
    result.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: 'HOD_APPROVED',
      fromStatus: prevStatus,
      toStatus: 'HOD_APPROVED',
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: typeof (req.body || {}).comment === 'string' && (req.body || {}).comment.trim()
        ? (req.body || {}).comment.trim()
        : 'Approved by HOD for Exam Officer moderation.',
      timestamp: now,
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULT_HOD_APPROVED',
      resource: 'RESULT',
      details: { resultId: result.id, courseId: result.courseId, studentId: result.studentId },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, result: enrichResultWithCourse(state, result) });
  }
);

apiRouter.patch(
  '/results/:resId/reject',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resId = String(req.params.resId || '');
    const state = db.getState();
    const result = (state.results || []).find((r: any) => r.id === resId);
    if (!result) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result not found.' });
    }

    const actor = req.user!;
    const course = (state.courses || []).find((c: any) => c.id === result.courseId);

    if (actor.role === 'HOD') {
      if (!canHodApproveResult(actor, course, result)) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'HODs can only reject SUBMITTED results for courses in their department.',
        });
      }
    } else if (actor.role === 'EXAM_OFFICER') {
      if (!isHodApprovedForPublication(result)) {
        res.status(409); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Exam Officers can only reject HOD-approved results pending moderation.',
        });
      }
      if (!canExamOfficerModerateResult(actor, course, result)) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'You do not have moderation permission for this result.',
        });
      }
    } else if (!['SUBMITTED', 'HOD_APPROVED'].includes(result.status)) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only submitted or HOD-approved results can be rejected.',
      });
    }

    const body = req.body || {};
    const rawComment = typeof body.comment === 'string' ? body.comment : typeof body.reason === 'string' ? body.reason : '';
    const comment = rawComment.trim();
    if (comment.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A clear rejection comment is required.',
      });
    }

    const now = utcNowIso();
    const prevStatus = result.status;
    result.status = 'REJECTED';
    result.rejectionComment = comment;
    result.rejectedBy = `${actor.fullName} (${actor.role})`;
    result.rejectedAt = now;
    if (!Array.isArray(result.moderationHistory)) result.moderationHistory = [];
    result.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: 'REJECTED',
      fromStatus: prevStatus,
      toStatus: 'REJECTED',
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment,
      timestamp: now,
    });

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULT_REJECTED',
      resource: 'RESULT',
      details: {
        resultId: result.id,
        courseId: result.courseId,
        studentId: result.studentId,
        fromStatus: prevStatus,
        rejectedBy: result.rejectedBy,
        comment,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, result: enrichResultWithCourse(state, result) });
  }
);

apiRouter.patch(
  '/results/:resId/return',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resId = String(req.params.resId || '');
    const state = db.getState();
    const result = (state.results || []).find((r: any) => r.id === resId);
    if (!result) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result not found.' });
    }
    if (!isHodApprovedForPublication(result)) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only HOD-approved results pending moderation can be returned for correction.',
      });
    }

    const actor = req.user!;
    const course = (state.courses || []).find((c: any) => c.id === result.courseId);
    if (actor.role === 'EXAM_OFFICER' && !canExamOfficerModerateResult(actor, course, result)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You do not have permission to moderate this result.',
      });
    }

    const body = req.body || {};
    const rawComment = typeof body.comment === 'string' ? body.comment : typeof body.reason === 'string' ? body.reason : '';
    const comment = rawComment.trim();
    if (comment.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A clear correction note is required when returning a result for correction.',
      });
    }

    const now = utcNowIso();
    const prevStatus = result.status;
    result.status = 'RETURNED_FOR_CORRECTION';
    result.returnedComment = comment;
    result.returnedBy = `${actor.fullName} (${actor.role})`;
    result.returnedAt = now;
    if (!Array.isArray(result.moderationHistory)) result.moderationHistory = [];
    result.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: 'RETURNED_FOR_CORRECTION',
      fromStatus: prevStatus,
      toStatus: 'RETURNED_FOR_CORRECTION',
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment,
      timestamp: now,
    });

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULT_RETURNED_FOR_CORRECTION',
      resource: 'RESULT',
      details: {
        resultId: result.id,
        courseId: result.courseId,
        studentId: result.studentId,
        returnedBy: result.returnedBy,
        comment,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, result: enrichResultWithCourse(state, result) });
  }
);

apiRouter.patch(
  '/results/:resId/moderate',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resId = String(req.params.resId || '');
    const state = db.getState();
    const resItem = (state.results || []).find((r: any) => r.id === resId);
    if (!resItem) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result not found.' });
    }
    if (!isHodApprovedForPublication(resItem)) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only HOD-approved results can be moderated here.',
      });
    }

    const actor = req.user!;
    const course = (state.courses || []).find((c: any) => c.id === resItem.courseId);
    if (actor.role === 'EXAM_OFFICER' && !canExamOfficerModerateResult(actor, course, resItem)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You do not have permission to moderate this result.',
      });
    }

    const body = req.body || {};
    const settings = state.settings || {};
    const caMax = Number(requireSetting(state, 'caMaxMarks', 'CA Max Marks'));
    const exMax = Number(requireSetting(state, 'examMaxMarks', 'Exam Max Marks'));

    const prevScores = {
      caScore: Number(resItem.caScore || 0),
      examScore: Number(resItem.examScore || 0),
      totalScore: Number(resItem.totalScore || 0),
      grade: String(resItem.grade || 'F'),
    };

    const nextCa =
      body.caScore !== undefined && body.caScore !== null
        ? Math.max(0, Math.min(Number(body.caScore), caMax))
        : prevScores.caScore;
    const nextExam =
      body.examScore !== undefined && body.examScore !== null
        ? Math.max(0, Math.min(Number(body.examScore), exMax))
        : prevScores.examScore;

    const scoresChanged = nextCa !== prevScores.caScore || nextExam !== prevScores.examScore;
    const comment = typeof body.moderationComment === 'string' ? body.moderationComment.trim() : '';
    if (scoresChanged && comment.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A moderation comment explaining the score adjustment is required.',
      });
    }

    const now = utcNowIso();
    resItem.caScore = nextCa;
    resItem.examScore = nextExam;
    resItem.totalScore = nextCa + nextExam;
    const gpInfo = computeGradeAndPoints(resItem.totalScore);
    resItem.grade = gpInfo.grade;
    resItem.gradePoint = gpInfo.gradePoint;
    resItem.moderatedBy = `${actor.fullName} (${actor.role})`;
    resItem.moderatedAt = now;
    if (comment) resItem.moderationComment = comment;

    const updatedScores = {
      caScore: resItem.caScore,
      examScore: resItem.examScore,
      totalScore: resItem.totalScore,
      grade: resItem.grade,
    };

    if (!Array.isArray(resItem.moderationHistory)) resItem.moderationHistory = [];
    const willPublish = Boolean(body.publish);
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: willPublish ? 'MODERATED_AND_PUBLISHED' : 'MODERATED',
      fromStatus: resItem.status,
      toStatus: willPublish ? 'PUBLISHED' : resItem.status,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: comment || 'Exam Officer moderation review completed.',
      previousScores: scoresChanged ? prevScores : undefined,
      updatedScores,
      timestamp: now,
    });

    if (willPublish) {
      resItem.status = 'PUBLISHED';
      resItem.publishedAt = now;
      resItem.approvedBy = `${actor.fullName} (${actor.role})`;
    }
    if (willPublish || resItem.status === 'PUBLISHED') {
      recalculateStudentAcademicTotals(state, resItem.studentId);
      reassessAndSyncNdGraduation(state, resItem.studentId, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: 'RESULT_MODERATED_PUBLISHED',
      });
    }

    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: willPublish ? 'RESULT_MODERATED_AND_PUBLISHED' : 'RESULT_MODERATED',
      resource: 'RESULT',
      details: {
        resultId: resId,
        courseId: resItem.courseId,
        studentId: resItem.studentId,
        scoresChanged,
        previousScores: scoresChanged ? prevScores : undefined,
        updatedScores,
        comment: comment || null,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, result: enrichResultWithCourse(state, resItem) });
  }
);

apiRouter.patch(
  '/results/:resId/publish',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resId = String(req.params.resId || '');
    const state = db.getState();
    const resItem = (state.results || []).find((r: any) => r.id === resId);
    if (!resItem) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result not found.' });
    }
    if (!isHodApprovedForPublication(resItem)) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Results must be approved by the HOD before Exam Officer moderation and publication.',
      });
    }

    const actor = req.user!;
    if (actor.role === 'EXAM_OFFICER') {
      const course = (state.courses || []).find((c: any) => c.id === resItem.courseId);
      if (!canExamOfficerModerateResult(actor, course, resItem)) {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'You can only moderate HOD-approved results for your department.',
        });
      }
    }

    const now = utcNowIso();
    const prevStatus = resItem.status;
    resItem.status = 'PUBLISHED';
    resItem.publishedAt = now;
    resItem.approvedBy = `${actor.fullName} (${actor.role})`;
    if (!Array.isArray(resItem.moderationHistory)) resItem.moderationHistory = [];
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: 'PUBLISHED',
      fromStatus: prevStatus,
      toStatus: 'PUBLISHED',
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: 'Moderated and published by Exam Officer.',
      timestamp: now,
    });
    recalculateStudentAcademicTotals(state, resItem.studentId);
    reassessAndSyncNdGraduation(state, resItem.studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'RESULT_PUBLISHED',
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULT_APPROVED_AND_PUBLISHED',
      resource: 'RESULT',
      details: { resultId: resId, courseId: resItem.courseId, studentId: resItem.studentId },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, result: enrichResultWithCourse(state, resItem) });
  }
);

apiRouter.put(
  '/results/:resId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resId = String(req.params.resId || '');
    const state = db.getState();
    const resItem = (state.results || []).find((r: any) => r.id === resId);
    if (!resItem) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result not found.' });
    }

    const actor = req.user!;
    const course = (state.courses || []).find((c: any) => c.id === resItem.courseId);
    if (actor.role === 'LECTURER' && (!course || course.lecturerId !== actor.id)) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only update results for courses assigned to you.',
      });
    }

    const body = req.body || {};
    if (body.status !== undefined && body.status !== null) {
      if (actor.role === 'LECTURER') {
        res.status(403); return await sendJsonAfterPersistence(res, {
          success: false,
          message: 'Lecturers cannot approve or publish results.',
        });
      }
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Result status can only be changed through the approval workflow.',
      });
    }

    const prevStatus = resItem.status;
    const settings = state.settings || {};
    if (body.caScore !== undefined && body.caScore !== null) {
      resItem.caScore = Math.max(0, Math.min(Number(body.caScore), Number(requireSetting(state, 'caMaxMarks', 'CA Max Marks'))));
    }
    if (body.examScore !== undefined && body.examScore !== null) {
      resItem.examScore = Math.max(0, Math.min(Number(body.examScore), Number(requireSetting(state, 'examMaxMarks', 'Exam Max Marks'))));
    }

    const now = utcNowIso();
    resItem.totalScore = Number(resItem.caScore || 0) + Number(resItem.examScore || 0);
    const gpInfo = computeGradeAndPoints(resItem.totalScore);
    resItem.grade = gpInfo.grade;
    resItem.gradePoint = gpInfo.gradePoint;
    resItem.status = 'SUBMITTED';
    resItem.submittedBy = `${actor.fullName} (${actor.role})`;
    resItem.submittedAt = now;
    if (course?.semester) {
      resItem.semester = course.semester;
    }
    delete resItem.hodApprovedBy;
    delete resItem.hodApprovedAt;
    delete resItem.approvedBy;
    delete resItem.publishedAt;
    delete resItem.rejectionComment;
    delete resItem.rejectedBy;
    delete resItem.rejectedAt;
    delete resItem.returnedComment;
    delete resItem.returnedBy;
    delete resItem.returnedAt;

    if (!Array.isArray(resItem.moderationHistory)) resItem.moderationHistory = [];
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: 'RESUBMITTED',
      fromStatus: prevStatus,
      toStatus: 'SUBMITTED',
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: `Scores updated and resubmitted (CA ${resItem.caScore}, Exam ${resItem.examScore}, Total ${resItem.totalScore}).`,
      updatedScores: {
        caScore: resItem.caScore,
        examScore: resItem.examScore,
        totalScore: resItem.totalScore,
        grade: resItem.grade,
      },
      timestamp: now,
    });

    recalculateStudentAcademicTotals(state, resItem.studentId);
    reassessAndSyncNdGraduation(state, resItem.studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'RESULT_RESUBMITTED',
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'RESULT_RESUBMITTED',
      resource: 'RESULT',
      details: {
        resultId: resId,
        courseId: resItem.courseId,
        studentId: resItem.studentId,
        fromStatus: prevStatus,
        caScore: resItem.caScore,
        examScore: resItem.examScore,
        totalScore: resItem.totalScore,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, result: enrichResultWithCourse(state, resItem) });
  }
);

apiRouter.patch(
  '/results/:resId/superadmin-override',
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const actor = req.user!;
    const resId = String(req.params.resId || '').trim();
    if (actor.role !== 'SUPER_ADMIN') {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: 'RESULT_SUPERADMIN_OVERRIDE_DENIED',
        resource: 'RESULT',
        details: { resultId: resId, attemptedRole: actor.role },
        ipAddress: clientIp(req),
      });
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Only SUPER_ADMIN may override scores on published or moderated results.',
      });
    }

    const state = db.getState();
    const resItem = (state.results || []).find((r: any) => r.id === resId);
    if (!resItem) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result record not found.' });
    }

    const body = req.body || {};
    const settings = state.settings || {};
    const caMax = Number(requireSetting(state, 'caMaxMarks', 'CA Max Marks'));
    const exMax = Number(requireSetting(state, 'examMaxMarks', 'Exam Max Marks'));

    const parseOverrideScore = (incoming: unknown, existing: unknown): number => {
      if (incoming === undefined || incoming === null) {
        return Number(existing);
      }
      if (typeof incoming === 'string') {
        const trimmed = incoming.trim();
        if (trimmed === '') return Number.NaN;
        return Number(trimmed);
      }
      if (typeof incoming === 'number') {
        return incoming;
      }
      return Number.NaN;
    };

    const rawCa = parseOverrideScore(body.caScore, resItem.caScore);
    const rawExam = parseOverrideScore(body.examScore, resItem.examScore);
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    if (!Number.isFinite(rawCa) || rawCa < 0 || rawCa > caMax) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `CA score must be a valid number between 0 and ${caMax}.`,
      });
    }
    if (!Number.isFinite(rawExam) || rawExam < 0 || rawExam > exMax) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `Exam score must be a valid number between 0 and ${exMax}.`,
      });
    }
    if (reason.length < 5) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'A clear override reason (at least 5 characters) is required.',
      });
    }
    const isPublished = String(resItem.status || '').trim().toUpperCase() === 'PUBLISHED';
    if (isPublished && body.confirmPublished !== true) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Explicit confirmation is required before overriding a PUBLISHED result record.',
      });
    }

    const previousScores = {
      caScore: Number(resItem.caScore || 0),
      examScore: Number(resItem.examScore || 0),
      totalScore: Number(resItem.totalScore || 0),
      grade: resItem.grade,
      gradePoint: Number(resItem.gradePoint || 0),
    };

    const totalScore = Math.round((rawCa + rawExam) * 100) / 100;
    const gpInfo = computeGradeAndPoints(totalScore);
    const now = utcNowIso();

    resItem.caScore = rawCa;
    resItem.examScore = rawExam;
    resItem.totalScore = totalScore;
    resItem.grade = gpInfo.grade;
    resItem.gradePoint = gpInfo.gradePoint;
    resItem.superAdminOverriddenBy = `${actor.fullName} (${actor.role})`;
    resItem.superAdminOverriddenAt = now;
    resItem.lastOverrideReason = reason;

    if (!Array.isArray(resItem.moderationHistory)) {
      resItem.moderationHistory = [];
    }
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: 'SUPER_ADMIN_OVERRIDE',
      fromStatus: resItem.status,
      toStatus: resItem.status,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: reason,
      previousScores,
      updatedScores: {
        caScore: rawCa,
        examScore: rawExam,
        totalScore,
        grade: gpInfo.grade,
        gradePoint: gpInfo.gradePoint,
      },
      timestamp: now,
    });

    recalculateStudentAcademicTotals(state, resItem.studentId);
    const gradOutcome = reassessAndSyncNdGraduation(state, resItem.studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: 'SUPER_ADMIN_RESULT_OVERRIDE',
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'SUPER_ADMIN_RESULT_OVERRIDE',
      resource: 'RESULT',
      details: {
        legacyActionAlias: 'RESULT_SUPERADMIN_OVERRIDE',
        resultId: resId,
        studentId: resItem.studentId,
        courseId: resItem.courseId,
        preservedStatus: resItem.status,
        previousScores,
        updatedScores: {
          caScore: rawCa,
          examScore: rawExam,
          totalScore,
          grade: gpInfo.grade,
          gradePoint: gpInfo.gradePoint,
        },
        reason,
        graduationTransitioned: gradOutcome.transitioned,
        graduationReverted: gradOutcome.reverted,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, {
      success: true,
      result: enrichResultWithCourse(state, resItem),
      studentProgression: {
        currentStage: gradOutcome.eligibility.currentStage,
        progressionStatus: gradOutcome.eligibility.progressionStatus,
        graduationClass: gradOutcome.eligibility.graduationClass,
        eligible: gradOutcome.eligibility.eligible,
      },
    });
  }
);

apiRouter.delete(
  '/results/:resId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resId = String(req.params.resId || '');
    const state = db.getState();
    const results = state.results || [];
    const idx = results.findIndex((r: any) => r.id === resId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Result not found.' });
    }
    const deleted = results[idx];
    results.splice(idx, 1);
    if (deleted?.studentId) {
      recalculateStudentAcademicTotals(state, deleted.studentId);
      const actor = req.user!;
      reassessAndSyncNdGraduation(state, deleted.studentId, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: 'RESULT_DELETED',
      });
    }
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Result record deleted.' });
  }
);

// ==================== LEGACY DOCUMENTS (/documents*) ====================

apiRouter.get(
  '/documents',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  (_req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const docs = (state.issuedDocuments || []).map((doc: any) => {
      const inv = (state.invoices || []).find((i: any) => i.id === doc.invoiceId);
      const published = (state.results || [])
        .filter((r: any) => r.studentId === doc.studentId && r.status === 'PUBLISHED')
        .map((r: any) => {
          const crs = (state.courses || []).find((c: any) => c.id === r.courseId);
          return {
            ...r,
            courseCode: crs ? crs.code : r.courseId,
            courseTitle: crs ? crs.title : 'Course',
            creditUnits: crs ? crs.creditUnits ?? 3 : 3,
          };
        });
      return {
        ...doc,
        paymentStatus: inv ? inv.status || 'UNPAID' : 'UNPAID',
        resultsSnapshot: published,
      };
    });
    return res.json({ success: true, documents: docs });
  }
);

apiRouter.get('/documents/my-documents', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === req.user!.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found.' });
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
      studentName: usr?.fullName || fallbackName,
      programmeName: programme ? programme.name : 'National Diploma Programme',
      departmentName: department ? department.name || '' : '',
      level: student.level,
      photoUrl: student.photoUrl || usr?.photoUrl || admissionApp.photoUrl || '',
      session: admissionApp.session,
      generatedAt: admissionApp.decisionAt || admissionApp.submittedAt,
      generatedBy: admissionApp.reviewedBy || 'Admissions Office',
      paymentStatus: 'NOT_REQUIRED',
      isUnlocked: true,
      remarks: 'Admission offer accepted. This letter confirms the student admission.',
    });
  }

  const acceptancePaid = hasStudentPaidAcceptanceFee(state, student);
  const acceptanceAmount = student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student);
  const feeSummary = buildStudentFeeSummary(state, student);
  const issuedDocs: any[] = [];
  for (const doc of state.issuedDocuments || []) {
    if (doc.studentId !== student.id) continue;
    const feeItem = feeSummary.items.find((item) => item.invoiceId === doc.invoiceId);
    const hasSettledFee = Boolean(
      feeItem &&
      feeItem.balanceRemaining <= 0 &&
      (feeItem.amountPaid > 0 || feeItem.amountWaived > 0)
    );
    const payStatus = feeItem?.status || 'UNPAID';
    const reqAcc = doc.type === 'FINAL_CERTIFICATE';
    const isUnlocked = hasSettledFee && (!reqAcc || acceptancePaid);
    let publishedResults: any[] | null = null;
    if (isUnlocked) {
      publishedResults = (state.results || [])
        .filter((r: any) => r.studentId === student.id && r.status === 'PUBLISHED')
        .map((r: any) => sanitizeResultForStudent(state, r));
    }
    const item: Record<string, any> = {
      ...doc,
      photoUrl: doc.photoUrl || student.photoUrl || usr?.photoUrl || '',
      paymentStatus: payStatus,
      acceptanceFeePaid: acceptancePaid,
      acceptanceFeeAmount: acceptanceAmount,
      isUnlocked,
    };
    if (publishedResults !== null) {
      item.resultsSnapshot = publishedResults;
    }
    issuedDocs.push(item);
  }

  return res.json({
    success: true,
    documents: [...admissionLetter, ...issuedDocs],
    acceptanceFeePaid: acceptancePaid,
    acceptanceFeeAmount: acceptanceAmount,
  });
});

apiRouter.post(
  '/documents/generate',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { studentId, type: docType, remarks, classification } = body;
    const actor = req.user!;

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
          endpoint: 'POST /api/v1/documents/generate',
        },
        ipAddress: clientIp(req),
      });
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'DOCUMENT_FEE_OVERRIDE_FORBIDDEN',
        message:
          'Document processing fees are controlled exclusively by the Bursary Fee Catalog and cannot be supplied or overridden during document generation.',
      });
    }

    if (!studentId || (docType !== 'TRANSCRIPT' && docType !== 'FINAL_CERTIFICATE')) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Valid studentId and document type (TRANSCRIPT or FINAL_CERTIFICATE) are required.',
      });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === studentId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }

    const existing = (state.issuedDocuments || []).find(
      (d: any) => d.studentId === studentId && d.type === docType
    );
    if (existing) {
      const label = docType === 'TRANSCRIPT' ? 'Transcript' : 'Final Certificate';
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `${label} has already been generated for this student.`,
      });
    }

    const gradSync = reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: `LEGACY_DOCUMENT_GENERATION_${docType}`,
    });
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (gradSync.changed || rec.changed) {
      db.saveState();
    }

    if (docType === 'FINAL_CERTIFICATE') {
      const eligibility = gradSync.eligibility;
      if (eligibility.currentStage !== 'GRADUATED') {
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
        ipAddress: clientIp(req),
      });
      res.status(catalogResolution.statusCode); return await sendJsonAfterPersistence(res, {
        success: false,
        code: catalogResolution.errorCode,
        feeCode: catalogResolution.feeCode,
        message: catalogResolution.message,
      });
    }

    const gate = evaluateDocumentPaymentGate(state, student, docType, catalogResolution);
    if (!gate.eligible) {
      const docLabel = docType === 'FINAL_CERTIFICATE' ? 'certificate' : 'transcript';
      const detailText = gate.blockingItems
        .map((b) => `${b.title}: ₦${b.balanceRemaining.toLocaleString('en-NG')}`)
        .join('; ');
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        message: `Cannot generate ${docLabel}: ${gate.blockingItems.length} unpaid fee item(s) — ${detailText}.`,
        blockingItems: gate.blockingItems,
        pendingVerificationItems: gate.pendingVerificationItems,
        statusLines: gate.statusLines,
      });
    }

    const usr = (state.users || []).find((u: any) => u.id === student.userId);
    const prog = (state.programmes || []).find((p: any) => p.id === student.programmeId);
    const dept = (state.departments || []).find((d: any) => d.id === student.departmentId);
    const app = (state.applications || []).find((a: any) => a.userId === student.userId);

    const settings = state.settings || {};
    const nowMs = Date.now();
    const currentSession = settings.currentSession || requireSetting(state, 'currentSession', 'Academic Session');
    if (!Array.isArray(state.invoices)) state.invoices = [];
    let inv = gate.existingDocumentInvoice;
    if (!inv) {
      inv = {
        id: `inv-doc-${nowMs}`,
        invoiceNumber: `INV/${currentSession.slice(0, 4)}/${randomInt(10000, 99999)}`,
        studentId: student.id,
        session: currentSession,
        documentType: docType,
        title:
          catalogResolution.feeName ||
          (docType === 'TRANSCRIPT'
            ? 'Official Academic Transcript Processing Fee'
            : 'Final Graduation Certificate Issuance Fee'),
        amount: catalogResolution.amount,
        amountPaid: 0,
        status: 'UNPAID',
        feeCatalogItemId: catalogResolution.feeCatalogItemId,
        feeCodeSnapshot: catalogResolution.feeCode,
        feeNameSnapshot: catalogResolution.feeName,
        dueDate: new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10),
        createdAt: utcNowIso(),
      };
      state.invoices.push(inv);
    }

    if (!Array.isArray(state.issuedDocuments)) state.issuedDocuments = [];
    const issuedList = state.issuedDocuments;
    const prefix = docType === 'TRANSCRIPT' ? 'TRN' : 'CERT';
    const docNumber = `${prefix}/EDOCASTI/${new Date().getUTCFullYear()}/${String(issuedList.length + 1).padStart(4, '0')}`;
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
      photoUrl: student.photoUrl || usr?.photoUrl || app?.photoUrl || '',
      type: docType,
      documentNumber: docNumber,
      title:
        docType === 'TRANSCRIPT'
          ? 'Official Academic Transcript'
          : 'Final Diploma / Graduation Certificate',
      session: docType === 'FINAL_CERTIFICATE' ? (student.graduationSession || currentSession) : currentSession,
      graduationDate: student.graduationDate || undefined,
      cgpa: cgpaVal,
      classification: classification || student.graduationClass || computeHonoursClassFromCgpa(cgpaVal),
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
      },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, {
      success: true,
      document: doc,
      invoice: inv,
    });
  }
);

apiRouter.put(
  '/documents/:docId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const docId = String(req.params.docId || '');
    const state = db.getState();
    const doc = (state.issuedDocuments || []).find((d: any) => d.id === docId);
    if (!doc) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Document not found.' });
    }
    const body = req.body || {};
    const actor = req.user!;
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
          endpoint: 'PUT /api/v1/documents/:docId',
        },
        ipAddress: clientIp(req),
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

apiRouter.delete(
  '/documents/:docId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const docId = String(req.params.docId || '');
    const docs = db.getState().issuedDocuments || [];
    const idx = docs.findIndex((d: any) => d.id === docId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Document not found.' });
    }
    docs.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Issued document deleted.' });
  }
);

// ==================== LEGACY FINANCE & PAYMENTS ====================

/**
 * The MySQL deployment uses the relational fee catalogue and obligation ledger.
 * Prevent legacy JSON-backed finance mutations from creating a second source of
 * truth or bypassing published programme fee schedules.
 */
function rejectLegacyFinanceMutationOnMysql(res: Response, action: string): boolean {
  res.status(409).json({
    success: false,
    code: 'AUTHORITATIVE_FEE_LEDGER_REQUIRED',
    message: `${action} is disabled. Manage fee amounts through the Fee Item catalogue, publish the applicable programme fee schedule, and use the student fee ledger.`,
  });
  return true;
}

const ALLOWED_FEE_LEVELS = new Set(['All', 'ND I', 'ND II', 'HND I', 'HND II']);
const ALLOWED_FEE_CATS = new Set(['Tuition', 'Acceptance', 'Registration', 'Laboratory', 'Hostel', 'Other']);

apiRouter.get('/finance/fee-schedules', (_req: AuthenticatedRequest, res: Response) => {
  return res.json({ success: true, feeSchedules: db.getState().feeSchedules || [] });
});

apiRouter.post(
  '/finance/fee-schedules',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    return res.status(409).json({
      success: false,
      message: 'Legacy fee schedules are read-only. Manage fees through Fee Items and Fee Schedules.',
    });
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy fee schedule creation')) return;
    const body = req.body || {};
    const state = db.getState();
    const cleanTitle = String(body.title || '').trim();
    const cleanCategory = String(body.category || '').trim();
    const cleanSession = String(body.session || state.settings?.currentSession || '').trim();
    const cleanLevel = String(body.level || 'All').trim();
    const amount = body.amount;
    const programmeId = body.programmeId;

    if (!cleanTitle || !cleanCategory || amount === undefined || amount === null || !cleanSession) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Fee title, category, amount, and academic session are required.',
      });
    }
    if (!ALLOWED_FEE_CATS.has(cleanCategory)) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select a valid fee category.' });
    }
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount < 0) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Fee amount must be a valid non-negative number.',
      });
    }
    if (!ALLOWED_FEE_LEVELS.has(cleanLevel)) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select a valid fee level.' });
    }
    if (cleanCategory === 'Tuition' && !programmeId) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Tuition fee schedules must be linked to a specific academic programme.',
      });
    }
    if (programmeId && !(state.programmes || []).some((p: any) => p.id === String(programmeId))) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'The selected programme does not exist.',
      });
    }

    const newFee = {
      id: `fee-${Date.now()}`,
      programmeId: programmeId ? String(programmeId) : null,
      title: cleanTitle,
      category: cleanCategory,
      level: cleanLevel,
      session: cleanSession,
      amount: numAmount,
    };
    if (!Array.isArray(state.feeSchedules)) state.feeSchedules = [];
    state.feeSchedules.push(newFee);
    db.saveState();
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, feeSchedule: newFee });
  }
);

apiRouter.put(
  '/finance/fee-schedules/:feeId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    return res.status(409).json({
      success: false,
      message: 'Legacy fee schedules are read-only. Manage fees through Fee Items and Fee Schedules.',
    });
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy fee schedule editing')) return;
    const feeId = String(req.params.feeId || '');
    const state = db.getState();
    const fee = (state.feeSchedules || []).find((f: any) => f.id === feeId);
    if (!fee) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Fee schedule item not found.' });
    }

    const body = req.body || {};
    const updated: Record<string, any> = { ...fee };

    if ('title' in body && body.title !== undefined && body.title !== null) {
      updated.title = String(body.title).trim();
    }
    if ('category' in body && body.category !== undefined && body.category !== null) {
      const cat = String(body.category).trim();
      if (!ALLOWED_FEE_CATS.has(cat)) {
        res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select a valid fee category.' });
      }
      updated.category = cat;
    }
    if ('level' in body && body.level !== undefined && body.level !== null) {
      updated.level = String(body.level).trim();
    }
    if ('session' in body && body.session !== undefined && body.session !== null) {
      updated.session = String(body.session).trim();
    }
    if ('programmeId' in body) {
      updated.programmeId = body.programmeId ? String(body.programmeId) : null;
    }
    if ('amount' in body && body.amount !== undefined && body.amount !== null) {
      updated.amount = body.amount;
    }

    if (!updated.title) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Fee title cannot be empty.' });
    }
    if (!updated.category) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Fee category cannot be empty.' });
    }
    if (!updated.session) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Academic session cannot be empty.' });
    }
    if (!ALLOWED_FEE_LEVELS.has(String(updated.level || 'All'))) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Select a valid fee level.' });
    }
    const amt = Number(updated.amount);
    if (!Number.isFinite(amt) || amt < 0) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Fee amount must be a valid non-negative number.',
      });
    }
    updated.amount = amt;
    if (updated.category === 'Tuition' && !updated.programmeId) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Tuition fee schedules must be linked to a specific academic programme.',
      });
    }
    if (
      updated.programmeId &&
      !(state.programmes || []).some((p: any) => p.id === updated.programmeId)
    ) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'The selected programme does not exist.',
      });
    }

    Object.assign(fee, updated);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, feeSchedule: fee });
  }
);

apiRouter.delete(
  '/finance/fee-schedules/:feeId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    return res.status(409).json({
      success: false,
      message: 'Legacy fee schedules are read-only. Manage fees through Fee Items and Fee Schedules.',
    });
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy fee schedule deletion')) return;
    const feeId = String(req.params.feeId || '');
    const schedules = db.getState().feeSchedules || [];
    const idx = schedules.findIndex((f: any) => f.id === feeId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Fee schedule item not found.' });
    }
    schedules.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Fee item deleted.' });
  }
);

apiRouter.get('/finance/invoices', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (
    user.role !== 'STUDENT' &&
    !['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'BURSAR'].includes(user.role)
  ) {
    return res.status(403).json({
      success: false,
      message: 'You do not have permission to view the fee ledger.',
    });
  }
  const state = db.getState();
  let invoices = state.invoices || [];
  if (user.role === 'STUDENT') {
    const student = (state.students || []).find((s: any) => s.userId === user.id);
    const sid = student ? student.id : null;
    invoices = invoices.filter((i: any) => i.studentId === sid);
  } else if (req.query.studentId) {
    const sid = String(req.query.studentId);
    invoices = invoices.filter((i: any) => i.studentId === sid);
  }
  return res.json({ success: true, invoices });
});

apiRouter.post('/finance/pay', authenticateToken, paymentProviderUnavailable);

apiRouter.post('/finance/pay-acceptance', authenticateToken, paymentProviderUnavailable);

apiRouter.get('/finance/my-fee-summary', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const state = db.getState();
  const student = (state.students || []).find((s: any) => s.userId === user.id);
  if (!student) {
    res.status(404);
    return await sendJsonAfterPersistence(res, { success: false, message: 'Student profile not found.' });
  }

  if (db.getDatabaseAdapter() === 'mysql') {
    try {
      const [obligations, history] = await Promise.all([
        getStudentFeesPg(String(student.id)),
        getStudentPaymentHistoryPg(String(student.id)),
      ]);
      const obligationItems = (obligations as any[]).map((row) => {
        const amountDue=Number(row.amount_due),amountPaid=Number(row.amount_paid),balanceRemaining=Number(row.balance);
        if (![amountDue,amountPaid,balanceRemaining].every(Number.isFinite)) throw new Error('MySQL returned an invalid fee obligation amount.');
        return {
          id:String(row.id),sourceType:'OBLIGATION' as const,sourceId:String(row.id),
          title:String(row.fee_name_snapshot),category:String(row.fee_category_snapshot),feeCode:row.fee_code?String(row.fee_code):undefined,
          session:String(row.session),level:String(row.level),dueDate:row.due_date||undefined,
          isCompulsory:String(row.fee_category_snapshot)==='COMPULSORY',
          amountDue,amountPaid,amountWaived:0,balanceRemaining,
          status:balanceRemaining<=0?'PAID':amountPaid>0?'PARTIAL':'UNPAID',
        };
      });
      const items=obligationItems;
      const outstandingItems=items.filter(item=>item.balanceRemaining>0);
      const paidItems=items.filter(item=>item.balanceRemaining<=0);
      const outstandingCompulsoryItems=outstandingItems.filter(item=>item.isCompulsory);
      const totalApplicableAll=items.reduce((n,item)=>n+item.amountDue,0);
      const totalPaidAll=items.reduce((n,item)=>n+item.amountPaid,0);
      const totalOutstandingAll=outstandingItems.reduce((n,item)=>n+item.balanceRemaining,0);
      const compulsory=items.filter(item=>item.isCompulsory);
      const totalApplicableCompulsory=compulsory.reduce((n,item)=>n+item.amountDue,0);
      const totalPaidCompulsory=compulsory.reduce((n,item)=>n+item.amountPaid,0);
      const totalOutstandingCompulsory=outstandingCompulsoryItems.reduce((n,item)=>n+item.balanceRemaining,0);
      const allocations=(history as any).allocations||[];
      const payments=((history as any).payments||[]).map((payment:any)=>({
        id:String(payment.id),reference:String(payment.notes||payment.receipt_number||payment.id),
        invoiceId:'',feeItemId:undefined,feeTitle:'Student Fee Payment',
        studentId:String(payment.student_id),amount:Number(payment.amount),
        channel:String(payment.method),status:'VERIFIED',providerReference:String(payment.notes||payment.receipt_number||payment.id),
        paidAt:payment.recorded_at instanceof Date?payment.recorded_at.toISOString():String(payment.recorded_at||''),
        verifiedBy:String(payment.recorded_by||''),
        allocations:allocations.filter((a:any)=>String(a.payment_id)===String(payment.id)).map((a:any)=>({obligationId:String(a.obligation_id),feeTitle:String(a.fee_name_snapshot),amount:Number(a.amount_allocated)})),
      }));
      const acceptanceObligation=obligationItems.find(item=>item.feeCode==='ACCEPTANCE_FEE');
      const acceptanceFeePaid=Boolean(acceptanceObligation&&acceptanceObligation.balanceRemaining<=0);
      const acceptanceFeeAmount=acceptanceObligation?.amountDue||0;
      const summary={
        studentId:String(student.id),session:String(student.progressionSession||state.settings?.currentSession||''),
        level:String(student.level||''),items,paidItems,outstandingItems,outstandingCompulsoryItems,
        totalApplicableAll,totalPaidAll,totalWaivedAll:0,totalOutstandingAll,
        totalApplicableCompulsory,totalPaidCompulsory,totalWaivedCompulsory:0,totalOutstandingCompulsory,
        acceptanceFeePaid,acceptanceFeeAmount,idCardEligible:acceptanceFeePaid&&totalOutstandingCompulsory<=0,
        payments,pendingPayments:[],totalPendingVerification:0,waivers:[],reconciliationNotes:[],
      };
      return await sendJsonAfterPersistence(res, {success:true,summary});
    } catch(error) {
      console.error('[EDOCASTI] Relational student fee summary failed:',error instanceof Error?error.message:'Unknown error');
      res.status(503); return await sendJsonAfterPersistence(res, {success:false,code:'RELATIONAL_FEE_SUMMARY_UNAVAILABLE',message:'Your relational fee ledger is temporarily unavailable. No payment status was changed.'});
    }
  }

  const rec = reconcileStudentInvoicesAndPayments(state, student);
  if (rec.changed) db.saveState();

  let summaryState = state;

  if (db.getDatabaseAdapter() === 'sqlite') {
    const relationalObligations = db.withSqliteDatabase((database) =>
      listSqliteStudentFeeObligations(database, String(student.id))
    );

    const obligationsById = new Map<string, any>();

    for (const obligation of state.studentFeeObligations || []) {
      if (obligation && obligation.id) {
        obligationsById.set(String(obligation.id), obligation);
      }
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
  return await sendJsonAfterPersistence(res, { success: true, summary });
});

apiRouter.get(
  '/finance/students/:studentId/fee-summary',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const studentId = String(req.params.studentId || '');
    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === studentId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (rec.changed) db.saveState();
    if (db.getDatabaseAdapter() === 'mysql') {
      try {
        const [obligations, history] = await Promise.all([
          getStudentFeesPg(String(student.id)),
          getStudentPaymentHistoryPg(String(student.id)),
        ]);
        const items = (obligations as any[]).map((row) => {
          const amountDue = Number(row.amount_due);
          const amountPaid = Number(row.amount_paid);
          const balanceRemaining = Number(row.balance);
          if (![amountDue, amountPaid, balanceRemaining].every(Number.isFinite)) {
            throw new Error('MySQL returned an invalid fee obligation amount.');
          }
          return {
            id: String(row.id), sourceType: 'OBLIGATION', sourceId: String(row.id),
            title: String(row.fee_name_snapshot), category: String(row.fee_category_snapshot),
            feeCode: row.fee_code ? String(row.fee_code) : undefined,
            session: String(row.session), level: String(row.level), dueDate: row.due_date || undefined,
            isCompulsory: String(row.fee_category_snapshot) === 'COMPULSORY',
            amountDue, amountPaid, amountWaived: 0, balanceRemaining,
            status: balanceRemaining <= 0 ? 'PAID' : amountPaid > 0 ? 'PARTIAL' : 'UNPAID',
          };
        });
        const outstandingItems = items.filter((item) => item.balanceRemaining > 0);
        const paidItems = items.filter((item) => item.balanceRemaining <= 0);
        const outstandingCompulsoryItems = outstandingItems.filter((item) => item.isCompulsory);
        const compulsoryItems = items.filter((item) => item.isCompulsory);
        const totalApplicableAll = items.reduce((sum, item) => sum + item.amountDue, 0);
        const totalPaidAll = items.reduce((sum, item) => sum + item.amountPaid, 0);
        const totalOutstandingAll = outstandingItems.reduce((sum, item) => sum + item.balanceRemaining, 0);
        const totalApplicableCompulsory = compulsoryItems.reduce((sum, item) => sum + item.amountDue, 0);
        const totalPaidCompulsory = compulsoryItems.reduce((sum, item) => sum + item.amountPaid, 0);
        const totalOutstandingCompulsory = outstandingCompulsoryItems.reduce((sum, item) => sum + item.balanceRemaining, 0);
        const allocations = (history as any).allocations || [];
        const payments = ((history as any).payments || []).map((payment: any) => ({
          id: String(payment.id), reference: String(payment.notes || payment.receipt_number || payment.id),
          invoiceId: '', feeItemId: undefined, feeTitle: 'Student Fee Payment',
          studentId: String(payment.student_id), amount: Number(payment.amount), channel: String(payment.method),
          status: 'VERIFIED', providerReference: String(payment.notes || payment.receipt_number || payment.id),
          paidAt: payment.recorded_at instanceof Date ? payment.recorded_at.toISOString() : String(payment.recorded_at || ''),
          verifiedBy: String(payment.recorded_by || ''),
          allocations: allocations.filter((a: any) => String(a.payment_id) === String(payment.id)).map((a: any) => ({
            obligationId: String(a.obligation_id), feeTitle: String(a.fee_name_snapshot), amount: Number(a.amount_allocated),
          })),
        }));
        const acceptance = items.find((item) => item.feeCode === 'ACCEPTANCE_FEE');
        const summary = {
          studentId: String(student.id), session: String(student.progressionSession || state.settings?.currentSession || ''),
          level: String(student.level || ''), items, paidItems, outstandingItems, outstandingCompulsoryItems,
          totalApplicableAll, totalPaidAll, totalWaivedAll: 0, totalOutstandingAll,
          totalApplicableCompulsory, totalPaidCompulsory, totalWaivedCompulsory: 0, totalOutstandingCompulsory,
          acceptanceFeePaid: Boolean(acceptance && acceptance.balanceRemaining <= 0),
          acceptanceFeeAmount: acceptance?.amountDue || 0,
          idCardEligible: Boolean(acceptance && acceptance.balanceRemaining <= 0) && totalOutstandingCompulsory <= 0,
          payments, pendingPayments: [], totalPendingVerification: 0, waivers: [], reconciliationNotes: [],
        };
        return await sendJsonAfterPersistence(res, { success: true, summary });
      } catch (error) {
        console.error('[EDOCASTI] Relational staff fee summary failed:', error instanceof Error ? error.message : 'Unknown error');
        res.status(503);
        return await sendJsonAfterPersistence(res, { success: false, code: 'RELATIONAL_FEE_SUMMARY_UNAVAILABLE', message: 'The student fee ledger is temporarily unavailable. No financial status was changed.' });
      }
    }
    const summary = buildStudentFeeSummary(state, student);
    return await sendJsonAfterPersistence(res, { success: true, summary });
  }
);

apiRouter.put(
  '/finance/students/:studentId/fee-items/:feeItemId/status-correction',
  authenticateToken,
  requireRoles('SUPER_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy fee status correction')) return;
    const studentId = String(req.params.studentId || '').trim();
    const feeItemId = String(req.params.feeItemId || '').trim();
    const body = req.body || {};
    const status = String(body.status || '').trim().toUpperCase();
    const reason = String(body.reason || '').trim();

    if (
      !studentId ||
      !feeItemId ||
      status !== 'UNPAID' ||
      reason.length < 3
    ) {
      res.status(400);
      return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'PAYMENT_VERIFICATION_REQUIRED',
        message: 'Administrative correction may only reopen a fee as UNPAID. A fee can become PAID only through a verified payment settlement.',
      });
    }

    if (db.getDatabaseAdapter() === 'postgres') {
      const obligationId = String(body.obligationId || '').trim();
      if (!obligationId) {
        return res.status(400).json({
          success: false,
          code: 'FEE_OBLIGATION_ID_REQUIRED',
          message: 'The exact fee obligation ID is required for a PostgreSQL reset. No financial status was changed.',
        });
      }
      const actor = req.user!;
      try {
        const result = await resetPostgresFeeObligation({
          studentId,
          obligationId,
          feeItemId,
          reason,
          actorUserId: String(actor.id),
          correctedBy: `${actor.fullName || actor.email || actor.id} (${actor.role})`,
          ipAddress: clientIp(req),
        });
        return res.status(201).json({
          success: true,
          correction: result.correction,
          obligation: result.obligation,
          abandonedPaymentReferences: result.abandonedPaymentReferences,
          summaryRefreshRequired: true,
        });
      } catch (error: any) {
        const statusCode = Number(error?.statusCode);
        return res.status(statusCode >= 400 && statusCode < 500 ? statusCode : 503).json({
          success: false,
          code: error?.code || 'POSTGRES_FEE_CORRECTION_FAILED',
          message: error instanceof Error
            ? error.message
            : 'The fee correction could not be completed. No financial status was changed.',
        });
      }
    }

    const state = db.getState();
    const student = (state.students || []).find(
      (s: any) => String(s.id) === studentId
    );

    if (!student) {
      res.status(404);
      return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Student not found.',
      });
    }

    const summary = buildStudentFeeSummary(state, student);
    const targetItem = summary.items.find(
      (item) => String(item.id) === feeItemId
    );

    if (!targetItem) {
      res.status(404);
      return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Fee item not found on this student ledger.',
      });
    }

    const actor = req.user!;
    const correctedAt = utcNowIso();
    const previousAmountPaid = Number(targetItem.amountPaid || 0);
    const previousAmountWaived = Number(targetItem.amountWaived || 0);
    const previousBalance = Number(targetItem.balanceRemaining || 0);
    const abandonedPaymentReferences: string[] = [];
    let resetObligationId: string | null = null;

    if (status === 'UNPAID') {
      // Reopen the ledger balance without deleting or modifying any payment or allocation history.
      if (targetItem.sourceType === 'OBLIGATION') {
        const obligation = (state.studentFeeObligations || []).find(
          (item: any) => String(item.id) === String(targetItem.sourceId) &&
            String(item.studentId ?? item.student_id) === studentId
        );
        if (!obligation) {
          res.status(409);
          return await sendJsonAfterPersistence(res, {
            success: false,
            message: 'The underlying student fee obligation could not be reopened safely.',
          });
        }
        resetObligationId = String(obligation.id);
        const amountDue = Number(obligation.amountDue ?? obligation.amount_due);
        if (!Number.isFinite(amountDue) || amountDue <= 0) {
          res.status(409);
          return await sendJsonAfterPersistence(res, {
            success: false,
            message: 'The configured obligation amount is invalid; no reset was applied.',
          });
        }
        if ('amount_due' in obligation) obligation.amount_due = amountDue;
        else obligation.amountDue = amountDue;
        if ('amount_paid' in obligation) obligation.amount_paid = 0;
        else obligation.amountPaid = 0;
        obligation.balance = amountDue;
        obligation.status = 'UNPAID';
        obligation.lastAdminResetAt = correctedAt;
      } else if (targetItem.sourceType === 'INVOICE') {
        const invoice = (state.invoices || []).find(
          (item: any) => String(item.id) === String(targetItem.sourceId) &&
            String(item.studentId) === studentId
        );
        if (invoice) {
          invoice.amountPaid = 0;
          invoice.status = 'UNPAID';
          invoice.lastAdminResetAt = correctedAt;
        }
      } else if (targetItem.sourceType === 'ACCEPTANCE') {
        const configuredAcceptanceAmount = Number(resolveAcceptanceFeeAmount(state, student));
        if (!Number.isFinite(configuredAcceptanceAmount) || configuredAcceptanceAmount <= 0) {
          res.status(409);
          return await sendJsonAfterPersistence(res, {
            success: false,
            message: 'The configured acceptance-fee amount is unavailable; no reset was applied.',
          });
        }
        targetItem.amountDue = configuredAcceptanceAmount;
        const acceptanceObligations = (state.studentFeeObligations || []).filter(
          (item: any) =>
            String(item.studentId ?? item.student_id) === studentId &&
            String(item.source || '').toUpperCase() === 'ADMISSION' &&
            /acceptance/i.test(String(item.feeNameSnapshot ?? item.fee_name_snapshot ?? item.title ?? ''))
        );
        if (acceptanceObligations.length > 1) {
          res.status(409);
          return await sendJsonAfterPersistence(res, {
            success: false,
            message: 'Multiple admission acceptance-fee obligations exist; no reset was applied.',
          });
        }
        if (acceptanceObligations.length === 1) {
          const obligation = acceptanceObligations[0];
          const amountDue = Number(obligation.amountDue ?? obligation.amount_due);
          if (!Number.isFinite(amountDue) || amountDue <= 0 ||
              Math.abs(amountDue - configuredAcceptanceAmount) > 0.001) {
            res.status(409);
            return await sendJsonAfterPersistence(res, {
              success: false,
              message: 'The acceptance-fee obligation does not match the configured fee amount; no reset was applied.',
            });
          }
          resetObligationId = String(obligation.id);
          if ('amount_paid' in obligation) obligation.amount_paid = 0;
          else obligation.amountPaid = 0;
          obligation.balance = amountDue;
          obligation.status = 'UNPAID';
          obligation.lastAdminResetAt = correctedAt;
        }
        student.acceptanceFeePaid = false;
        student.acceptanceFeeAmount = Number(targetItem.amountDue);
        for (const application of state.applications || []) {
          if (String(application.userId) === String(student.userId)) {
            application.acceptanceFeePaid = false;
          }
        }
        const acceptanceInvoice = (state.invoices || []).find(
          (item: any) => String(item.id) === String(targetItem.invoiceId) &&
            String(item.studentId) === studentId &&
            /acceptance/i.test(String(item.title || '')) &&
            !/consolidated/i.test(String(item.title || ''))
        );
        if (acceptanceInvoice) {
          acceptanceInvoice.amountPaid = 0;
          acceptanceInvoice.status = 'UNPAID';
          acceptanceInvoice.lastAdminResetAt = correctedAt;
        }
      }

      for (const payment of state.payments || []) {
        const matchesFee = String(payment.feeItemId || '') === feeItemId;
        const matchesObligation = Boolean(resetObligationId) &&
          String(payment.obligationId || '') === String(resetObligationId);
        const matchesInvoice = Boolean(targetItem.invoiceId) &&
          String(payment.invoiceId || '') === String(targetItem.invoiceId);
        if (
          String(payment.studentId) === studentId &&
          String(payment.status || '').toUpperCase() === 'PENDING' &&
          (matchesFee || matchesObligation || matchesInvoice)
        ) {
          payment.status = 'ABANDONED';
          payment.failureReason = 'ADMINISTRATIVE_FEE_RESET';
          payment.updatedAt = correctedAt;
          if (payment.reference) abandonedPaymentReferences.push(String(payment.reference));
        }
      }
    }

    const resultingBalance = status === 'UNPAID' ? Number(targetItem.amountDue || 0) : 0;
    const correction = {
      id: `fsc-${Date.now()}-${randomInt(100, 999)}`,
      studentId,
      feeItemId,
      feeTitle: targetItem.title,
      sourceType: targetItem.sourceType,
      sourceId: targetItem.sourceId,
      previousStatus: targetItem.status,
      newStatus: status,
      status,
      previousAmountPaid,
      newAmountPaid: status === 'UNPAID' ? 0 : Number(targetItem.amountDue || 0),
      previousAmountWaived,
      newAmountWaived: status === 'UNPAID' ? 0 : previousAmountWaived,
      previousBalance,
      newBalance: resultingBalance,
      reason,
      correctedBy: `${actor.fullName || actor.email || actor.id} (${actor.role})`,
      correctedByUserId: actor.id,
      correctedAt,
      abandonedPaymentReferences,
    };

    if (!Array.isArray(state.feeStatusCorrections)) {
      state.feeStatusCorrections = [];
    }

    state.feeStatusCorrections.unshift(correction);
    db.saveState();

    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: status === 'UNPAID' ? 'FEE_OBLIGATION_RESET_TO_UNPAID' : 'FEE_STATUS_ADMIN_CORRECTED',
      resource: 'FINANCE',
      details: {
        correctionId: correction.id,
        studentId,
        feeItemId,
        feeTitle: targetItem.title,
        sourceType: targetItem.sourceType,
        sourceId: targetItem.sourceId,
        previousStatus: targetItem.status,
        newStatus: status,
        previousAmountPaid,
        newAmountPaid: correction.newAmountPaid,
        previousAmountWaived,
        newAmountWaived: correction.newAmountWaived,
        previousBalance,
        newBalance: resultingBalance,
        abandonedPaymentReferences,
        reason,
        correctedAt,
      },
      ipAddress: clientIp(req),
    });

    res.status(201);
    return await sendJsonAfterPersistence(res, {
      success: true,
      correction,
      summary: buildStudentFeeSummary(state, student),
    });
  }
);

apiRouter.post('/finance/pay-item', authenticateToken, paymentProviderUnavailable);

apiRouter.post('/finance/pay-consolidated', authenticateToken, paymentProviderUnavailable);

apiRouter.get(
  '/finance/waivers',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'BURSAR'),
  (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const waivers = syncFeeWaiverCollection(state);
    const studentId = req.query.studentId as string | undefined;
    const filtered = studentId ? waivers.filter((w: any) => w.studentId === studentId) : waivers;
    return res.json({ success: true, waivers: filtered });
  }
);

apiRouter.post(
  '/finance/waivers',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy fee waiver creation')) return;
    const body = req.body || {};
    const studentId = String(body.studentId || '').trim();
    const feeItemId = String(body.feeItemId || '').trim();
    const reason = String(body.reason || '').trim();
    const amount = Number(body.amount);

    if (!studentId || !feeItemId || !Number.isFinite(amount) || amount <= 0 || reason.length < 3) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Student, fee item, positive waiver amount, and reason are required.',
      });
    }

    const state = db.getState();
    const student = (state.students || []).find((s: any) => s.id === studentId);
    if (!student) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Student not found.' });
    }
    const summary = buildStudentFeeSummary(state, student);
    const targetItem = summary.items.find((i) => i.id === feeItemId);
    if (!targetItem) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Fee item not found on this student ledger.' });
    }
    if (targetItem.balanceRemaining <= 0) {
      res.status(409); return await sendJsonAfterPersistence(res, { success: false, message: 'Fee item already has zero remaining balance.' });
    }

    const actor = req.user!;
    const waivers = syncFeeWaiverCollection(state);
    const waiverAmount = Math.min(amount, targetItem.balanceRemaining);
    const waiver = {
      id: `waiv-${Date.now()}-${randomInt(100, 999)}`,
      studentId,
      feeItemId,
      feeTitle: targetItem.title,
      amount: waiverAmount,
      reason,
      grantedBy: `${actor.fullName} (${actor.role})`,
      grantedAt: utcNowIso(),
      isActive: true,
    };
    waivers.unshift(waiver);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'FEE_WAIVER_GRANTED',
      resource: 'FINANCE',
      details: { waiverId: waiver.id, studentId, feeItemId, amount: waiverAmount, reason },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, {
      success: true,
      waiver,
      summary: buildStudentFeeSummary(state, student),
    });
  }
);

apiRouter.delete(
  '/finance/waivers/:waiverId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy fee waiver deletion')) return;
    const waiverId = String(req.params.waiverId || '');
    const state = db.getState();
    const waivers = syncFeeWaiverCollection(state);
    const waiver = waivers.find((w: any) => w.id === waiverId);
    if (!waiver) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Waiver record not found.' });
    }
    const actor = req.user!;
    waiver.isActive = false;
    waiver.revokedBy = `${actor.fullName} (${actor.role})`;
    waiver.revokedAt = utcNowIso();
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'FEE_WAIVER_REVOKED',
      resource: 'FINANCE',
      details: { waiverId, studentId: waiver.studentId, feeItemId: waiver.feeItemId },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, message: 'Fee waiver revoked.' });
  }
);

apiRouter.get(
  '/finance/payments',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  (_req: AuthenticatedRequest, res: Response) => {
    const payments = (db.getState().payments || []).map((payment: any) => {
      if (payment.provider !== 'Paystack') return payment;
      const {
        authorizationUrl: _authorizationUrl,
        accessCode: _accessCode,
        email: _email,
        ...safePayment
      } = payment;
      return safePayment;
    });
    return res.json({ success: true, payments });
  }
);
apiRouter.put(
  '/finance/payments/:payId/receipt-details',
  authenticateToken,
  requireRoles('SUPER_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy payment receipt editing')) return;
    const payId = String(req.params.payId || '');
    const body = req.body || {};

    const allowedFields = new Set([
      'studentName',
      'matricNumber',
      'feeDescription',
      'payerName',
      'reason',
    ]);

    const unexpectedFields = Object.keys(body).filter(
      (key) => !allowedFields.has(key)
    );

    if (unexpectedFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Unexpected receipt correction fields were supplied.',
      });
    }

    const studentName =
      typeof body.studentName === 'string' ? body.studentName.trim() : '';
    const matricNumber =
      typeof body.matricNumber === 'string' ? body.matricNumber.trim() : '';
    const feeDescription =
      typeof body.feeDescription === 'string' ? body.feeDescription.trim() : '';
    const payerName =
      typeof body.payerName === 'string' ? body.payerName.trim() : '';
    const reason =
      typeof body.reason === 'string' ? body.reason.trim() : '';

    if (
      !studentName ||
      studentName.length > 200 ||
      matricNumber.length > 80 ||
      !feeDescription ||
      feeDescription.length > 255 ||
      payerName.length > 200 ||
      reason.length < 5 ||
      reason.length > 1000
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invalid receipt details or correction reason.',
      });
    }

    const state = db.getState();
    const payment = (state.payments || []).find(
      (item: any) => String(item.id) === payId
    );

    if (!payment) {
      return res.status(404).json({
        success: false,
        message: 'Payment transaction not found.',
      });
    }

    // Require evidence of verification. The endpoint does not alter
    // payment status, amount, provider, references or verification fields.
    const paymentStatus = String(payment.status || '').toUpperCase();
    const hasVerificationTimestamp = Boolean(
      payment.verifiedAt || payment.verified_at
    );

    if (
      !['VERIFIED', 'PAID'].includes(paymentStatus) ||
      !hasVerificationTimestamp
    ) {
      return res.status(409).json({
        success: false,
        message: 'Only verified and settled payments can have receipt details corrected.',
      });
    }

    const before = {
      studentName: payment.receiptDetails?.studentName || '',
      matricNumber: payment.receiptDetails?.matricNumber || '',
      feeDescription: payment.receiptDetails?.feeDescription || '',
      payerName: payment.receiptDetails?.payerName || '',
    };

    const after = {
      studentName,
      matricNumber,
      feeDescription,
      payerName,
    };

    const actor = req.user!;
    const now = utcNowIso();

    // Only the separate receipt metadata object is modified.
    payment.receiptDetails = {
      ...after,
      updatedAt: now,
      updatedBy: actor.id,
    };

    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'PAYMENT_RECEIPT_DETAILS_UPDATED',
      resource: 'PAYMENT',
      details: {
        paymentId: payment.id,
        transactionReference: payment.reference,
        reason,
        before,
        after,
        financialFieldsChanged: false,
      },
      ipAddress: clientIp(req),
    });

    return await sendJsonAfterPersistence(res, {
      success: true,
      message: 'Payment receipt details updated.',
      payment,
    });
  }
);


apiRouter.post(
  '/finance/invoices',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Manual legacy invoice creation')) return;
    const body = req.body || {};
    const { studentId, title, amount } = body;
    if (!studentId || !title || amount === undefined || amount === null) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Student, title, and amount are required.',
      });
    }
    const state = db.getState();
    const currentSession = state.settings?.currentSession || requireSetting(state, 'currentSession', 'Academic Session');
    const status = String(body.status || 'UNPAID').trim().toUpperCase();
    const numAmt = Number(amount);
    if (
      status !== 'UNPAID' ||
      Object.prototype.hasOwnProperty.call(body, 'amountPaid') ||
      !Number.isFinite(numAmt) ||
      numAmt <= 0
    ) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'PAYMENT_VERIFICATION_REQUIRED',
        message: 'Invoices must be created as UNPAID with a valid positive amount. Payment status is set only by verified settlement.',
      });
    }
    const inv = {
      id: `inv-${Date.now()}`,
      invoiceNumber: `INV/${currentSession.slice(0, 4)}/${randomInt(10000, 99999)}`,
      studentId,
      session: body.session || currentSession,
      title: String(title).trim(),
      amount: numAmt,
      amountPaid: 0,
      status,
      dueDate: body.dueDate || new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10),
      createdAt: utcNowIso(),
    };
    if (!Array.isArray(state.invoices)) state.invoices = [];
    state.invoices.unshift(inv);
    db.saveState();
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, invoice: inv });
  }
);

apiRouter.put(
  '/finance/invoices/:invId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy invoice editing')) return;
    const invId = String(req.params.invId || '');
    const inv = (db.getState().invoices || []).find((i: any) => i.id === invId);
    if (!inv) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Invoice not found.' });
    }
    const body = req.body || {};
    if (
      (body.status !== undefined && String(body.status).trim().toUpperCase() !== String(inv.status || 'UNPAID').trim().toUpperCase()) ||
      (body.amountPaid !== undefined && Number(body.amountPaid) !== Number(inv.amountPaid || 0))
    ) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'PAYMENT_VERIFICATION_REQUIRED',
        message: 'Invoice payment status and amount paid cannot be edited directly. They are updated only by verified payment settlement.',
      });
    }
    if (body.title !== undefined && body.title !== null) inv.title = String(body.title).trim();
    if (body.amount !== undefined && body.amount !== null) {
      const updatedAmount = Number(body.amount);
      if (!Number.isFinite(updatedAmount) || updatedAmount <= 0) {
        res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Invoice amount must be a valid positive number.' });
      }
      inv.amount = updatedAmount;
    }
    if (body.dueDate !== undefined && body.dueDate !== null) inv.dueDate = body.dueDate;
    if (body.session !== undefined && body.session !== null) inv.session = body.session;
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, invoice: inv });
  }
);

apiRouter.delete(
  '/finance/invoices/:invId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy invoice deletion')) return;
    const invId = String(req.params.invId || '');
    const invoices = db.getState().invoices || [];
    const idx = invoices.findIndex((item: any) => item.id === invId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Invoice not found.' });
    }
    const linkedPayments = (db.getState().payments || []).filter((payment: any) =>
      String(payment.invoiceId || '') === invId ||
      String(payment.feeItemId || '') === `invoice-${invId}`
    );
    const linkedDocuments = (db.getState().issuedDocuments || []).filter((doc: any) =>
      String(doc.invoiceId || '') === invId
    );
    if (linkedPayments.length > 0 || linkedDocuments.length > 0) {
      res.status(409); return await sendJsonAfterPersistence(res, {
        success: false,
        code: 'INVOICE_HAS_HISTORY',
        message: 'This invoice has payment attempts or issued-document history and cannot be deleted. Preserve the record and use an audited correction if needed.',
      });
    }
    invoices.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Invoice deleted.' });
  }
);

apiRouter.delete(
  '/finance/payments/:payId',
  authenticateToken,
  requireRoles('SUPER_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    if (rejectLegacyFinanceMutationOnMysql(res, 'Legacy payment deletion')) return;
    const payId = String(req.params.payId || '');
    const payments = db.getState().payments || [];
    const payment = payments.find((p: any) => String(p.id) === payId);
    if (!payment) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Payment not found.' });
    }
    res.status(409); return await sendJsonAfterPersistence(res, {
      success: false,
      code: 'PAYMENT_HISTORY_IMMUTABLE',
      message: 'Payment attempts and verified transaction records cannot be deleted. Preserve the audit trail and use an approved correction workflow.',
    });
  }
);

// ==================== ATTENDANCE ====================

apiRouter.get('/attendance', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (!['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'LECTURER'].includes(user.role)) {
    return res.status(403).json({
      success: false,
      message: 'You do not have permission to view attendance records.',
    });
  }
  const state = db.getState();
  let records = state.attendance || [];
  if (user.role === 'LECTURER') {
    const assigned = new Set(
      (state.courses || []).filter((c: any) => c.lecturerId === user.id).map((c: any) => c.id)
    );
    records = records.filter((r: any) => assigned.has(r.courseId));
  }
  const cid = req.query.courseId as string | undefined;
  if (cid) records = records.filter((r: any) => r.courseId === cid);
  return res.json({ success: true, attendance: records });
});

apiRouter.post(
  '/attendance',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { courseId, topic } = body;
    if (!courseId || !topic) {
      res.status(400); return await sendJsonAfterPersistence(res, { success: false, message: 'Course and topic are required.' });
    }

    const state = db.getState();
    const course = (state.courses || []).find((c: any) => c.id === courseId);
    if (!course) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Course not found.' });
    }
    const actor = req.user!;
    if (actor.role === 'LECTURER' && course.lecturerId !== actor.id) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only record attendance for courses assigned to you.',
      });
    }

    const records = body.records || [];
    const newSession = {
      id: `att-${Date.now()}`,
      courseId,
      lecturerId: actor.id,
      date: new Date().toISOString().slice(0, 10),
      type: body.type || 'Lecture',
      topic,
      records,
    };
    if (!Array.isArray(state.attendance)) state.attendance = [];
    state.attendance.unshift(newSession);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'ATTENDANCE_SESSION_RECORDED',
      resource: 'ATTENDANCE',
      details: { courseId, topic, attendeesCount: records.length },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, session: newSession });
  }
);

apiRouter.put(
  '/attendance/:attId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER', 'HOD'),
  async (req: AuthenticatedRequest, res: Response) => {
    const attId = String(req.params.attId || '');
    const session = (db.getState().attendance || []).find((a: any) => a.id === attId);
    if (!session) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Attendance session not found.' });
    }
    if (req.user!.role === 'LECTURER' && session.lecturerId !== req.user!.id) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'You can only update attendance sessions you recorded.',
      });
    }
    const body = req.body || {};
    if (body.topic !== undefined && body.topic !== null) session.topic = String(body.topic).trim();
    if (body.type !== undefined && body.type !== null) session.type = body.type;
    if (body.date !== undefined && body.date !== null) session.date = body.date;
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, session });
  }
);

apiRouter.delete(
  '/attendance/:attId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const attId = String(req.params.attId || '');
    const attendance = db.getState().attendance || [];
    const idx = attendance.findIndex((a: any) => a.id === attId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Attendance session not found.' });
    }
    attendance.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Attendance session deleted.' });
  }
);

// ==================== SUPPORT TICKETS ====================

apiRouter.get('/support', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const role = user.role;
  let tickets = db.getState().supportTickets || [];
  if (role === 'STUDENT' || role === 'APPLICANT') {
    tickets = tickets.filter((t: any) => t.userId === user.id);
  } else if (role === 'BURSAR') {
    tickets = tickets.filter((t: any) => t.category === 'Bursary & Payments');
  } else if (role === 'ADMISSIONS_OFFICER') {
    tickets = tickets.filter((t: any) => t.category === 'Admissions');
  } else if (role === 'REGISTRAR') {
    tickets = tickets.filter(
      (t: any) => t.category === 'Course Registration' || t.category === 'Results'
    );
  } else if (!['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'].includes(role)) {
    return res.status(403).json({
      success: false,
      message: 'You do not have permission to view support queues.',
    });
  }
  return res.json({ success: true, tickets });
});

apiRouter.post('/support', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const body = req.body || {};
  const { subject, message } = body;
  if (!subject || !message) {
    res.status(400); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'Subject and message are required.',
    });
  }

  const state = db.getState();
  if (!Array.isArray(state.supportTickets)) state.supportTickets = [];
  const tickets = state.supportTickets;
  const ticketNumber = `TKT-${new Date().getUTCFullYear()}-${String(tickets.length + 42).padStart(4, '0')}`;
  const category = body.category || 'Admissions';
  const ticket = {
    id: `tkt-${Date.now()}`,
    ticketNumber,
    userId: user.id,
    userName: user.fullName,
    userEmail: user.email,
    subject: String(subject).trim(),
    category,
    priority: body.priority || 'MEDIUM',
    status: 'OPEN',
    messages: [
      {
        sender: user.fullName,
        role: user.role,
        message: String(message).trim(),
        timestamp: utcNowIso(),
      },
    ],
    createdAt: utcNowIso(),
  };
  tickets.unshift(ticket);
  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: 'SUPPORT_TICKET_CREATED',
    resource: 'SUPPORT',
    details: { ticketNumber, category, subject },
    ipAddress: clientIp(req),
  });
  res.status(201); return await sendJsonAfterPersistence(res, { success: true, ticket });
});

apiRouter.post('/support/:ticketId/reply', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const ticketId = String(req.params.ticketId || '');
  const message = String((req.body || {}).message || '');
  const user = req.user!;
  const ticket = (db.getState().supportTickets || []).find((t: any) => t.id === ticketId);
  if (!ticket) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Ticket not found.' });
  }

  const supportRoles = new Set([
    'SUPER_ADMIN',
    'INSTITUTION_ADMIN',
    'RECTOR',
    'REGISTRAR',
    'ADMISSIONS_OFFICER',
    'BURSAR',
  ]);
  if (ticket.userId !== user.id && !supportRoles.has(user.role)) {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'You can only reply to your own ticket or an authorized support queue.',
    });
  }
  if (ticket.userId !== user.id && user.role === 'BURSAR' && ticket.category !== 'Bursary & Payments') {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'This ticket is outside the Bursar support queue.',
    });
  }
  if (ticket.userId !== user.id && user.role === 'ADMISSIONS_OFFICER' && ticket.category !== 'Admissions') {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'This ticket is outside the Admissions support queue.',
    });
  }
  if (
    ticket.userId !== user.id &&
    user.role === 'REGISTRAR' &&
    ticket.category !== 'Course Registration' &&
    ticket.category !== 'Results'
  ) {
    res.status(403); return await sendJsonAfterPersistence(res, {
      success: false,
      message: 'This ticket is outside the Registry support queue.',
    });
  }

  if (!Array.isArray(ticket.messages)) ticket.messages = [];
  ticket.messages.push({
    sender: user.fullName,
    role: user.role,
    message: message.trim(),
    timestamp: utcNowIso(),
  });
  if (user.role !== 'STUDENT' && user.role !== 'APPLICANT' && ticket.status === 'OPEN') {
    ticket.status = 'IN_PROGRESS';
  }
  db.saveState();
  return await sendJsonAfterPersistence(res, { success: true, ticket });
});

apiRouter.patch(
  '/support/:ticketId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'ADMISSIONS_OFFICER', 'BURSAR'),
  async (req: AuthenticatedRequest, res: Response) => {
    const ticketId = String(req.params.ticketId || '');
    const ticket = (db.getState().supportTickets || []).find((t: any) => t.id === ticketId);
    if (!ticket) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Ticket not found.' });
    }
    const role = req.user!.role;
    if (role === 'BURSAR' && ticket.category !== 'Bursary & Payments') {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'This ticket is outside the Bursar support queue.',
      });
    }
    if (role === 'ADMISSIONS_OFFICER' && ticket.category !== 'Admissions') {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'This ticket is outside the Admissions support queue.',
      });
    }
    if (
      role === 'REGISTRAR' &&
      ticket.category !== 'Course Registration' &&
      ticket.category !== 'Results'
    ) {
      res.status(403); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'This ticket is outside the Registry support queue.',
      });
    }

    const body = req.body || {};
    if (body.status !== undefined && body.status !== null) ticket.status = body.status;
    if (body.priority !== undefined && body.priority !== null) ticket.priority = body.priority;
    if (body.subject !== undefined && body.subject !== null) ticket.subject = String(body.subject).trim();
    if (body.category !== undefined && body.category !== null) ticket.category = body.category;
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, ticket });
  }
);

apiRouter.delete(
  '/support/:ticketId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const ticketId = String(req.params.ticketId || '');
    const tickets = db.getState().supportTickets || [];
    const idx = tickets.findIndex((t: any) => t.id === ticketId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Ticket not found.' });
    }
    tickets.splice(idx, 1);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, message: 'Support ticket deleted.' });
  }
);

// ==================== AUDIT TRAIL & STATS ====================

apiRouter.get(
  '/audit',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  (req: AuthenticatedRequest, res: Response) => {
    const action = req.query.action as string | undefined;
    const search = req.query.search as string | undefined;
    const rawLimit = Number.parseInt(String(req.query.limit || '50'), 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;

    let logs = db.getState().auditLogs || [];
    if (action) logs = logs.filter((l: any) => l.action === action);
    if (search) {
      const q = String(search).toLowerCase();
      logs = logs.filter(
        (l: any) =>
          String(l.action || '').toLowerCase().includes(q) ||
          String(l.userEmail || '').toLowerCase().includes(q) ||
          String(l.resource || '').toLowerCase().includes(q)
      );
    }
    return res.json({ success: true, logs: logs.slice(0, limit) });
  }
);

apiRouter.get(
  '/dashboard/stats',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'),
  (_req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const staffCount = (state.users || []).filter((u: any) =>
      ['LECTURER', 'HOD', 'REGISTRAR', 'BURSAR'].includes(u.role)
    ).length;
    const totalRevenue = (state.payments || [])
      .filter((p: any) => p.status === 'VERIFIED')
      .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
    const pendingApps = (state.applications || []).filter((a: any) =>
      ['SUBMITTED', 'UNDER_REVIEW'].includes(a.status)
    ).length;
    const pendingRegs = (state.registrations || []).filter(
      (r: any) => r.status === 'SUBMITTED'
    ).length;

    return res.json({
      success: true,
      stats: {
        studentsCount: (state.students || []).length,
        applicantsCount: (state.applications || []).length,
        staffCount,
        coursesCount: (state.courses || []).length,
        totalRevenue,
        pendingApplications: pendingApps,
        pendingRegistrations: pendingRegs,
        departmentsCount: (state.departments || []).length,
        programmesCount: (state.programmes || []).length,
      },
    });
  }
);

// ==================== CMS: NEWS, SLIDES, PAGE CONTENT ====================

apiRouter.get('/cms/news', (req: AuthenticatedRequest, res: Response) => {
  const category = req.query.category as string | undefined;
  const status = req.query.status as string | undefined;
  const sliderOnly = req.query.sliderOnly as string | undefined;
  const search = req.query.search as string | undefined;

  let articles = [...(db.getState().newsArticles || [])];
  if (category && category !== 'ALL') {
    articles = articles.filter((a: any) => a.category === category);
  }
  if (status && status !== 'ALL') {
    articles = articles.filter((a: any) => a.status === status);
  }
  if (sliderOnly === 'true') {
    articles = articles.filter((a: any) => Boolean(a.isFeaturedInSlider) && a.status === 'PUBLISHED');
  }
  if (search) {
    const q = String(search).toLowerCase();
    articles = articles.filter(
      (a: any) =>
        String(a.title || '').toLowerCase().includes(q) ||
        String(a.summary || '').toLowerCase().includes(q) ||
        String(a.content || '').toLowerCase().includes(q) ||
        String(a.author || '').toLowerCase().includes(q)
    );
  }
  articles.sort((a: any, b: any) =>
    String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''))
  );
  return res.json({ success: true, articles });
});

apiRouter.get('/cms/news/:newsId', async (req: AuthenticatedRequest, res: Response) => {
  const newsId = String(req.params.newsId || '');
  const article = (db.getState().newsArticles || []).find(
    (a: any) => a.id === newsId || a.slug === newsId
  );
  if (!article) {
    res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Article not found.' });
  }
  article.views = Number(article.views || 0) + 1;
  db.saveState();
  return await sendJsonAfterPersistence(res, { success: true, article });
});

apiRouter.post(
  '/cms/news',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { title, summary, content } = body;
    if (!title || !summary || !content) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Title, summary, and content are required.',
      });
    }

    const slug = String(title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '')
      .slice(0, 80);
    const actor = req.user!;
    const newArticle = {
      id: `news-${Date.now()}`,
      title: String(title).trim(),
      slug: `${slug}-${randomInt(0, 999)}`,
      summary: String(summary).trim(),
      content: String(content).trim(),
      category: body.category || 'Academics',
      imageUrl: body.imageUrl || '',
      isFeaturedInSlider: Boolean(body.isFeaturedInSlider),
      status: body.status || 'PUBLISHED',
      author: body.author ? String(body.author).trim() : actor.fullName,
      publishedAt: utcNowIso(),
      views: 0,
    };
    const state = db.getState();
    if (!Array.isArray(state.newsArticles)) state.newsArticles = [];
    state.newsArticles.unshift(newArticle);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'NEWS_ARTICLE_CREATED',
      resource: 'CMS_NEWS',
      details: { articleId: newArticle.id, title: newArticle.title, status: newArticle.status },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, article: newArticle });
  }
);

apiRouter.put(
  '/cms/news/:newsId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const newsId = String(req.params.newsId || '');
    const article = (db.getState().newsArticles || []).find((a: any) => a.id === newsId);
    if (!article) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Article not found.' });
    }
    const body = req.body || {};
    if (body.title) article.title = String(body.title).trim();
    if (body.summary) article.summary = String(body.summary).trim();
    if (body.content) article.content = String(body.content).trim();
    if (body.category) article.category = body.category;
    if ('imageUrl' in body && body.imageUrl !== undefined && body.imageUrl !== null) {
      article.imageUrl = body.imageUrl;
    }
    if (
      'isFeaturedInSlider' in body &&
      body.isFeaturedInSlider !== undefined &&
      body.isFeaturedInSlider !== null
    ) {
      article.isFeaturedInSlider = Boolean(body.isFeaturedInSlider);
    }
    if (body.status) article.status = body.status;
    if (body.author) article.author = String(body.author).trim();

    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'NEWS_ARTICLE_UPDATED',
      resource: 'CMS_NEWS',
      details: { articleId: article.id, title: article.title },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, article });
  }
);

apiRouter.delete(
  '/cms/news/:newsId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const newsId = String(req.params.newsId || '');
    const articles = db.getState().newsArticles || [];
    const idx = articles.findIndex((a: any) => a.id === newsId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Article not found.' });
    }
    const [removed] = articles.splice(idx, 1);
    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'NEWS_ARTICLE_DELETED',
      resource: 'CMS_NEWS',
      details: { articleId: newsId, title: removed?.title },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, message: 'Article deleted successfully.' });
  }
);

apiRouter.patch(
  '/cms/news/:newsId/toggle-slider',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const newsId = String(req.params.newsId || '');
    const article = (db.getState().newsArticles || []).find((a: any) => a.id === newsId);
    if (!article) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Article not found.' });
    }
    article.isFeaturedInSlider = !Boolean(article.isFeaturedInSlider);
    db.saveState();
    return await sendJsonAfterPersistence(res, { success: true, isFeaturedInSlider: article.isFeaturedInSlider });
  }
);

apiRouter.get('/cms/slides', (req: AuthenticatedRequest, res: Response) => {
  let slides = [...(db.getState().sliderSlides || [])];
  if (req.query.activeOnly === 'true') {
    slides = slides.filter((s: any) => Boolean(s.isActive));
  }
  slides.sort((a: any, b: any) => Number(a.order || 0) - Number(b.order || 0));
  return res.json({ success: true, slides });
});

apiRouter.post(
  '/cms/slides',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const { title, subtitle } = body;
    if (!title || !subtitle) {
      res.status(400); return await sendJsonAfterPersistence(res, {
        success: false,
        message: 'Title and subtitle are required.',
      });
    }

    const state = db.getState();
    if (!Array.isArray(state.sliderSlides)) state.sliderSlides = [];
    const slides = state.sliderSlides;
    const newSlide = {
      id: `slide-${Date.now()}`,
      title: String(title).trim(),
      subtitle: String(subtitle).trim(),
      badge: body.badge || 'College Update',
      bgGradient: body.bgGradient || 'from-emerald-950 via-emerald-900 to-slate-950',
      accentColor: body.accentColor || 'amber-400',
      bgColor: body.bgColor || '',
      bgSecondaryColor: body.bgSecondaryColor || '',
      textColor: body.textColor || '',
      subtitleColor: body.subtitleColor || '',
      accentHex: body.accentHex || '',
      ctaBgColor: body.ctaBgColor || '',
      ctaTextColor: body.ctaTextColor || '',
      secondaryBtnBgColor: body.secondaryBtnBgColor || '',
      secondaryBtnTextColor: body.secondaryBtnTextColor || '',
      footerBarBgColor: body.footerBarBgColor || '',
      imageUrl: body.imageUrl || '',
      ctaText: body.ctaText || 'Learn More',
      ctaTab: body.ctaTab || 'public',
      ctaSubSection: body.ctaSubSection || 'overview',
      iconName: body.iconName || 'Sparkles',
      order: body.order !== undefined && body.order !== null ? Number.parseInt(String(body.order), 10) : slides.length + 1,
      isActive: body.isActive !== undefined && body.isActive !== null ? Boolean(body.isActive) : true,
    };
    slides.push(newSlide);
    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'HERO_SLIDE_CREATED',
      resource: 'CMS_SLIDER',
      details: { slideId: newSlide.id, title: newSlide.title },
      ipAddress: clientIp(req),
    });
    res.status(201); return await sendJsonAfterPersistence(res, { success: true, slide: newSlide });
  }
);

apiRouter.put(
  '/cms/slides/:slideId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const slideId = String(req.params.slideId || '');
    const slide = (db.getState().sliderSlides || []).find((s: any) => s.id === slideId);
    if (!slide) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Slide not found.' });
    }

    const body = req.body || {};
    for (const field of ['title', 'subtitle', 'badge', 'ctaText']) {
      if (body[field] !== undefined && body[field] !== null) {
        slide[field] = String(body[field]).trim();
      }
    }
    for (const field of [
      'bgGradient',
      'accentColor',
      'bgColor',
      'bgSecondaryColor',
      'textColor',
      'subtitleColor',
      'accentHex',
      'ctaBgColor',
      'ctaTextColor',
      'secondaryBtnBgColor',
      'secondaryBtnTextColor',
      'footerBarBgColor',
      'imageUrl',
      'ctaTab',
      'ctaSubSection',
      'iconName',
    ]) {
      if (field in body && body[field] !== undefined && body[field] !== null) {
        slide[field] = body[field];
      }
    }
    if (body.order !== undefined && body.order !== null) {
      slide.order = Number.parseInt(String(body.order), 10);
    }
    if (body.isActive !== undefined && body.isActive !== null) {
      slide.isActive = Boolean(body.isActive);
    }

    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'HERO_SLIDE_UPDATED',
      resource: 'CMS_SLIDER',
      details: { slideId: slide.id, title: slide.title },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, slide });
  }
);

apiRouter.delete(
  '/cms/slides/:slideId',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const slideId = String(req.params.slideId || '');
    const slides = db.getState().sliderSlides || [];
    const idx = slides.findIndex((s: any) => s.id === slideId);
    if (idx === -1) {
      res.status(404); return await sendJsonAfterPersistence(res, { success: false, message: 'Slide not found.' });
    }
    const [removed] = slides.splice(idx, 1);
    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'HERO_SLIDE_DELETED',
      resource: 'CMS_SLIDER',
      details: { slideId, title: removed?.title },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, message: 'Slide deleted successfully.' });
  }
);

apiRouter.get('/cms/page-content', (_req: AuthenticatedRequest, res: Response) => {
  return res.json({ success: true, pageContent: db.getState().pageContent || {} });
});

apiRouter.put(
  '/cms/page-content',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body || {};
    const state = db.getState();
    const updated = { ...(state.pageContent || {}), ...body };
    state.pageContent = updated;
    db.saveState();
    const actor = req.user!;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: 'PAGE_CONTENT_UPDATED',
      resource: 'CMS_PAGE_BUILDER',
      details: { updatedFields: Object.keys(body) },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, pageContent: updated });
  }
);

export default apiRouter;



apiRouter.patch(
  '/admissions/:appId/revert-to-submitted',
  authenticateToken,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'ADMISSIONS_OFFICER'),
  async (req: AuthenticatedRequest, res: Response) => {
    const appId = String(req.params.appId || '');
    const state = db.getState();
    const app = (state.applications || []).find((a: any) => a.id === appId);
    if (!app) {
      res.status(404);
      return await sendJsonAfterPersistence(res, { success: false, message: 'Application not found.' });
    }

    const matricNumber = app.admittedMatricNumber || app.matricNumber || app.studentMatricNumber || null;
    const previousAdmissionDecisionStatus = app.admissionDecisionStatus ?? null;
    const previousAdmissionDecisionAt = app.admissionDecisionAt ?? null;
    const previousAdmissionDecisionBy = app.admissionDecisionBy ?? null;

    const resetResult = resetApplicationAdmissionState(state, app, 'Submitted');

    db.saveState();
    db.logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'APPLICATION_REVERTED_TO_SUBMITTED',
      resource: 'APPLICATION',
      details: {
        applicationId: app.id,
        applicationNumber: app.applicationNumber,
        previousAdmissionDecisionStatus,
        previousAdmissionDecisionAt,
        previousAdmissionDecisionBy,
        resultingAdmissionDecisionStatus: null,
        previousMatricNumber: matricNumber,
        removedStudentMatrics: resetResult.removedMatrics,
        resetUserId: resetResult.resetUserId,
      },
      ipAddress: clientIp(req),
    });
    return await sendJsonAfterPersistence(res, { success: true, application: app });
  }
);



// Guest and authenticated applicant application-fee Paystack checkout.
// MySQL reads the amount from the Bursary Fee Catalogue; other adapters retain
// the legacy CMS setting until their fee catalogue migration is completed.
apiRouter.post(
  '/admissions/application-fee/paystack/initialize',
  async (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const body = req.body || {};
    const actor = await resolveOptionalUserFromReq(req, res);
    if (res.headersSent) return;
    const level = String(body.level || '');
    const email = String(body.email || actor?.email || '').trim().toLowerCase();
    if (!['Basic', 'ND', 'HND'].includes(level)) {
      return res.status(400).json({ success: false, message: 'Select a valid application certification level.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'A valid email address is required for Paystack checkout.' });
    }
    if (actor?.email && String(actor.email).trim().toLowerCase() !== email) {
      return res.status(400).json({ success: false, message: 'Use the email address associated with your signed-in account.' });
    }

    let amount: number;
    let feeCatalogItemId: string | null = null;
    let feeCodeSnapshot: string | null = null;
    try {
      if (db.getDatabaseAdapter() === 'mysql') {
        const designatedFee = await resolveMysqlApplicationFee(level);
        amount = designatedFee.amount;
        feeCatalogItemId = designatedFee.id;
        feeCodeSnapshot = designatedFee.feeCode;
      } else {
        const registryAmount = await resolveApplicationFeeAmountFromRegistry(level);
        if (registryAmount == null) {
          throw new Error('The selected application fee is not configured in the Fee Item catalogue.');
        }
        amount = registryAmount;
      }
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Invalid configured fee.');
    } catch (error: any) {
      return res.status(error?.statusCode || 400).json({
        success: false,
        message: error?.message || 'The selected application fee is not configured. No payment was initialized.',
      });
    }

    let paymentAttemptAdded = false;
    let paymentReference: string | null = null;
    try {
      const mockProviderEnabled = isPaystackTestMockEnabled();
      const config = mockProviderEnabled ? null : getPaystackConfig();
      if (!mockProviderEnabled && !config?.enabled) {
        return res.status(503).json({ success: false, message: 'Paystack is not enabled for this environment. No payment was initialized.' });
      }
      const reference = createPaystackReference();
      paymentReference = reference;
      const amountKobo = toPaystackKobo(amount);
      const credential = crypto.randomBytes(32).toString('hex');
      const checkoutInput = {
        email,
        amountKobo,
        reference,
        studentId: actor?.id || `guest-application:${crypto.createHash('sha256').update(email).digest('hex').slice(0, 24)}`,
      };
      const checkout = mockProviderEnabled
        ? initializePaystackTestMock(checkoutInput)
        : await initializePaystackTransaction(checkoutInput, config!);
      const payment = {
        id: `appfee-${crypto.randomUUID()}`,
        provider: 'Paystack',
        feeType: 'APPLICATION_FEE',
        feeCatalogItemId,
        feeCodeSnapshot,
        level,
        email,
        userId: actor?.id || null,
        amount,
        amountKobo,
        currency: 'NGN',
        status: 'PENDING',
        reference: checkout.reference,
        authorizationUrl: checkout.authorizationUrl,
        accessCode: checkout.accessCode,
        credentialHash: crypto.createHash('sha256').update(credential).digest('hex'),
        credentialExpiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        createdAt: utcNowIso(),
      };
      state.payments = [...(state.payments || []), payment];
      paymentAttemptAdded = true;
      db.logAudit({
        userId: actor?.id || null,
        userEmail: email,
        action: mockProviderEnabled ? 'APPLICATION_FEE_PAYSTACK_TEST_MOCK_INITIALIZED' : 'APPLICATION_FEE_PAYSTACK_INITIALIZED',
        resource: 'APPLICATION_PAYMENT',
        details: { reference: payment.reference, level, amount, currency: 'NGN', feeCatalogItemId, feeCodeSnapshot },
        ipAddress: clientIp(req),
      });
      await db.flushPendingWrites();
      return res.status(201).json({
        success: true,
        authorizationUrl: checkout.authorizationUrl,
        reference: checkout.reference,
        credential,
        amount,
        currency: 'NGN',
      });
    } catch (error: any) {
      if (paymentAttemptAdded) {
        console.error('[EDOCASTI] Paystack checkout persistence could not be confirmed:', { reference: paymentReference, error });
        return res.status(503).json({
          success: false,
          message: 'Paystack checkout was initialized, but the payment record could not be confirmed as saved. Do not retry payment. Please contact the institution before proceeding.',
          paymentRecorded: null,
          retryCheckout: false,
        });
      }
      return res.status(502).json({
        success: false,
        message: error?.message || 'Unable to initialize Paystack checkout.',
        paymentRecorded: false,
      });
    }
  }
);

const applicationFeeVerificationLocks = new Set<string>();

apiRouter.post(
  '/admissions/application-fee/paystack/verify',
  async (req: AuthenticatedRequest, res: Response) => {
    const state = db.getState();
    const reference = String(req.body?.reference || '').trim();
    const credential = String(req.body?.credential || '');
    if (!reference || !credential) {
      return res.status(400).json({ success: false, message: 'Payment reference and verification credential are required.' });
    }
    const payment = (state.payments || []).find((p: any) =>
      p.reference === reference &&
      String(p.provider || '').toLowerCase() === 'paystack' &&
      String(p.feeType || '').toUpperCase() === 'APPLICATION_FEE'
    );
    if (!payment) return res.status(404).json({ success: false, message: 'Application-fee payment attempt not found.' });
    const duplicateReference = (state.payments || []).some((p: any) =>
      p !== payment &&
      String(p.provider || '').toLowerCase() === 'paystack' &&
      String(p.feeType || '').toUpperCase() === 'APPLICATION_FEE' &&
      String(p.reference || '') === reference
    );
    if (duplicateReference) {
      return res.status(409).json({ success: false, message: 'This payment reference is associated with another payment attempt.' });
    }

    const suppliedHash = crypto.createHash('sha256').update(credential).digest();
    const storedHash = Buffer.from(String(payment.credentialHash || ''), 'hex');
    if (!payment.credentialHash || storedHash.length !== suppliedHash.length || !crypto.timingSafeEqual(storedHash, suppliedHash)) {
      return res.status(403).json({ success: false, message: 'Invalid application-fee verification credential.' });
    }
    if (String(payment.status || '').toUpperCase() === 'PAID' && isVerifiedApplicationFeeSource(payment.verificationSource) && payment.verifiedAt) {
      return res.json({
        success: true,
        verified: true,
        reference,
        email: payment.email,
        level: payment.level,
        amount: payment.amount,
        receiptCmsSnapshot: payment.receiptCmsSnapshot,
      });
    }
    if (payment.usedAt) {
      return res.status(409).json({ success: false, message: 'This payment credential has already been used to submit an application.' });
    }
    const paymentCredentialExpiry = Date.parse(String(payment.credentialExpiresAt || ''));
    if (!Number.isFinite(paymentCredentialExpiry) || paymentCredentialExpiry <= Date.now()) {
      return res.status(410).json({ success: false, message: 'The application-fee verification credential has expired. Please restart checkout.' });
    }

    if (applicationFeeVerificationLocks.has(reference)) {
      return res.status(409).json({ success: false, verified: false, message: 'Verification for this payment reference is already in progress. Please retry shortly.' });
    }
    applicationFeeVerificationLocks.add(reference);
    try {
      const mockProviderEnabled = isPaystackTestMockEnabled();
      const config = mockProviderEnabled ? null : getPaystackConfig();
      if (!mockProviderEnabled && !config?.enabled) {
        return res.status(503).json({ success: false, message: 'Paystack is not enabled for this environment.' });
      }
      const transaction = mockProviderEnabled
        ? verifyPaystackTestMockTransaction(reference)
        : await verifyPaystackTransaction(reference, config!);
      const validation = validatePaystackTransaction(transaction, {
        reference,
        amountKobo: Number(payment.amountKobo),
        currency: 'NGN',
        email: String(payment.email || ''),
        mode: mockProviderEnabled ? 'test' : config!.mode,
      });
      if (!validation.ok) {
        return res.status(402).json({ success: false, verified: false, message: validation.reason });
      }
      const transactionId = transaction.id === undefined ? '' : String(transaction.id);
      const duplicateTransaction = Boolean(transactionId) && (state.payments || []).some((p: any) =>
        p !== payment &&
        String(p.provider || '').toLowerCase() === 'paystack' &&
        String(p.feeType || '').toUpperCase() === 'APPLICATION_FEE' &&
        String(p.providerTransactionId || '') === transactionId &&
        String(p.status || '').toUpperCase() === 'PAID'
      );

      if (duplicateTransaction) {
        return res.status(409).json({ success: false, verified: false, message: 'This Paystack transaction has already been credited to another application-fee payment.' });
      }
      payment.status = 'PAID';
      payment.verifiedAt = utcNowIso();
      payment.verificationSource = mockProviderEnabled ? PAYSTACK_TEST_MOCK_SOURCE : 'PAYSTACK_SERVER_API';
      payment.providerTransactionId = transaction.id === undefined ? undefined : String(transaction.id);
      payment.channel = transaction.channel || undefined;
      payment.gatewayResponse = transaction.gateway_response || undefined;

      // Preserve the receipt CMS at successful application-fee verification.
      if (!payment.receiptCmsSnapshot) {
        const receiptSettings = state.settings || {};
        const configuredBursarId = String(receiptSettings.paymentReceiptBursarUserId || '');
        const bursar = configuredBursarId
          ? (state.users || []).find((item: any) => item.id === configuredBursarId && String(item.role || '').toUpperCase() === 'BURSAR' && item.isActive !== false && !item.isLocked)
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
          documentCmsSnapshot: snapshotDocumentCmsSettings(receiptSettings),
        };
      }

      try {
        db.saveState();
        db.logAudit({
          userId: payment.userId || null,
          userEmail: payment.email,
          action: mockProviderEnabled ? 'APPLICATION_FEE_PAYSTACK_TEST_MOCK_VERIFIED' : 'APPLICATION_FEE_PAYSTACK_VERIFIED',
          resource: 'APPLICATION_PAYMENT',
          details: { reference, level: payment.level, amount: payment.amount, providerTransactionId: payment.providerTransactionId },
          ipAddress: clientIp(req),
        });
        await db.flushPendingWrites();
      } catch (persistenceError) {
        console.error('[EDOCASTI] Paystack application-fee persistence failed:', persistenceError);
        return res.status(503).json({
          success: false,
          verified: false,
          message: 'Payment verification could not be confirmed as saved. Please contact the institution before retrying.'
        });
      }

      return res.json({
        success: true,
        verified: true,
        reference,
        email: payment.email,
        level: payment.level,
        amount: payment.amount,
        paidAt: payment.verifiedAt || '',
        channel: payment.channel || 'Paystack',
        providerReference: payment.providerTransactionId || reference,
        verifiedBy: payment.verificationSource || 'PAYSTACK_SERVER_API',
        receiptCmsSnapshot: payment.receiptCmsSnapshot || null
      });
    } catch (error: any) {
      return res.status(502).json({ success: false, verified: false, message: error?.message || 'Paystack verification is temporarily unavailable.' });
    }    finally {
      applicationFeeVerificationLocks.delete(reference);
    }
  }
);



// ============================================================================
// SIMULATED PAYMENTS (backend-verified; for local testing)
// Retired application-fee simulation endpoint; no payment can be recorded here.
apiRouter.post(
  '/admissions/application-fee/simulate',
  (_req: AuthenticatedRequest, res: Response) => {
    return res.status(410).json({
      success: false,
      message: 'Application-fee simulation has been retired. Use the verified Paystack checkout.',
      paymentRecorded: false,
    });
  }
);

// Retired acceptance-fee simulation endpoint; no payment can be recorded here.
apiRouter.post(
  '/admissions/acceptance-fee/simulate',
  (_req: AuthenticatedRequest, res: Response) => {
    return res.status(410).json({
      success: false,
      message: 'Acceptance-fee simulation has been retired. Use verified Paystack checkout.',
      paymentRecorded: false,
    });
  }
);


