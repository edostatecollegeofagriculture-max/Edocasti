import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createPostgresAuthRouter } from '../server/routes/postgresAuth';
import type { PostgresUserCredential } from '../server/persistence/postgresUserCredentialRepository';
import type { PostgresAuthSession } from '../server/persistence/postgresAuthRepository';
import { hashPassword } from '../server/db';

async function main() {
  const user: PostgresUserCredential = {
    id: 'auth-http-user-001',
    email: 'synthetic.user@example.test',
    passwordHash: hashPassword('SyntheticPass123'),
    fullName: 'Synthetic Test User',
    role: 'STUDENT',
    isActive: true,
    isLocked: false,
    failedLoginAttempts: 0,
    departmentId: null,
    schoolId: null,
    createdAt: new Date().toISOString(),
    lastLogin: null,
  };
  const sessions = new Map<string, PostgresAuthSession>();
  const resetTokens = new Map<string, { userId: string; expiresAt: string; used: boolean }>();

  const credentials = {
    async findCredentialsByEmail(email: string) {
      return email.toLowerCase() === user.email ? { ...user } : null;
    },
    async findCredentialsById(id: string) {
      return id === user.id ? { ...user } : null;
    },
    async recordFailedLoginAttempt(id: string, observedHash: string) {
      if (id !== user.id || observedHash !== user.passwordHash || !user.isActive || user.isLocked) return null;
      user.failedLoginAttempts = Math.min(user.failedLoginAttempts + 1, 5);
      if (user.failedLoginAttempts >= 5) user.isLocked = true;
      return {
        id: user.id, email: user.email, isActive: user.isActive,
        isLocked: user.isLocked, failedLoginAttempts: user.failedLoginAttempts,
      };
    },
    async recordSuccessfulLogin(id: string, observedHash: string) {
      if (id !== user.id || observedHash !== user.passwordHash || !user.isActive || user.isLocked) return null;
      user.failedLoginAttempts = 0;
      user.lastLogin = new Date().toISOString();
      return {
        id: user.id, email: user.email, isActive: user.isActive,
        isLocked: user.isLocked, failedLoginAttempts: user.failedLoginAttempts,
      };
    },
  };

  const auth = {
    async createSession(input: { id: string; userId: string; issuedAt: string; expiresAt: string; impersonatedBy?: string | null }) {
      if (input.userId !== user.id || !user.isActive || user.isLocked) throw new Error('Inactive test user');
      const session: PostgresAuthSession = {
        id: input.id, userId: input.userId, issuedAt: input.issuedAt,
        expiresAt: input.expiresAt, revokedAt: null, impersonatedBy: input.impersonatedBy || null,
      };
      sessions.set(session.id, session);
      return session;
    },
    async findActiveSession(id: string, userId: string) {
      const session = sessions.get(id);
      if (!session || session.userId !== userId || session.revokedAt || Date.parse(session.expiresAt) <= Date.now() || !user.isActive || user.isLocked) return null;
      return { ...session };
    },
    async revokeSession(id: string, userId: string) {
      const session = sessions.get(id);
      if (!session || session.userId !== userId || session.revokedAt) return false;
      session.revokedAt = new Date().toISOString();
      return true;
    },
    async changePassword(input: { userId: string; observedPasswordHash: string; newPasswordHash: string }) {
      if (input.userId !== user.id || input.observedPasswordHash !== user.passwordHash || !user.isActive) return false;
      user.passwordHash = input.newPasswordHash;
      user.failedLoginAttempts = 0;
      user.isLocked = false;
      for (const session of sessions.values()) if (session.userId === user.id && !session.revokedAt) session.revokedAt = new Date().toISOString();
      return true;
    },
    async issuePasswordResetToken(input: { userId: string; tokenHash: string; expiresAt: string }) {
      if (input.userId !== user.id || !user.isActive) throw new Error('Unknown user');
      for (const [hash, record] of resetTokens) if (record.userId === user.id && !record.used) record.used = true;
      resetTokens.set(input.tokenHash, { userId: user.id, expiresAt: input.expiresAt, used: false });
      return { id: 'synthetic-reset', userId: user.id, expiresAt: input.expiresAt };
    },
    async consumePasswordResetToken(tokenHash: string, newPasswordHash: string) {
      const record = resetTokens.get(tokenHash);
      if (!record || record.used || Date.parse(record.expiresAt) <= Date.now() || record.userId !== user.id || !user.isActive) return null;
      record.used = true;
      user.passwordHash = newPasswordHash;
      user.failedLoginAttempts = 0;
      user.isLocked = false;
      for (const session of sessions.values()) if (session.userId === user.id && !session.revokedAt) session.revokedAt = new Date().toISOString();
      return user.id;
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', createPostgresAuthRouter({ credentials, auth }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/auth`;
  async function request(path: string, method = 'GET', body?: unknown, token?: string) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as Record<string, any> };
  }

  try {
    let result = await request('/login', 'POST', { email: '', password: 'x' });
    assert.equal(result.status, 400);
    console.log('[PASS] Login rejects missing credentials.');

    result = await request('/login', 'POST', { username: 'synthetic-user', password: 'SyntheticPass123' });
    assert.equal(result.status, 400);
    console.log('[PASS] PostgreSQL login fails closed for username-only identities absent from the schema.');

    result = await request('/login', 'POST', { email: user.email, password: 'WrongSyntheticPass' });
    assert.equal(result.status, 401);
    assert.equal(user.failedLoginAttempts, 1);
    console.log('[PASS] Failed password attempts update the lockout counter.');

    result = await request('/login', 'POST', { email: user.email, password: 'SyntheticPass123' });
    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(typeof result.body.token, 'string');
    assert.equal(result.body.user.passwordHash, undefined);
    const token = result.body.token as string;
    const decoded = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    assert.ok(decoded.jti);
    assert.ok(sessions.has(decoded.jti));
    console.log('[PASS] Successful login creates a durable session-backed JWT and returns no password hash.');

    result = await request('/me', 'GET', undefined, token);
    assert.equal(result.status, 200);
    assert.equal(result.body.user.id, user.id);
    console.log('[PASS] Protected /me route validates the JWT against the active session and current account.');

    result = await request('/logout', 'POST', {}, token);
    assert.equal(result.status, 200);
    result = await request('/me', 'GET', undefined, token);
    assert.equal(result.status, 401);
    console.log('[PASS] Logout revokes the session and the same token is rejected immediately.');

    const preResetLogin = await request('/login', 'POST', { email: user.email, password: 'SyntheticPass123' });
    assert.equal(preResetLogin.status, 200);
    const preResetToken = preResetLogin.body.token as string;

    result = await request('/forgot-password', 'POST', { email: user.email });
    assert.equal(result.status, 200);
    assert.equal(typeof result.body.devResetToken, 'string');
    const resetToken = result.body.devResetToken as string;
    result = await request('/reset-password', 'POST', { token: resetToken, newPassword: 'ReplacementPass123' });
    assert.equal(result.status, 200);
    result = await request('/reset-password', 'POST', { token: resetToken, newPassword: 'AnotherPass123' });
    assert.equal(result.status, 400);
    result = await request('/me', 'GET', undefined, preResetToken);
    assert.equal(result.status, 401);
    console.log('[PASS] Password reset consumes a hashed one-time token, rejects reuse and revokes existing sessions.');

    result = await request('/login', 'POST', { email: user.email, password: 'ReplacementPass123' });
    assert.equal(result.status, 200);
    const afterResetToken = result.body.token as string;
    result = await request('/change-password', 'POST', {
      currentPassword: 'ReplacementPass123',
      newPassword: 'ChangedPass123',
    }, afterResetToken);
    assert.equal(result.status, 200);
    result = await request('/me', 'GET', undefined, afterResetToken);
    assert.equal(result.status, 401);
    result = await request('/login', 'POST', { email: user.email, password: 'ChangedPass123' });
    assert.equal(result.status, 200);
    console.log('[PASS] Password change revokes existing sessions and the new password can authenticate.');

    result = await request('/me');
    assert.equal(result.status, 401);
    console.log('[PASS] Protected authentication endpoints reject requests without a bearer token.');

    console.log('RESULT: PostgreSQL authentication HTTP route integration tests passed (synthetic in-memory repositories; no database or external email service used).');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetTokens.clear();
    sessions.clear();
  }
}

main().catch((error) => {
  console.error('RESULT: PostgreSQL authentication HTTP route integration tests failed.');
  console.error(error);
  process.exitCode = 1;
});
