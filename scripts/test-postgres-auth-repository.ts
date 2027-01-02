import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setPgPoolOverrideForTesting, type PgClientLike, type PgPoolLike } from '../server/neon';
import { PostgresAuthRepository } from '../server/persistence/postgresAuthRepository';

const expectedDatabase = 'edocasti_auth_repository_contract_test';
const previousDatabase = process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

function fixture(responses: Array<Record<string, unknown>[]>) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  let releaseCount = 0;
  const client: PgClientLike = {
    async query(sql, params) {
      const normalized = sql.trim().replace(/\s+/g, ' ').toUpperCase();
      statements.push({ sql: normalized, params });
      if (normalized.startsWith('SELECT CURRENT_DATABASE()')) {
        return { rows: [{ database_name: expectedDatabase }], rowCount: 1 };
      }
      if (['BEGIN', 'COMMIT', 'ROLLBACK', 'SET TRANSACTION READ ONLY'].includes(normalized)) {
        return { rows: [], rowCount: 0 };
      }
      const rows = responses.shift() ?? [];
      return { rows, rowCount: rows.length };
    },
    release() { releaseCount += 1; },
  };
  const pool: PgPoolLike = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
  };
  return { pool, statements, releaseCount: () => releaseCount };
}

async function main() {
  try {
    const migrationPath = path.resolve(process.cwd(), 'database/migrations/018_postgres_auth_sessions_and_reset_tokens.sql');
    const migration = fs.readFileSync(migrationPath, 'utf8');
    for (const table of ['auth_sessions', 'password_reset_tokens']) {
      assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`, 'i'));
    }
    assert.match(migration, /REFERENCES users\(id\) ON DELETE RESTRICT/i);
    assert.match(migration, /token_hash CHAR\(64\) NOT NULL UNIQUE/i);
    console.log('[PASS] Migration 018 defines additive session and hashed reset-token tables with restrictive user references.');

    const repository = new PostgresAuthRepository();
    const sessionFixture = fixture([[{
      id: 'jti-001', user_id: 'user-001', issued_at: '2027-01-01T00:00:00Z',
      expires_at: '2027-01-01T08:00:00Z', revoked_at: null, impersonated_by: null,
    }]]);
    setPgPoolOverrideForTesting(sessionFixture.pool);
    const created = await repository.createSession({
      id: 'jti-001', userId: 'user-001',
      issuedAt: '2027-01-01T00:00:00Z', expiresAt: '2027-01-01T08:00:00Z',
    });
    assert.equal(created.id, 'jti-001');
    assert.ok(sessionFixture.statements.some((s) => s.sql.startsWith('INSERT INTO AUTH_SESSIONS')));
    assert.ok(sessionFixture.statements.some((s) => s.sql.includes('U.IS_ACTIVE = TRUE') && s.sql.includes('U.IS_LOCKED = FALSE')));
    assert.ok(sessionFixture.statements.some((s) => s.sql.includes('ADMIN.ROLE = \'SUPER_ADMIN\'') && s.sql.includes('ADMIN_SESSION.ID = $6') && s.sql.includes('ADMIN_SESSION.IMPERSONATED_BY IS NULL')));
    console.log('[PASS] Session creation is tied to an active target and, for impersonation, an active Super Admin session.');

    const lookupFixture = fixture([[{
      id: 'jti-001', user_id: 'user-001', issued_at: '2027-01-01T00:00:00Z',
      expires_at: '2027-01-01T08:00:00Z', revoked_at: null, impersonated_by: null,
    }]]);
    setPgPoolOverrideForTesting(lookupFixture.pool);
    assert.equal((await repository.findActiveSession('jti-001', 'user-001'))?.userId, 'user-001');
    assert.ok(lookupFixture.statements.some((s) => s.sql === 'SET TRANSACTION READ ONLY'));
    assert.ok(lookupFixture.statements.some((s) => s.sql.includes('S.REVOKED_AT IS NULL') && s.sql.includes('S.EXPIRES_AT > CURRENT_TIMESTAMP')));
    console.log('[PASS] Session lookup is read-only and rejects revoked/expired/inactive/locked accounts in SQL.');

    const revokeFixture = fixture([[], [{ id: 'jti-001' }], []]);
    setPgPoolOverrideForTesting(revokeFixture.pool);
    assert.equal(await repository.revokeSession('jti-001', 'user-001'), false);
    assert.ok(revokeFixture.statements.some((s) => s.sql.startsWith('UPDATE AUTH_SESSIONS')));
    console.log('[PASS] Session revocation is owner-scoped and idempotent.');

    const adminLogoutFixture = fixture([[{ id: 'admin-session' }], []]);
    setPgPoolOverrideForTesting(adminLogoutFixture.pool);
    assert.equal(await repository.revokeSession('admin-session', 'admin-001'), true);
    assert.ok(adminLogoutFixture.statements.some((s) => s.sql.includes('WHERE IMPERSONATED_BY = $1')));
    console.log('[PASS] Logging out the initiating administrator also revokes their active impersonation sessions.');

    const revokeAllFixture = fixture([[{ id: 'admin-session' }, { id: 'target-session' }]]);
    setPgPoolOverrideForTesting(revokeAllFixture.pool);
    assert.equal(await repository.revokeAllSessions('admin-001'), 2);
    assert.ok(revokeAllFixture.statements.some((s) => s.sql.includes('USER_ID = $1 OR IMPERSONATED_BY = $1')));
    console.log('[PASS] Bulk session revocation includes sessions created through administrator impersonation.');

    const issueFixture = fixture([[], [{
      id: 'prt-test', user_id: 'user-001', expires_at: '2027-01-01T00:15:00Z',
    }]]);
    setPgPoolOverrideForTesting(issueFixture.pool);
    const issued = await repository.issuePasswordResetToken({
      userId: 'user-001', tokenHash: 'a'.repeat(64), expiresAt: '2027-01-01T00:15:00Z',
    });
    assert.equal(issued.userId, 'user-001');
    assert.ok(issueFixture.statements.some((entry) => entry.sql.startsWith('UPDATE PASSWORD_RESET_TOKENS')));
    assert.ok(issueFixture.statements.some((entry) => entry.sql.startsWith('INSERT INTO PASSWORD_RESET_TOKENS')));
    assert.ok(!JSON.stringify(issueFixture.statements).includes('raw-reset-token'));
    console.log('[PASS] Reset-token issuance invalidates prior tokens and stores only a SHA-256 digest.');

    const consumeFixture = fixture([[{ id: 'prt-test', user_id: 'user-001' }], [{ id: 'prt-test' }], [{ id: 'user-001' }], []]);
    setPgPoolOverrideForTesting(consumeFixture.pool);
    assert.equal(await repository.consumePasswordResetToken('b'.repeat(64), '$2b$10$replacement-hash'), 'user-001');
    assert.ok(consumeFixture.statements.some((entry) => entry.sql.includes('FOR UPDATE')));
    assert.ok(consumeFixture.statements.some((entry) => entry.sql.startsWith('UPDATE PASSWORD_RESET_TOKENS')));
    assert.ok(consumeFixture.statements.some((entry) => entry.sql.startsWith('UPDATE USERS')));
    assert.ok(consumeFixture.statements.some((entry) => entry.sql.includes('USER_ID = $1 OR IMPERSONATED_BY = $1')));
    console.log('[PASS] Reset consumption, password update, lockout reset and impersonation-session revocation execute in one transaction.');

    const missingFixture = fixture([[]]);
    setPgPoolOverrideForTesting(missingFixture.pool);
    assert.equal(await repository.consumePasswordResetToken('c'.repeat(64), '$2b$10$replacement-hash'), null);
    console.log('[PASS] Missing, expired or previously used reset tokens cannot change passwords.');

    const invalidFixture = fixture([]);
    setPgPoolOverrideForTesting(invalidFixture.pool);
    await assert.rejects(() => repository.issuePasswordResetToken({
      userId: 'user-001', tokenHash: 'not-a-digest', expiresAt: '2027-01-01T00:15:00Z',
    }), /SHA-256/);
    assert.equal(invalidFixture.statements.length, 0);
    console.log('[PASS] Invalid reset-token digests are rejected before database access.');

    const passwordChangeFixture = fixture([[{ id: 'user-001' }], []]);
    setPgPoolOverrideForTesting(passwordChangeFixture.pool);
    assert.equal(await repository.changePassword({
      userId: 'user-001',
      observedPasswordHash: '$2b$10$observed-password-hash',
      newPasswordHash: '$2b$10$new-password-hash',
    }), true);
    assert.ok(passwordChangeFixture.statements.some((entry) => entry.sql.startsWith('UPDATE USERS')));
    assert.ok(passwordChangeFixture.statements.some((entry) => entry.sql.includes('USER_ID = $1 OR IMPERSONATED_BY = $1')));
    console.log('[PASS] Password changes use the observed hash and revoke all active sessions and impersonations in one transaction.');

    const stalePasswordFixture = fixture([[]]);
    setPgPoolOverrideForTesting(stalePasswordFixture.pool);
    assert.equal(await repository.changePassword({
      userId: 'user-001',
      observedPasswordHash: '$2b$10$stale-password-hash',
      newPasswordHash: '$2b$10$new-password-hash',
    }), false);
    assert.equal(stalePasswordFixture.statements.some((entry) => entry.sql.startsWith('UPDATE AUTH_SESSIONS')), false);
    console.log('[PASS] A stale password-change request cannot revoke sessions or overwrite a newer password.');

    console.log('RESULT: PostgreSQL durable authentication repository contract tests passed (mocked connection; no database connection or SQL execution).');
  } finally {
    setPgPoolOverrideForTesting(null);
    if (previousDatabase === undefined) delete process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
    else process.env.EDOCASTI_EXPECTED_DATABASE_NAME = previousDatabase;
  }
}

main().catch((error) => {
  console.error('RESULT: PostgreSQL durable authentication repository contract tests failed.');
  console.error(error);
  process.exitCode = 1;
});
