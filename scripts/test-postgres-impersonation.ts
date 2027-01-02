import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import {
  createPostgresImpersonationSession,
  PostgresImpersonationError,
} from '../server/services/postgresImpersonation';
import { createPostgresSessionAuthMiddleware, JWT_SECRET } from '../server/auth';
import type { PostgresAuthSession } from '../server/persistence/postgresAuthRepository';
import type { PostgresUserCredential } from '../server/persistence/postgresUserCredentialRepository';

async function main() {
  const apiSource = fs.readFileSync(path.resolve(process.cwd(), 'server/routes/api.ts'), 'utf8');
  assert.match(apiSource, /if \(req\.authSessionId\)/);
  assert.match(apiSource, /createPostgresImpersonationSession/);
  assert.match(apiSource, /req\.authSessionId/);
  assert.match(apiSource, /An impersonated session cannot start another impersonation/);
  console.log('[PASS] Existing Super Admin impersonation endpoint routes PostgreSQL sessions through the durable path and blocks nesting.');

  const admin: PostgresUserCredential = {
    id: 'impersonation-admin-001', email: 'admin@example.test', passwordHash: 'not-used',
    fullName: 'Synthetic Admin', role: 'SUPER_ADMIN', isActive: true, isLocked: false,
    failedLoginAttempts: 0, departmentId: null, schoolId: null,
    createdAt: new Date().toISOString(), lastLogin: null,
  };
  const target: PostgresUserCredential = {
    id: 'impersonation-target-001', email: 'target@example.test', passwordHash: 'not-used',
    fullName: 'Synthetic Target', role: 'STUDENT', isActive: true, isLocked: false,
    failedLoginAttempts: 0, departmentId: 'dept-test', schoolId: 'school-test',
    createdAt: new Date().toISOString(), lastLogin: null,
  };
  const users = new Map([[admin.id, admin], [target.id, target]]);
  const sessions = new Map<string, PostgresAuthSession>();
  const adminSession: PostgresAuthSession = {
    id: 'admin-session-001', userId: admin.id, issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
    revokedAt: null, impersonatedBy: null,
  };
  sessions.set(adminSession.id, adminSession);
  const credentials = {
    async findCredentialsById(id: string) { return users.get(id) || null; },
  };
  const auth = {
    async createSession(input: { id: string; userId: string; issuedAt: string; expiresAt: string; impersonatedBy?: string | null; impersonatorSessionId?: string | null }) {
      const user = users.get(input.userId);
      if (!user || !user.isActive || user.isLocked) throw new Error('Invalid session target');
      if (input.impersonatedBy) {
        const initiatingAdmin = users.get(input.impersonatedBy);
        const initiatingSession = input.impersonatorSessionId ? sessions.get(input.impersonatorSessionId) : null;
        if (!initiatingAdmin || initiatingAdmin.role !== 'SUPER_ADMIN' || !initiatingAdmin.isActive || initiatingAdmin.isLocked ||
            !initiatingSession || initiatingSession.userId !== input.impersonatedBy || initiatingSession.revokedAt ||
            initiatingSession.impersonatedBy || Date.parse(initiatingSession.expiresAt) <= Date.now()) {
          throw new Error('Invalid initiating administrator session');
        }
      }
      const session: PostgresAuthSession = {
        id: input.id, userId: input.userId, issuedAt: input.issuedAt,
        expiresAt: input.expiresAt, revokedAt: null, impersonatedBy: input.impersonatedBy || null,
      };
      sessions.set(session.id, session);
      return session;
    },
    async findActiveSession(id: string, userId: string) {
      const session = sessions.get(id);
      if (!session || session.userId !== userId || session.revokedAt || Date.parse(session.expiresAt) <= Date.now()) return null;
      return { ...session };
    },
  };

  const result = await createPostgresImpersonationSession(admin, target.id, adminSession.id, { credentials, auth });
  const decoded = jwt.verify(result.token, JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
  assert.equal(decoded.sub, target.id);
  assert.equal(decoded.impersonatedBy, admin.id);
  assert.equal(decoded.impersonatorSessionId, adminSession.id);
  assert.equal(typeof decoded.jti, 'string');
  assert.equal(sessions.get(String(decoded.jti))?.impersonatedBy, admin.id);
  assert.equal(sessions.get(String(decoded.jti))?.userId, target.id);
  assert.equal(result.user.role, 'STUDENT');
  assert.equal('passwordHash' in result.user, false);
  console.log('[PASS] Super Admin impersonation creates a durable target session and preserves administrator identity.');

  await assert.rejects(
    () => createPostgresImpersonationSession({ ...admin, role: 'REGISTRAR' }, target.id, adminSession.id, { credentials, auth }),
    (error: unknown) => error instanceof PostgresImpersonationError && error.code === 'FORBIDDEN',
  );
  console.log('[PASS] Non-Super Admin impersonation is rejected.');

  await assert.rejects(
    () => createPostgresImpersonationSession(admin, 'missing-user', adminSession.id, { credentials, auth }),
    (error: unknown) => error instanceof PostgresImpersonationError && error.code === 'NOT_FOUND',
  );
  console.log('[PASS] Missing target accounts are rejected.');

  users.set(target.id, { ...target, isActive: false });
  await assert.rejects(
    () => createPostgresImpersonationSession(admin, target.id, adminSession.id, { credentials, auth }),
    (error: unknown) => error instanceof PostgresImpersonationError && error.code === 'INACTIVE',
  );
  users.set(target.id, { ...target, isActive: true, isLocked: true });
  await assert.rejects(
    () => createPostgresImpersonationSession(admin, target.id, adminSession.id, { credentials, auth }),
    (error: unknown) => error instanceof PostgresImpersonationError && error.code === 'LOCKED',
  );
  users.set(target.id, target);
  console.log('[PASS] Inactive and locked target accounts cannot be impersonated.');

  await assert.rejects(
    () => createPostgresImpersonationSession(admin, target.id, 'missing-admin-session', { credentials, auth }),
    /Invalid initiating administrator session/,
  );
  console.log('[PASS] Impersonation creation requires the initiating administrator session to remain active.');

  const middleware = createPostgresSessionAuthMiddleware(auth, credentials);
  async function authorize(token: string) {
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    let statusCode = 200;
    let body: any;
    let continued = false;
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(value: unknown) { body = value; return this; },
    };
    await middleware(req, res, () => { continued = true; });
    return { statusCode, body, continued, req };
  }

  let check = await authorize(result.token);
  assert.equal(check.continued, true);
  assert.equal(check.req.user.id, target.id);
  assert.equal(check.req.impersonatedBy, admin.id);
  console.log('[PASS] Durable impersonation token authenticates as target while retaining administrator identity.');

  users.set(admin.id, { ...admin, role: 'REGISTRAR' });
  check = await authorize(result.token);
  assert.equal(check.statusCode, 401);
  assert.equal(check.continued, false);
  users.set(admin.id, admin);
  console.log('[PASS] Impersonation is rejected if the initiating administrator loses Super Admin role.');

  users.set(admin.id, { ...admin, isActive: false });
  check = await authorize(result.token);
  assert.equal(check.statusCode, 401);
  assert.equal(check.continued, false);
  users.set(admin.id, admin);
  console.log('[PASS] Impersonation is rejected if the initiating administrator is deactivated.');

  const originalAdminSession = sessions.get(adminSession.id)!;
  originalAdminSession.revokedAt = new Date().toISOString();
  check = await authorize(result.token);
  assert.equal(check.statusCode, 401);
  assert.equal(check.continued, false);
  originalAdminSession.revokedAt = null;
  console.log('[PASS] Revoking the originating administrator session immediately invalidates impersonation.');

  const mismatched = jwt.sign(
    { impersonatedBy: 'different-admin' },
    JWT_SECRET,
    { algorithm: 'HS256', subject: target.id, jwtid: String(decoded.jti), expiresIn: '8h' },
  );
  check = await authorize(mismatched);
  assert.equal(check.statusCode, 401);
  assert.equal(check.continued, false);
  console.log('[PASS] Token administrator identity must match the durable session record.');

  console.log('RESULT: PostgreSQL impersonation session and authorization tests passed.');
}

main().catch((error) => {
  console.error('RESULT: PostgreSQL impersonation tests failed.');
  console.error(error);
  process.exitCode = 1;
});
