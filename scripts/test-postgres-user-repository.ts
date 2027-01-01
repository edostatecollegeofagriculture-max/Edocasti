import assert from 'node:assert/strict';
import {
  setPgPoolOverrideForTesting,
  type PgClientLike,
  type PgPoolLike,
} from '../server/neon';
import { PostgresUserRepository } from '../server/persistence/postgresUserRepository';

const expectedDatabase = 'edocasti_repository_contract_test';
const originalExpectedDatabase = process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

const userRow = {
  id: 'user-001',
  email: 'staff@example.edu.ng',
  full_name: 'Example Staff Member',
  role: 'REGISTRAR',
  is_active: true,
  is_locked: false,
  department_id: 'department-001',
  school_id: 'school-001',
  created_at: '2025-01-15T10:00:00.000Z',
  last_login: null,
};

function createPool(rows: Record<string, unknown>[] = [userRow]) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  let releases = 0;
  const client: PgClientLike = {
    async query(sql, params) {
      const normalized = sql.trim().replace(/\\s+/g, ' ').toUpperCase();
      statements.push({ sql: normalized, params });
      if (normalized.startsWith('SELECT CURRENT_DATABASE()')) {
        return { rows: [{ database_name: expectedDatabase }], rowCount: 1 };
      }
      if (normalized.startsWith('SELECT ID, EMAIL,')) {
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

async function main() {
  try {
    const repository = new PostgresUserRepository();
    const fixture = createPool();
    setPgPoolOverrideForTesting(fixture.pool);

    const byId = await repository.findById('user-001');
    assert.deepEqual(byId, {
      id: 'user-001',
      email: 'staff@example.edu.ng',
      fullName: 'Example Staff Member',
      role: 'REGISTRAR',
      isActive: true,
      isLocked: false,
      departmentId: 'department-001',
      schoolId: 'school-001',
      createdAt: '2025-01-15T10:00:00.000Z',
      lastLogin: null,
    });
    const idQuery = fixture.statements.find((entry) => entry.sql.startsWith('SELECT ID, EMAIL,'));
    assert.ok(idQuery);
    const readOnlyIndex = fixture.statements.findIndex((entry) => entry.sql === 'SET TRANSACTION READ ONLY');
    const selectIndex = fixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT ID, EMAIL,'));
    assert.ok(readOnlyIndex >= 0 && readOnlyIndex < selectIndex);
    assert.deepEqual(idQuery.params, ['user-001']);
    for (const excluded of ['PASSWORD_HASH', 'PHONE', 'PHOTO_URL', 'FAILED_LOGIN_ATTEMPTS']) {
      assert.ok(!idQuery.sql.includes(excluded), `query must not select ${excluded}`);
    }
    assert.equal(fixture.releaseCount(), 1);
    console.log('[PASS] User lookup by ID maps role/account status and organizational scope without credential or profile secrets.');

    const emailFixture = createPool();
    setPgPoolOverrideForTesting(emailFixture.pool);
    const byEmail = await repository.findByEmail(' STAFF@EXAMPLE.EDU.NG ');
    assert.equal(byEmail?.id, 'user-001');
    const emailQuery = emailFixture.statements.find((entry) => entry.sql.startsWith('SELECT ID, EMAIL,'));
    assert.deepEqual(emailQuery?.params, ['staff@example.edu.ng']);
    assert.ok(emailFixture.statements.some((entry) => entry.sql === 'SET TRANSACTION READ ONLY'));
    assert.equal(emailFixture.releaseCount(), 1);
    console.log('[PASS] Email lookup normalizes input and uses a bound parameter in a read-only transaction.');

    const emptyFixture = createPool([]);
    setPgPoolOverrideForTesting(emptyFixture.pool);
    assert.equal(await repository.findById('missing-user'), null);
    assert.equal(emptyFixture.releaseCount(), 1);
    console.log('[PASS] Missing user returns null without inventing an identity.');

    const duplicateFixture = createPool([userRow, { ...userRow, id: 'user-002' }]);
    setPgPoolOverrideForTesting(duplicateFixture.pool);
    await assert.rejects(
      () => repository.findByEmail('staff@example.edu.ng'),
      /ambiguous.*duplicate identity records/i,
    );
    assert.equal(duplicateFixture.releaseCount(), 1);
    console.log('[PASS] Duplicate email identities fail closed instead of selecting an arbitrary account.');

    const invalidFixture = createPool();
    setPgPoolOverrideForTesting(invalidFixture.pool);
    await assert.rejects(() => repository.findById('   '), /invalid user id/);
    await assert.rejects(() => repository.findByEmail('not-an-email'), /email is invalid/);
    assert.equal(invalidFixture.statements.length, 0);
    assert.equal(invalidFixture.releaseCount(), 0);
    console.log('[PASS] Invalid identifiers are rejected before opening a database connection.');

    console.log('RESULT: PostgreSQL read-only user repository contract tests passed (mocked connection; no database connection or SQL execution).');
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
  console.error('RESULT: PostgreSQL read-only user repository contract tests failed.');
  console.error(error);
  process.exitCode = 1;
});
