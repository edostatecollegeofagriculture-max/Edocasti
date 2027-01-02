import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { db } from './db';
import { postgresAuthRepository } from './persistence/postgresAuthRepository';
import { postgresUserCredentialRepository } from './persistence/postgresUserCredentialRepository';

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET || '';
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('[EDOCASTI] JWT_SECRET must be configured with at least 32 characters in production.');
  }
  console.warn('[EDOCASTI] JWT_SECRET not set — using an ephemeral development-only process secret.');
  return crypto.randomBytes(32).toString('hex');
}

export const JWT_SECRET = getJwtSecret();

export const PERMISSION_DENIED_MESSAGE = 'You do not have permission';

export const INSTITUTION_WIDE_ROLES = new Set([
  'SUPER_ADMIN',
  'INSTITUTION_ADMIN',
  'REGISTRAR',
  'RECTOR',
]);

export interface AuthenticatedRequest extends Request {
  user?: Record<string, any>;
  impersonatedBy?: string;
  authSessionId?: string;
}

export function getDepartmentSchoolId(state: Record<string, any>, departmentId?: string | null): string | null {
  if (!departmentId) return null;
  const dept = (state.departments || []).find((d: any) => d.id === departmentId);
  return dept?.schoolId || null;
}

export function getStudentSchoolId(state: Record<string, any>, student: Record<string, any>): string | null {
  if (student?.schoolId) return student.schoolId;
  if (student?.departmentId) {
    const fromDept = getDepartmentSchoolId(state, student.departmentId);
    if (fromDept) return fromDept;
  }
  if (student?.programmeId) {
    const prog = (state.programmes || []).find((p: any) => p.id === student.programmeId);
    if (prog?.schoolId) return prog.schoolId;
    if (prog?.departmentId) return getDepartmentSchoolId(state, prog.departmentId);
  }
  return null;
}

export function canDeanAccessSchoolRecord(
  state: Record<string, any>,
  actor: Record<string, any> | undefined,
  schoolId?: string | null,
  departmentId?: string | null
): boolean {
  if (!actor || actor.role !== 'DEAN') return false;
  if (!actor.schoolId) return false;
  const resolvedSchoolId = schoolId || getDepartmentSchoolId(state, departmentId);
  return Boolean(resolvedSchoolId && resolvedSchoolId === actor.schoolId);
}

export function hasRequiredAcademicRole(actor: Record<string, any> | undefined, allowedRoles: string[]): boolean {
  if (!actor) return false;
  const role = actor.role;
  return role === 'SUPER_ADMIN' || role === 'RECTOR' || allowedRoles.includes(role);
}

export function canReadStudentAcademicRecord(actor: Record<string, any> | undefined, student: Record<string, any>): boolean {
  if (!actor) return false;
  const role = actor.role;
  if (INSTITUTION_WIDE_ROLES.has(role)) return true;
  if (role === 'DEAN') {
    const state = db.getState();
    const stuSchool = getStudentSchoolId(state, student);
    return Boolean(actor.schoolId && stuSchool && actor.schoolId === stuSchool);
  }
  if (role === 'HOD' || role === 'EXAM_OFFICER') {
    return Boolean(actor.departmentId && actor.departmentId === student.departmentId);
  }
  if (role === 'STUDENT') {
    return actor.id === student.userId;
  }
  return false;
}

export function canSubmitOwnStudentException(actor: Record<string, any> | undefined, student: Record<string, any>): boolean {
  if (!actor) return false;
  if (actor.role === 'STUDENT') {
    return actor.id === student.userId;
  }
  return INSTITUTION_WIDE_ROLES.has(actor.role);
}

export function canApproveExtensionYearThreeManagementPass(actor: Record<string, any> | undefined): boolean {
  return Boolean(actor && (actor.role === 'RECTOR' || actor.role === 'SUPER_ADMIN'));
}

export function canHodApproveResult(
  actor: Record<string, any> | undefined,
  course: Record<string, any> | undefined,
  result: Record<string, any> | undefined
): boolean {
  if (!actor || !result || result.status !== 'SUBMITTED') return false;
  if (['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'].includes(actor.role)) return true;
  return Boolean(
    actor.role === 'HOD' &&
      actor.departmentId &&
      course &&
      course.departmentId === actor.departmentId
  );
}

export function canExamOfficerModerateResult(
  actor: Record<string, any> | undefined,
  _course: Record<string, any> | undefined,
  result: Record<string, any> | undefined
): boolean {
  if (!actor || !result || result.status !== 'HOD_APPROVED') return false;
  return ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'EXAM_OFFICER'].includes(actor.role);
}

export function isHodApprovedForPublication(result: Record<string, any> | undefined): boolean {
  return Boolean(result && result.status === 'HOD_APPROVED');
}

export function canManageStagingDemoData(role: string | undefined): boolean {
  return role === 'SUPER_ADMIN';
}

export function generateToken(user: Record<string, any>, impersonatedBy?: string): string {
  const payload: Record<string, any> = {
    sub: user.id,
    email: user.email,
    role: user.role,
    fullName: user.fullName,
  };
  if (impersonatedBy) {
    payload.impersonatedBy = impersonatedBy;
  }
  return jwt.sign(payload, JWT_SECRET, { algorithm: 'HS256', expiresIn: '8h' });
}

export function createPostgresSessionAuthMiddleware(
  authRepository: Pick<typeof postgresAuthRepository, 'findActiveSession'> = postgresAuthRepository,
  credentialRepository: Pick<typeof postgresUserCredentialRepository, 'findCredentialsById'> = postgresUserCredentialRepository,
) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) {
      return res.status(401).json({ success: false, message: 'Authentication required. No token provided.' });
    }
    let decoded: jwt.JwtPayload;
    try {
      decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
    }
    const userId = typeof decoded.sub === 'string' ? decoded.sub : '';
    const sessionId = typeof decoded.jti === 'string' ? decoded.jti : '';
    if (!userId || !sessionId) {
      return res.status(401).json({ success: false, message: 'A durable PostgreSQL session is required.' });
    }
    let session: Awaited<ReturnType<typeof authRepository.findActiveSession>>;
    let user: Awaited<ReturnType<typeof credentialRepository.findCredentialsById>> = null;
    try {
      session = await authRepository.findActiveSession(sessionId, userId);
      if (session) user = await credentialRepository.findCredentialsById(userId);
    } catch (error) {
      console.error('[EDOCASTI] PostgreSQL authentication session lookup failed:', error instanceof Error ? error.message : 'Unknown error');
      return res.status(503).json({ success: false, message: 'Authentication service is temporarily unavailable.' });
    }
    if (!session) {
      return res.status(401).json({ success: false, message: 'Session is expired or has been revoked.' });
    }
    if (!user) {
      return res.status(401).json({ success: false, message: 'User record not found.' });
    }
    if (!user.isActive) {
      return res.status(403).json({ success: false, message: 'User account is deactivated. Contact administrator.' });
    }
    if (user.isLocked) {
      return res.status(403).json({ success: false, message: 'User account is locked due to security policy.' });
    }
    const tokenImpersonator = typeof decoded.impersonatedBy === 'string' ? decoded.impersonatedBy : null;
    const tokenImpersonatorSession = typeof decoded.impersonatorSessionId === 'string' ? decoded.impersonatorSessionId : null;
    if ((session.impersonatedBy || null) !== tokenImpersonator) {
      return res.status(401).json({ success: false, message: 'Authentication session does not match its token.' });
    }
    if (tokenImpersonator) {
      if (!tokenImpersonatorSession) {
        return res.status(401).json({ success: false, message: 'The initiating administrator session is missing.' });
      }
      let impersonatingAdmin: Awaited<ReturnType<typeof credentialRepository.findCredentialsById>> = null;
      let initiatingSession: Awaited<ReturnType<typeof authRepository.findActiveSession>> = null;
      try {
        initiatingSession = await authRepository.findActiveSession(tokenImpersonatorSession, tokenImpersonator);
        impersonatingAdmin = await credentialRepository.findCredentialsById(tokenImpersonator);
      } catch (error) {
        console.error('[EDOCASTI] PostgreSQL impersonator lookup failed:', error instanceof Error ? error.message : 'Unknown error');
        return res.status(503).json({ success: false, message: 'Authentication service is temporarily unavailable.' });
      }
      if (!initiatingSession || !impersonatingAdmin || !impersonatingAdmin.isActive || impersonatingAdmin.isLocked || impersonatingAdmin.role !== 'SUPER_ADMIN') {
        return res.status(401).json({ success: false, message: 'The administrator session that initiated this impersonation is no longer authorized.' });
      }
    } else if (tokenImpersonatorSession) {
      return res.status(401).json({ success: false, message: 'Impersonation session claims are inconsistent.' });
    }
    req.user = user;
    req.authSessionId = session.id;
    req.impersonatedBy = tokenImpersonator || undefined;
    return next();
  };
}

export async function authenticateToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication required. No token provided.' });
  }

  let decoded: jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }

  const userId = typeof decoded.sub === 'string' ? decoded.sub : '';
  const sessionId = typeof decoded.jti === 'string' ? decoded.jti : '';

  // Tokens issued through the PostgreSQL authentication flow are checked
  // against durable session state on every protected request.
  if (sessionId) {
    return createPostgresSessionAuthMiddleware()(req, res, next);
  }

  // Transitional compatibility for existing tokens. New PostgreSQL-issued
  // tokens always carry jti and never use this process-local lookup.
  const user = (db.getState().users || []).find((u: any) => u.id === userId);
  if (!user) {
    return res.status(401).json({ success: false, message: 'User record not found.' });
  }
  if (user.isActive === false) {
    return res.status(403).json({ success: false, message: 'User account is deactivated. Contact administrator.' });
  }
  if (user.isLocked) {
    return res.status(403).json({ success: false, message: 'User account is locked due to security policy.' });
  }
  req.user = user;
  req.impersonatedBy = typeof decoded.impersonatedBy === 'string' ? decoded.impersonatedBy : undefined;
  return next();
}

export function requireRoles(...allowedRoles: string[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }
    if (!hasRequiredAcademicRole(user, allowedRoles)) {
      return res.status(403).json({
        success: false,
        message: PERMISSION_DENIED_MESSAGE,
      });
    }
    return next();
  };
}
