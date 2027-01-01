import assert from 'node:assert/strict';
import {
  setPgPoolOverrideForTesting,
  type PgClientLike,
  type PgPoolLike,
} from '../server/neon';
import { PostgresStudentRepository } from '../server/persistence/postgresStudentRepository';

const expectedDatabase = 'edocasti_repository_contract_test';
const originalExpectedDatabase = process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

const studentRow = {
  id: 'student-001',
  matric_number: 'ECA/ND/2025/001',
  user_id: 'user-001',
  full_name: 'Example Student',
  programme_id: 'programme-001',
  programme_name: 'Agricultural Technology',
  department_id: 'department-001',
  department_name: 'General Agriculture',
  school_id: 'school-001',
  school_name: 'School of Agriculture',
  level: 'ND I',
  session_admitted: '2025/2026',
  academic_status: 'Good Standing',
};

function createPool(rows: Record<string, unknown>[] = [studentRow]) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  let releases = 0;
  const client: PgClientLike = {
    async query(sql, params) {
      const normalized = sql.trim().replace(/\\s+/g, ' ').toUpperCase();
      statements.push({ sql: normalized, params });
      if (normalized.startsWith('SELECT CURRENT_DATABASE()')) {
        return { rows: [{ database_name: expectedDatabase }], rowCount: 1 };
      }
      if (normalized.startsWith('SELECT S.ID,')) {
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
    const repository = new PostgresStudentRepository();
    const fixture = createPool();
    setPgPoolOverrideForTesting(fixture.pool);

    const byId = await repository.findById('student-001');
    assert.deepEqual(byId, {
      id: 'student-001',
      matricNumber: 'ECA/ND/2025/001',
      userId: 'user-001',
      fullName: 'Example Student',
      programmeId: 'programme-001',
      programmeName: 'Agricultural Technology',
      departmentId: 'department-001',
      departmentName: 'General Agriculture',
      schoolId: 'school-001',
      schoolName: 'School of Agriculture',
      level: 'ND I',
      sessionAdmitted: '2025/2026',
      academicStatus: 'Good Standing',
    });
    const idQuery = fixture.statements.find((entry) => entry.sql.startsWith('SELECT S.ID,'));
    assert.ok(idQuery);
    const readOnlyIndex = fixture.statements.findIndex((entry) => entry.sql === 'SET TRANSACTION READ ONLY');
    const selectIndex = fixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT S.ID,'));
    assert.ok(readOnlyIndex >= 0 && readOnlyIndex < selectIndex);
    assert.deepEqual(idQuery.params, ['student-001']);
    assert.ok(!idQuery.sql.includes('PASSWORD_HASH'));
    assert.ok(!idQuery.sql.includes('DATE_OF_BIRTH'));
    assert.ok(!idQuery.sql.includes('EMERGENCY_CONTACT'));
    assert.ok(!idQuery.sql.includes('NEXT_OF_KIN'));
    assert.ok(!idQuery.sql.includes('STUDENT_PAYMENTS'));
    assert.ok(!idQuery.sql.includes('STUDENT_FEE_OBLIGATIONS'));
    assert.equal(fixture.releaseCount(), 1);
    console.log('[PASS] Student lookup by ID returns only the approved minimal projection using a bound parameter.');

    const matricFixture = createPool();
    setPgPoolOverrideForTesting(matricFixture.pool);
    const byMatric = await repository.findByMatricNumber('ECA/ND/2025/001');
    assert.equal(byMatric?.id, 'student-001');
    const matricQuery = matricFixture.statements.find((entry) => entry.sql.startsWith('SELECT S.ID,'));
    assert.deepEqual(matricQuery?.params, ['ECA/ND/2025/001']);
    assert.ok(matricFixture.statements.some((entry) => entry.sql === 'SET TRANSACTION READ ONLY'));
    assert.equal(matricFixture.releaseCount(), 1);
    console.log('[PASS] Student lookup by matric number uses a bound parameter and releases its connection.');

    const emptyFixture = createPool([]);
    setPgPoolOverrideForTesting(emptyFixture.pool);
    assert.equal(await repository.findById('missing-student'), null);
    assert.equal(emptyFixture.releaseCount(), 1);
    console.log('[PASS] Missing student returns null without inventing a record.');

    const invalidFixture = createPool();
    setPgPoolOverrideForTesting(invalidFixture.pool);
    await assert.rejects(() => repository.findById('   '), /student id is invalid/);
    assert.equal(invalidFixture.statements.length, 0);
    console.log('[PASS] Invalid identifiers are rejected before opening a database connection.');

    console.log('RESULT: PostgreSQL read-only student repository contract tests passed (mocked connection; no database connection or SQL execution).');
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
  console.error('RESULT: PostgreSQL read-only student repository contract tests failed.');
  console.error(error);
  process.exitCode = 1;
});
