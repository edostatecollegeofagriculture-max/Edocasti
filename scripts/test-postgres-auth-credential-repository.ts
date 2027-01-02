import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  setPgPoolOverrideForTesting,
  type PgClientLike,
  type PgPoolLike,
} from '../server/neon';
import { PostgresUserCredentialRepository } from '../server/persistence/postgresUserCredentialRepository';

const expectedDatabase = 'edocasti_auth_credential_contract_test';
const originalExpectedDatabase = process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

const credentialRow = {
  id: 'user-auth-001',
  email: 'staff@edocasti.edu.ng',
  password_hash: '$2b$10$test-hash-only',
  full_name: 'Example Staff Member',
  role: 'REGISTRAR',
  is_active: true,
  is_locked: false,
  failed_login_attempts: 2,
  department_id: 'department-001',
  school_id: 'school-001',
  created_at: '2025-01-15T10:00:00.000Z',
  last_login: null,
};

const attemptRow = {
  id: credentialRow.id,
  email: credentialRow.email,
  is_active: true,
  is_locked: false,
  failed_login_attempts: 3,
};

function createPool(options: {
  selectRows?: Record<string, unknown>[];
  updateRows?: Record<string, unknown>[];
} = {}) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  let releases = 0;
  const client: PgClientLike = {
    async query(sql, params) {
      const normalized = sql.trim().replace(/\s+/g, ' ').toUpperCase();
      statements.push({ sql: normalized, params });
      if (normalized.startsWith('SELECT CURRENT_DATABASE()')) {
        return { rows: [{ database_name: expectedDatabase }], rowCount: 1 };
      }
      if (normalized.startsWith('SELECT ID, EMAIL, PASSWORD_HASH,')) {
        const rows = options.selectRows ?? [credentialRow];
        return { rows, rowCount: rows.length };
      }
      if (normalized.startsWith('UPDATE USERS')) {
        const rows = options.updateRows ?? [attemptRow];
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: 1 };
    },
    release() { releases += 1; },
  };
  const pool: PgPoolLike = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
  };
  return { pool, statements, releaseCount: () => releases };
}

function migrationUsersDefinition(): string {
  const migrationPath = path.resolve(process.cwd(), 'database/migrations/010_core_entities_and_legacy_finance.sql');
  const migration = fs.readFileSync(migrationPath, 'utf8');
  const match = migration.match(/CREATE TABLE IF NOT EXISTS users\s*\(([\s\S]*?)\n\);/i);
  assert.ok(match, 'migration 010 must define the users table');
  return match[1].toLowerCase();
}

async function main() {
  try {
    const usersDefinition = migrationUsersDefinition();
    for (const column of [
      'id text primary key',
      'email text not null',
      'password_hash text not null',
      'full_name text not null',
      'role text not null',
      'is_active boolean not null',
      'is_locked boolean not null',
      'failed_login_attempts integer not null',
      'department_id text',
      'school_id text',
      'created_at text not null',
      'last_login text',
    ]) {
      assert.ok(usersDefinition.includes(column), `migration 010 users table must include ${column}`);
    }
    assert.ok(!/\busername\s+/i.test(usersDefinition), 'migration 010 does not define a username column');
    console.log('[PASS] Credential repository columns match the existing users table in migration 010; username login is not represented in this PostgreSQL schema.');

    const repository = new PostgresUserCredentialRepository();
    const lookupFixture = createPool();
    setPgPoolOverrideForTesting(lookupFixture.pool);
    const credential = await repository.findCredentialsByEmail(' STAFF@EDOCAS.EDU.NG ');
    assert.deepEqual(credential, {
      id: credentialRow.id,
      email: credentialRow.email,
      passwordHash: credentialRow.password_hash,
      fullName: credentialRow.full_name,
      role: credentialRow.role,
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 2,
      departmentId: credentialRow.department_id,
      schoolId: credentialRow.school_id,
      createdAt: credentialRow.created_at,
      lastLogin: null,
    });
    const select = lookupFixture.statements.find((entry) => entry.sql.startsWith('SELECT ID, EMAIL, PASSWORD_HASH,'));
    assert.ok(select);
    assert.ok(select.sql.includes('LOWER(EMAIL) = ANY($1::TEXT[])'));
    assert.deepEqual(select.params, [['staff@edocas.edu.ng', 'staff@edocasti.edu.ng']]);
    assert.ok(lookupFixture.statements.findIndex((entry) => entry.sql === 'SET TRANSACTION READ ONLY') <
      lookupFixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT ID, EMAIL, PASSWORD_HASH,')));
    for (const excluded of ['PHONE', 'PHOTO_URL']) {
      assert.ok(!select.sql.includes(excluded), `credential projection must not select ${excluded}`);
    }
    assert.equal(lookupFixture.releaseCount(), 1);
    const primaryAliasFixture = createPool();
    setPgPoolOverrideForTesting(primaryAliasFixture.pool);
    await repository.findCredentialsByEmail('staff@edocasti.edu.ng');
    const primaryAliasQuery = primaryAliasFixture.statements.find((entry) => entry.sql.startsWith('SELECT ID, EMAIL, PASSWORD_HASH,'));
    assert.deepEqual(primaryAliasQuery?.params, [['staff@edocasti.edu.ng', 'staff@edocas.edu.ng']]);
    console.log('[PASS] Both directions of the legacy institutional email alias are resolved.');

    console.log('[PASS] Credential lookup returns the password hash only in the restricted repository projection and supports the existing email alias.');

    const idLookupFixture = createPool();
    setPgPoolOverrideForTesting(idLookupFixture.pool);
    const byId = await repository.findCredentialsById('user-auth-001');
    assert.equal(byId?.id, credentialRow.id);
    const idSelect = idLookupFixture.statements.find((entry) => entry.sql.startsWith('SELECT ID, EMAIL, PASSWORD_HASH,'));
    assert.ok(idSelect?.sql.includes('WHERE ID = $1'));
    assert.deepEqual(idSelect?.params, ['user-auth-001']);
    assert.ok(idLookupFixture.statements.findIndex((entry) => entry.sql === 'SET TRANSACTION READ ONLY') <
      idLookupFixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT ID, EMAIL, PASSWORD_HASH,')));
    console.log('[PASS] Restricted credential lookup by user ID is parameterized and read-only.');

    const duplicateFixture = createPool({ selectRows: [credentialRow, { ...credentialRow, id: 'user-auth-002' }] });
    setPgPoolOverrideForTesting(duplicateFixture.pool);
    await assert.rejects(() => repository.findCredentialsByEmail('staff@example.edu.ng'), /ambiguous.*duplicate email/i);
    assert.equal(duplicateFixture.releaseCount(), 1);
    console.log('[PASS] Duplicate email identities fail closed.');

    const missingFixture = createPool({ selectRows: [] });
    setPgPoolOverrideForTesting(missingFixture.pool);
    assert.equal(await repository.findCredentialsByEmail('missing@example.edu.ng'), null);
    console.log('[PASS] Unknown email returns null without inventing an identity.');

    const invalidFixture = createPool();
    setPgPoolOverrideForTesting(invalidFixture.pool);
    await assert.rejects(() => repository.findCredentialsByEmail('not-an-email'), /email is invalid/i);
    await assert.rejects(() => repository.recordFailedLoginAttempt(' ', 'hash'), /invalid user id/i);
    await assert.rejects(() => repository.recordSuccessfulLogin('user-auth-001', ' '), /invalid observed password hash/i);
    assert.equal(invalidFixture.statements.length, 0);
    assert.equal(invalidFixture.releaseCount(), 0);
    console.log('[PASS] Invalid email and credential inputs are rejected before connecting.');

    const failedFixture = createPool({ updateRows: [{ ...attemptRow, failed_login_attempts: 5, is_locked: true }] });
    setPgPoolOverrideForTesting(failedFixture.pool);
    const locked = await repository.recordFailedLoginAttempt('user-auth-001', '$2b$10$test-hash-only');
    assert.deepEqual(locked, { id: attemptRow.id, email: attemptRow.email, isActive: true, isLocked: true, failedLoginAttempts: 5 });
    const failedUpdate = failedFixture.statements.find((entry) => entry.sql.startsWith('UPDATE USERS'));
    assert.ok(failedUpdate?.sql.includes('FAILED_LOGIN_ATTEMPTS = LEAST(FAILED_LOGIN_ATTEMPTS + 1, 5)'));
    assert.ok(failedUpdate?.sql.includes('FAILED_LOGIN_ATTEMPTS + 1 >= 5'));
    assert.ok(failedUpdate?.sql.includes('PASSWORD_HASH = $2'));
    assert.deepEqual(failedUpdate?.params, ['user-auth-001', '$2b$10$test-hash-only']);
    assert.equal(failedFixture.releaseCount(), 1);
    console.log('[PASS] Failed login increments and locks atomically at five attempts, guarded by the observed password hash.');

    const staleFixture = createPool({ updateRows: [] });
    setPgPoolOverrideForTesting(staleFixture.pool);
    assert.equal(await repository.recordFailedLoginAttempt('user-auth-001', 'stale-hash'), null);
    assert.equal(await repository.recordSuccessfulLogin('user-auth-001', 'stale-hash'), null);
    console.log('[PASS] Concurrent password changes or account-state changes prevent stale login updates.');

    const successFixture = createPool({ updateRows: [{ ...attemptRow, failed_login_attempts: 0 }] });
    setPgPoolOverrideForTesting(successFixture.pool);
    const success = await repository.recordSuccessfulLogin('user-auth-001', '$2b$10$test-hash-only');
    assert.deepEqual(success, { id: attemptRow.id, email: attemptRow.email, isActive: true, isLocked: false, failedLoginAttempts: 0 });
    const successUpdate = successFixture.statements.find((entry) => entry.sql.startsWith('UPDATE USERS'));
    assert.ok(successUpdate?.sql.includes('FAILED_LOGIN_ATTEMPTS = 0'));
    assert.ok(successUpdate?.sql.includes('LAST_LOGIN = CURRENT_TIMESTAMP::TEXT'));
    assert.ok(successUpdate?.sql.includes('IS_ACTIVE = TRUE'));
    assert.ok(successUpdate?.sql.includes('IS_LOCKED = FALSE'));
    console.log('[PASS] Successful login clears the counter and records last_login only for the still-current active, unlocked credential.');

    console.log('RESULT: PostgreSQL authentication credential repository contract and migration schema tests passed (mocked connection; no database connection or SQL execution).');
  } finally {
    setPgPoolOverrideForTesting(null);
    if (originalExpectedDatabase === undefined) {
      delete process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
    } else {
      process.env.EDOCASTI_EXPECTED_DATABASE_NAME = originalExpectedDatabase;
    }
  }
}

main().catch((error) => {
  console.error('RESULT: PostgreSQL authentication credential repository tests failed.');
  console.error(error);
  process.exitCode = 1;
});
