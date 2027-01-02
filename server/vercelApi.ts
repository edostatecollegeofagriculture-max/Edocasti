import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import express, { type NextFunction, type Request, type Response } from 'express';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { isPostgresConfigured, testPostgresConnection } from './neon';
import { withPostgresTransaction } from './persistence/postgresTransaction';
import { postgresAuthRepository } from './persistence/postgresAuthRepository';
import { postgresUserCredentialRepository } from './persistence/postgresUserCredentialRepository';
import { postgresStudentRepository } from './persistence/postgresStudentRepository';
import { postgresStudentFeeEvidenceRepository } from './persistence/postgresStudentFeeEvidenceRepository';

type AuthRequest = Request & {
  authUser?: Awaited<ReturnType<typeof postgresUserCredentialRepository.findCredentialsById>>;
  authSessionId?: string;
  authImpersonated?: boolean;
};

function runtimeConfigurationError(): string | null {
  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  const expectedHost = (process.env.EDOCASTI_EXPECTED_DATABASE_HOST || '').trim().toLowerCase();
  const expectedName = (process.env.EDOCASTI_EXPECTED_DATABASE_NAME || '').trim();
  const secret = process.env.JWT_SECRET || '';
  if (!/^postgres(?:ql)?:\/\//i.test(databaseUrl)) return 'A PostgreSQL DATABASE_URL is required.';
  let parsed: URL;
  try { parsed = new URL(databaseUrl); } catch { return 'DATABASE_URL is invalid.'; }
  if (!parsed.hostname.endsWith('.neon.tech')) return 'Vercel PostgreSQL connections must use the approved Neon host.';
  if (!expectedHost || parsed.hostname.toLowerCase() !== expectedHost) return 'DATABASE_URL host does not match EDOCASTI_EXPECTED_DATABASE_HOST.';
  if (!expectedName || decodeURIComponent(parsed.pathname.replace(/^\/+/, '')) !== expectedName) return 'DATABASE_URL database does not match EDOCASTI_EXPECTED_DATABASE_NAME.';
  if (secret.length < 32) return 'JWT_SECRET must contain at least 32 characters.';
  if (process.env.EDOCASTI_ALLOW_STARTUP_MIGRATIONS !== 'false') return 'Startup migrations must be explicitly disabled.';
  if (process.env.EDOCASTI_PAYMENT_SIMULATION === 'true') return 'Payment simulation cannot be enabled in hosted production.';
  return null;
}

function publicUser(user: NonNullable<AuthRequest['authUser']>) {
  return {
    id: user.id, username: '', email: user.email, fullName: user.fullName,
    role: user.role, phone: '', photoUrl: '', signatureUrl: '', designation: '',
    schoolId: user.schoolId || undefined, departmentId: user.departmentId || undefined,
    photoLocked: user.role === 'STUDENT', createdAt: user.createdAt,
    lastLogin: user.lastLogin || undefined,
  };
}

function requireSession(req: AuthRequest, res: Response, next: NextFunction) {
  const secret = process.env.JWT_SECRET || '';
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token || secret.length < 32) return res.status(401).json({ success: false, message: 'Authentication required.' });
  let decoded: JwtPayload;
  try { decoded = jwt.verify(token, secret, { algorithms: ['HS256'] }) as JwtPayload; }
  catch { return res.status(401).json({ success: false, message: 'Invalid or expired token.' }); }
  const userId = typeof decoded.sub === 'string' ? decoded.sub : '';
  const sessionId = typeof decoded.jti === 'string' ? decoded.jti : '';
  if (!userId || !sessionId) return res.status(401).json({ success: false, message: 'A durable PostgreSQL session is required.' });
  void (async () => {
    try {
      const session = await postgresAuthRepository.findActiveSession(sessionId, userId);
      if (!session) return res.status(401).json({ success: false, message: 'Session is expired or revoked.' });
      const user = await postgresUserCredentialRepository.findCredentialsById(userId);
      if (!user || !user.isActive || user.isLocked) return res.status(403).json({ success: false, message: 'Account is unavailable.' });
      const tokenImpersonator = typeof decoded.impersonatedBy === 'string' ? decoded.impersonatedBy : null;
      const tokenImpersonatorSession = typeof decoded.impersonatorSessionId === 'string' ? decoded.impersonatorSessionId : null;
      if ((session.impersonatedBy || null) !== tokenImpersonator) {
        return res.status(401).json({ success: false, message: 'Session identity does not match token.' });
      }
      if (tokenImpersonator) {
        if (!tokenImpersonatorSession) return res.status(401).json({ success: false, message: 'The initiating administrator session is missing.' });
        const [adminSession, admin] = await Promise.all([
          postgresAuthRepository.findActiveSession(tokenImpersonatorSession, tokenImpersonator),
          postgresUserCredentialRepository.findCredentialsById(tokenImpersonator),
        ]);
        if (!adminSession || !admin || !admin.isActive || admin.isLocked || admin.role !== 'SUPER_ADMIN') {
          return res.status(401).json({ success: false, message: 'The administrator session that initiated this impersonation is no longer authorized.' });
        }
      } else if (tokenImpersonatorSession) {
        return res.status(401).json({ success: false, message: 'Impersonation session claims are inconsistent.' });
      }
      req.authUser = user;
      req.authSessionId = sessionId;
      req.authImpersonated = Boolean(tokenImpersonator);
      return next();
    } catch {
      return res.status(503).json({ success: false, message: 'Authentication service is temporarily unavailable.' });
    }
  })();
}

function createHostedApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const origins = (process.env.CORS_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else if (origin && origins.length) {
      return res.status(403).end();
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', async (_req, res) => {
    const configError = runtimeConfigurationError();
    if (configError || !isPostgresConfigured()) {
      return res.status(503).json({ status: 'NOT_READY', database: 'NOT_CONFIGURED', message: 'Hosted PostgreSQL API is not configured.' });
    }
    try {
      const connected = await testPostgresConnection();
      if (!connected) {
        return res.status(503).json({ status: 'NOT_READY', database: 'NEON_UNAVAILABLE' });
      }
      const schemaReady = await withPostgresTransaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY');
        const result = await tx.query(
          `SELECT table_name, column_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND (
                (table_name = 'users' AND column_name IN (
                  'id', 'email', 'password_hash', 'full_name', 'role', 'is_active',
                  'is_locked', 'failed_login_attempts', 'department_id', 'school_id',
                  'created_at', 'last_login'
                ))
                OR
                (table_name = 'auth_sessions' AND column_name IN (
                  'id', 'user_id', 'issued_at', 'expires_at', 'revoked_at', 'impersonated_by'
                ))
                OR
                (table_name = 'students' AND column_name IN (
                  'id', 'matric_number', 'user_id', 'programme_id', 'department_id',
                  'school_id', 'level', 'session_admitted', 'academic_status'
                ))
                OR
                (table_name = 'programmes' AND column_name IN ('id', 'name'))
                OR
                (table_name = 'departments' AND column_name IN ('id', 'name'))
                OR
                (table_name = 'schools' AND column_name IN ('id', 'name'))
                OR
                (table_name = 'student_fee_obligations' AND column_name IN (
                  'id', 'student_id', 'programme_id', 'session', 'level',
                  'fee_catalog_item_id', 'fee_name_snapshot', 'fee_category_snapshot',
                  'fee_type_snapshot', 'amount_due', 'amount_paid', 'balance',
                  'status', 'due_date', 'source', 'generated_at'
                ))
                OR
                (table_name = 'student_payments' AND column_name IN (
                  'id', 'receipt_number', 'student_id', 'amount', 'method', 'recorded_at'
                ))
                OR
                (table_name = 'student_payment_allocations' AND column_name IN (
                  'id', 'payment_id', 'obligation_id', 'fee_catalog_item_id',
                  'fee_name_snapshot', 'fee_category_snapshot', 'amount_allocated'
                ))
                OR
                (table_name = 'payment_provider_attempts' AND column_name IN (
                  'id', 'provider', 'provider_reference', 'status', 'student_id',
                  'obligation_id', 'amount', 'provider_transaction_id', 'payment_id', 'verified_at'
                ))
              )`,
        );
        const found = new Set((result.rows || []).map((row: any) => `${row.table_name}.${row.column_name}`));
        const required = [
          ...['id', 'email', 'password_hash', 'full_name', 'role', 'is_active',
            'is_locked', 'failed_login_attempts', 'department_id', 'school_id',
            'created_at', 'last_login'].map(column => `users.${column}`),
          ...['id', 'user_id', 'issued_at', 'expires_at', 'revoked_at', 'impersonated_by']
            .map(column => `auth_sessions.${column}`),
          ...['id', 'matric_number', 'user_id', 'programme_id', 'department_id',
            'school_id', 'level', 'session_admitted', 'academic_status']
            .map(column => `students.${column}`),
          'programmes.id', 'programmes.name',
          'departments.id', 'departments.name',
          'schools.id', 'schools.name',
          ...['id', 'student_id', 'programme_id', 'session', 'level',
            'fee_catalog_item_id', 'fee_name_snapshot', 'fee_category_snapshot',
            'fee_type_snapshot', 'amount_due', 'amount_paid', 'balance',
            'status', 'due_date', 'source', 'generated_at']
            .map(column => `student_fee_obligations.${column}`),
          ...['id', 'receipt_number', 'student_id', 'amount', 'method', 'recorded_at']
            .map(column => `student_payments.${column}`),
          ...['id', 'payment_id', 'obligation_id', 'fee_catalog_item_id',
            'fee_name_snapshot', 'fee_category_snapshot', 'amount_allocated']
            .map(column => `student_payment_allocations.${column}`),
          ...['id', 'provider', 'provider_reference', 'status', 'student_id',
            'obligation_id', 'amount', 'provider_transaction_id', 'payment_id', 'verified_at']
            .map(column => `payment_provider_attempts.${column}`),
        ];
        return required.every(column => found.has(column));
      });
      return res.status(schemaReady ? 200 : 503).json({
        status: schemaReady ? 'UP' : 'NOT_READY',
        database: 'NEON_CONNECTED',
        persistence: schemaReady ? 'RELATIONAL_AUTH_STUDENT_AND_FEE_SCHEMA_READY' : 'RELATIONAL_AUTH_STUDENT_OR_FEE_SCHEMA_INCOMPLETE',
      });
    } catch {
      return res.status(503).json({ status: 'NOT_READY', database: 'NEON_IDENTITY_OR_CONNECTION_FAILED' });
    }
  });

  app.post('/api/v1/auth/login', async (req, res) => {
    const email = String(req.body?.identifier || req.body?.email || '').trim();
    const password = String(req.body?.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password) {
      return res.status(400).json({ success: false, message: 'A valid email and password are required.' });
    }
    try {
      const user = await postgresUserCredentialRepository.findCredentialsByEmail(email);
      if (!user || !user.isActive || user.isLocked) {
        // Keep the public response identical for unknown, inactive and locked accounts.
        // This avoids turning the login endpoint into an account-status oracle.
        return res.status(401).json({ success: false, message: 'Invalid email or password.' });
      }
      if (!bcrypt.compareSync(password, user.passwordHash)) {
        const attempt = await postgresUserCredentialRepository.recordFailedLoginAttempt(user.id, user.passwordHash);
        return res.status(401).json({ success: false, message: 'Invalid email or password.' });
      }
      const updated = await postgresUserCredentialRepository.recordSuccessfulLogin(user.id, user.passwordHash);
      if (!updated) return res.status(401).json({ success: false, message: 'Credentials changed during sign-in. Please try again.' });
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 8 * 60 * 60 * 1000);
      const session = await postgresAuthRepository.createSession({
        id: crypto.randomUUID(), userId: user.id, issuedAt: now.toISOString(), expiresAt: expiresAt.toISOString(),
      });
      const token = jwt.sign({ email: user.email, role: user.role, fullName: user.fullName }, process.env.JWT_SECRET || '', {
        algorithm: 'HS256', subject: user.id, jwtid: session.id, expiresIn: '8h',
      });
      return res.json({ success: true, token, user: publicUser({ ...user, lastLogin: now.toISOString() }) });
    } catch {
      return res.status(503).json({ success: false, message: 'Authentication service is temporarily unavailable.' });
    }
  });

  // First hosted student-data slice: deliberately Super Admin-only and read-only.
  // Broader staff/student access awaits a verified role matrix and ownership mapping.
  app.get('/api/v1/students/:studentId/summary', requireSession, async (req: AuthRequest, res) => {
    if (!req.authUser) return res.status(401).json({ success: false, message: 'Authentication required.' });
    if (req.authImpersonated) {
      return res.status(403).json({ success: false, message: 'Impersonation sessions cannot access student records.' });
    }
    if (req.authUser.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'You are not authorized to view this student summary.' });
    }
    const studentId = String(req.params.studentId || '').trim();
    if (!studentId || studentId.length > 128) {
      return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
    }
    try {
      const student = await postgresStudentRepository.findById(studentId);
      if (!student) return res.status(404).json({ success: false, message: 'Student record not found.' });
      return res.json({
        success: true,
        student: {
          id: student.id,
          matricNumber: student.matricNumber,
          fullName: student.fullName,
          programmeId: student.programmeId,
          programmeName: student.programmeName,
          departmentId: student.departmentId,
          departmentName: student.departmentName,
          schoolId: student.schoolId,
          schoolName: student.schoolName,
          level: student.level,
          sessionAdmitted: student.sessionAdmitted,
          academicStatus: student.academicStatus,
        },
      });
    } catch {
      return res.status(503).json({ success: false, message: 'Student records are temporarily unavailable.' });
    }
  });

  // Read-only fee evidence is limited to non-impersonated Super Admin sessions.
  // It reports evidence classifications but never changes balances or payment state.
  app.get('/api/v1/students/:studentId/fee-evidence', requireSession, async (req: AuthRequest, res) => {
    if (!req.authUser) return res.status(401).json({ success: false, message: 'Authentication required.' });
    if (req.authImpersonated) {
      return res.status(403).json({ success: false, message: 'Impersonation sessions cannot access student fee records.' });
    }
    if (req.authUser.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'You are not authorized to view student fee evidence.' });
    }
    const studentId = String(req.params.studentId || '').trim();
    if (!studentId || studentId.length > 128) {
      return res.status(400).json({ success: false, message: 'A valid student ID is required.' });
    }
    try {
      const student = await postgresStudentRepository.findById(studentId);
      if (!student) return res.status(404).json({ success: false, message: 'Student record not found.' });
      const evidence = await postgresStudentFeeEvidenceRepository.findByStudentId(student.id);
      return res.json({ success: true, feeEvidence: evidence });
    } catch {
      return res.status(503).json({ success: false, message: 'Student fee evidence is temporarily unavailable.' });
    }
  });

  app.get('/api/v1/auth/me', requireSession, (req: AuthRequest, res) => {
    if (!req.authUser) return res.status(401).json({ success: false, message: 'Authentication required.' });
    return res.json({ success: true, user: publicUser(req.authUser) });
  });

  app.post('/api/v1/auth/logout', requireSession, async (req: AuthRequest, res) => {
    try {
      if (!req.authUser || !req.authSessionId) return res.status(401).json({ success: false, message: 'Authentication required.' });
      await postgresAuthRepository.revokeSession(req.authSessionId, req.authUser.id);
      return res.json({ success: true, message: 'You have been signed out.' });
    } catch {
      return res.status(503).json({ success: false, message: 'Unable to complete sign-out.' });
    }
  });

  app.post('/api/v1/auth/change-password', requireSession, async (req: AuthRequest, res) => {
    if (req.authImpersonated) {
      return res.status(403).json({ success: false, message: 'Impersonation sessions cannot change account credentials.' });
    }
    const user = req.authUser;
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!user) return res.status(401).json({ success: false, message: 'Authentication required.' });
    if (!bcrypt.compareSync(currentPassword, user.passwordHash)) return res.status(400).json({ success: false, message: 'Incorrect current password.' });
    if (newPassword.length < 10) return res.status(400).json({ success: false, message: 'New password must be at least 10 characters.' });
    try {
      const changed = await postgresAuthRepository.changePassword({
        userId: user.id, observedPasswordHash: user.passwordHash, newPasswordHash: bcrypt.hashSync(newPassword, 12),
      });
      if (!changed) return res.status(409).json({ success: false, message: 'Password or account state changed. Please sign in again.' });
      return res.json({ success: true, message: 'Password updated. Please sign in again on your devices.' });
    } catch {
      return res.status(503).json({ success: false, message: 'Unable to update the password right now.' });
    }
  });

  app.all('/api/*', (_req, res) => res.status(503).json({
    success: false, status: 'NOT_READY', code: 'API_ROUTE_NOT_MIGRATED',
    message: 'This API operation is not yet backed by an approved durable PostgreSQL repository.',
  }));
  app.use((_req, res) => res.status(404).json({ success: false, message: 'Not found.' }));
  return app;
}

let hostedApp: ReturnType<typeof createHostedApp> | null = null;
export function handleVercelApi(req: Request, res: Response) {
  const error = runtimeConfigurationError();
  if (error) {
    res.status(503).json({ success: false, status: 'NOT_READY', code: 'HOSTED_DATABASE_NOT_CONFIGURED', message: 'EDOCASTI hosted API is not configured. No data operations were attempted.' });
    return;
  }
  hostedApp ||= createHostedApp();
  return hostedApp(req, res);
}
