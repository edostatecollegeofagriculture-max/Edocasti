import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Router, type NextFunction, type Response } from 'express';
import {
  createPostgresSessionAuthMiddleware,
  JWT_SECRET,
  type AuthenticatedRequest,
} from '../auth';
import { hashPassword, verifyPassword } from '../db';
import { postgresAuthRepository } from '../persistence/postgresAuthRepository';
import { postgresUserCredentialRepository } from '../persistence/postgresUserCredentialRepository';

type CredentialRepository = Pick<
  typeof postgresUserCredentialRepository,
  | 'findCredentialsByEmail'
  | 'findCredentialsById'
  | 'recordFailedLoginAttempt'
  | 'recordSuccessfulLogin'
>;
type AuthRepository = Pick<
  typeof postgresAuthRepository,
  | 'createSession'
  | 'findActiveSession'
  | 'revokeSession'
  | 'changePassword'
  | 'issuePasswordResetToken'
  | 'consumePasswordResetToken'
>;

export interface PostgresAuthRouterDependencies {
  credentials?: CredentialRepository;
  auth?: AuthRepository;
  authenticate?: (req: AuthenticatedRequest, res: Response, next: NextFunction) => unknown;
}

function publicUser(user: Record<string, any>) {
  return {
    id: user.id,
    username: '',
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    phone: '',
    photoUrl: '',
    signatureUrl: '',
    designation: '',
    schoolId: user.schoolId || undefined,
    departmentId: user.departmentId || undefined,
    photoLocked: user.role === 'STUDENT',
    createdAt: user.createdAt,
    lastLogin: user.lastLogin || undefined,
  };
}

export function createPostgresAuthRouter(dependencies: PostgresAuthRouterDependencies = {}) {
  const credentials = dependencies.credentials || postgresUserCredentialRepository;
  const auth = dependencies.auth || postgresAuthRepository;
  const authenticate = dependencies.authenticate || createPostgresSessionAuthMiddleware(auth, credentials);
  const router = Router();

  router.post('/login', async (req, res) => {
    const body = req.body || {};
    const identifier = String(body.identifier || body.email || body.username || '').trim();
    const password = String(body.password || '');
    if (!identifier || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required.' });
    }
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(identifier)) {
      return res.status(400).json({
        success: false,
        message: 'PostgreSQL authentication currently requires an email address; username login is not represented in this database schema.',
      });
    }

    try {
      const user = await credentials.findCredentialsByEmail(identifier);
      if (!user) {
        return res.status(401).json({ success: false, message: 'Invalid email or password.' });
      }
      if (!user.isActive) {
        return res.status(403).json({ success: false, message: 'Account is deactivated.' });
      }
      if (user.isLocked) {
        return res.status(403).json({ success: false, message: 'Account is locked. Please contact the ICT Administrator.' });
      }

      if (!verifyPassword(password, user.passwordHash)) {
        const attempt = await credentials.recordFailedLoginAttempt(user.id, user.passwordHash);
        if (!attempt) {
          return res.status(401).json({ success: false, message: 'Invalid email or password.' });
        }
        return res.status(401).json({
          success: false,
          message: attempt.isLocked ? 'Account locked after 5 failed attempts.' : 'Invalid email or password.',
        });
      }

      const updated = await credentials.recordSuccessfulLogin(user.id, user.passwordHash);
      if (!updated || !updated.isActive || updated.isLocked) {
        return res.status(401).json({ success: false, message: 'Credentials changed during sign-in. Please try again.' });
      }

      const issuedAt = new Date();
      const expiresAt = new Date(issuedAt.getTime() + 8 * 60 * 60 * 1000);
      const sessionId = crypto.randomUUID();
      const session = await auth.createSession({
        id: sessionId,
        userId: user.id,
        issuedAt: issuedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
      const token = jwt.sign(
        { email: user.email, role: user.role, fullName: user.fullName },
        JWT_SECRET,
        {
          algorithm: 'HS256',
          subject: user.id,
          jwtid: session.id,
          expiresIn: '8h',
        },
      );
      return res.json({
        success: true,
        token,
        user: publicUser({ ...user, lastLogin: issuedAt.toISOString() }),
      });
    } catch (error) {
      console.error('[EDOCASTI] PostgreSQL login failed:', error instanceof Error ? error.message : 'Unknown error');
      return res.status(503).json({ success: false, message: 'Authentication service is temporarily unavailable.' });
    }
  });

  router.get('/me', authenticate, (req: AuthenticatedRequest, res) => {
    return res.json({ success: true, user: publicUser(req.user || {}) });
  });

  router.post('/logout', authenticate, async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.id || !req.authSessionId) {
        return res.status(401).json({ success: false, message: 'A durable PostgreSQL session is required.' });
      }
      await auth.revokeSession(req.authSessionId, req.user.id);
      return res.json({ success: true, message: 'You have been signed out.' });
    } catch (error) {
      console.error('[EDOCASTI] PostgreSQL logout failed:', error instanceof Error ? error.message : 'Unknown error');
      return res.status(503).json({ success: false, message: 'Unable to complete sign-out. Please try again.' });
    }
  });

  router.post('/change-password', authenticate, async (req: AuthenticatedRequest, res) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const user = req.user;
    if (!user?.id || !user.passwordHash) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }
    if (!verifyPassword(currentPassword, String(user.passwordHash))) {
      return res.status(400).json({ success: false, message: 'Incorrect current password.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
    }
    try {
      const changed = await auth.changePassword({
        userId: user.id,
        observedPasswordHash: String(user.passwordHash),
        newPasswordHash: hashPassword(newPassword),
      });
      if (!changed) {
        return res.status(409).json({ success: false, message: 'Password or account state changed. Please sign in again.' });
      }
      return res.json({ success: true, message: 'Password updated. Please sign in again on your devices.' });
    } catch (error) {
      console.error('[EDOCASTI] PostgreSQL password change failed:', error instanceof Error ? error.message : 'Unknown error');
      return res.status(503).json({ success: false, message: 'Unable to update the password right now.' });
    }
  });

  router.post('/forgot-password', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }
    try {
      const user = await credentials.findCredentialsByEmail(email);
      let devResetToken: string | undefined;
      if (user?.isActive) {
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        await auth.issuePasswordResetToken({ userId: user.id, tokenHash, expiresAt });
        if (process.env.NODE_ENV !== 'production' && process.env.EDOCASTI_DISABLE_DEMO_CONTROLS !== 'true') {
          devResetToken = rawToken;
        }
      }
      return res.json({
        success: true,
        message: 'If an active account matches that email address, a time-limited reset token has been generated. In environments without an outbound email relay, contact the ICT/Registry Helpdesk for reset assistance.',
        ...(devResetToken ? { devResetToken, expiresInMinutes: 15, deliveryMode: 'STAGING_PREVIEW' } : {}),
      });
    } catch (error) {
      console.error('[EDOCASTI] PostgreSQL password-reset request failed:', error instanceof Error ? error.message : 'Unknown error');
      return res.status(503).json({ success: false, message: 'Password reset is temporarily unavailable.' });
    }
  });

  router.post('/reset-password', async (req, res) => {
    const token = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (token.length < 16) {
      return res.status(400).json({ success: false, message: 'A valid password reset token is required.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters long.' });
    }
    try {
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const userId = await auth.consumePasswordResetToken(tokenHash, hashPassword(newPassword));
      if (!userId) {
        return res.status(400).json({ success: false, message: 'This password reset token is invalid, expired or has already been used.' });
      }
      return res.json({
        success: true,
        message: 'Your password has been reset. All existing sessions have been signed out; please sign in again.',
      });
    } catch (error) {
      console.error('[EDOCASTI] PostgreSQL password reset failed:', error instanceof Error ? error.message : 'Unknown error');
      return res.status(503).json({ success: false, message: 'Password reset is temporarily unavailable.' });
    }
  });

  // These flows still mutate the legacy application-state store. Block them
  // in PostgreSQL-auth mode rather than creating a legacy-only identity/token.
  router.post('/register-applicant', (_req, res) => res.status(503).json({
    success: false,
    message: 'Applicant registration is not yet available in PostgreSQL authentication mode.',
  }));
  router.put('/profile', (_req, res) => res.status(503).json({
    success: false,
    message: 'Profile updates are not yet available in PostgreSQL authentication mode.',
  }));

  return router;
}

export default createPostgresAuthRouter();
