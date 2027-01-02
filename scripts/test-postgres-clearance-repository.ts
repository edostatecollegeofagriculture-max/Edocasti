import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  setPgPoolOverrideForTesting,
  type PgClientLike,
  type PgPoolLike,
} from '../server/neon';
import { PostgresClearanceRepository } from '../server/persistence/postgresClearanceRepository';

const expectedDatabase = 'edocasti_clearance_contract_test';
const originalExpectedDatabase = process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

const contextRow = {
  student_id: 'student-001', user_id: 'user-001', matric_number: 'ECA/ND/2025/001',
  student_photo_url: null, programme_id: 'programme-001', programme_name: 'Agricultural Technology',
  programme_qualification: 'ND', department_id: 'department-001', department_name: 'General Agriculture',
  school_id: 'school-001', level: 'ND I', session_admitted: '2025/2026', academic_status: 'Good Standing',
  user_email: 'student@example.test', user_full_name: 'Example Student', user_photo_url: null,
  application_id: 'application-001', application_user_id: 'user-001', application_number: 'APP-001',
  application_programme_id: 'programme-001', application_session: '2025/2026', application_status: 'ACCEPTED',
  admission_decision_status: 'ADMITTED', application_photo_url: null, application_decision_at: '2025-01-01T00:00:00.000Z',
};

function createPool(respond: (sql: string, params: unknown[] | undefined) => Record<string, unknown>[] = () => []) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  let releases = 0;
  const client: PgClientLike = {
    async query(sql, params) {
      const normalized = sql.trim().replace(/\\s+/g, ' ').toUpperCase();
      statements.push({ sql: normalized, params });
      if (normalized.startsWith('SELECT CURRENT_DATABASE()')) return { rows: [{ database_name: expectedDatabase }], rowCount: 1 };
      const rows = respond(normalized, params);
      return { rows, rowCount: rows.length };
    },
    release() { releases += 1; },
  };
  const pool: PgPoolLike = { async query() { return { rows: [], rowCount: 0 }; }, async connect() { return client; } };
  return { pool, statements, releaseCount: () => releases };
}

async function main() {
  try {
    const migration = fs.readFileSync(path.resolve(process.cwd(), 'database/migrations/019_postgres_clearance_records_and_corrections.sql'), 'utf8');
    const migrationRunner = fs.readFileSync(path.resolve(process.cwd(), 'server/services/migrations.ts'), 'utf8');
    assert.match(migration, /ADD COLUMN IF NOT EXISTS admission_decision_status/);
    assert.match(migration, /CREATE TABLE IF NOT EXISTS student_clearances/);
    assert.match(migration, /CREATE TABLE IF NOT EXISTS fee_status_corrections/);
    assert.match(migration, /CREATE TABLE IF NOT EXISTS ecasti_application_settings/);
    assert.match(migration, /jsonb_array_elements/);
    assert.match(migration, /ON CONFLICT \(id\) DO NOTHING/);
    assert.match(migration, /NULLIF\(item\.record->>'correctedAt', ''\)::timestamptz/);
    assert.doesNotMatch(migration, /COALESCE\(NULLIF\(item\.record->>'correctedAt'/, 'A missing correction timestamp must not be replaced with migration time.');
    assert.doesNotMatch(migrationRunner, /'019_postgres_clearance_records_and_corrections'/);
    console.log('[PASS] Clearance schema migration preserves JSONB snapshots and remains outside automatic migrations.');

    const repository = new PostgresClearanceRepository();
    const contextFixture = createPool((sql) => {
      if (sql.startsWith('SELECT S.ID AS STUDENT_ID')) return [contextRow];
      if (sql.startsWith('SELECT PAYLOAD FROM STUDENT_CLEARANCES')) return [{ payload: { id: 'clr-1', studentId: 'student-001', status: 'ISSUED', clearanceReference: 'CLR/EDOCASTI/2025/ABCD1234' } }];
      if (sql.startsWith('SELECT PAYLOAD FROM FEE_STATUS_CORRECTIONS')) return [{ payload: { id: 'fsc-1', studentId: 'student-001', feeItemId: 'acceptance-student-001', status: 'UNPAID', correctedAt: '2025-02-01T00:00:00.000Z' } }];
      if (sql.startsWith('SELECT SETTING_KEY')) return [{ setting_key: 'currentSession', setting_value: '2025/2026' }, { setting_key: 'currentSemester', setting_value: 'First Semester' }];
      return [];
    });
    setPgPoolOverrideForTesting(contextFixture.pool);
    const context = await repository.findContextByUserId('user-001');
    assert.equal(context?.student.id, 'student-001');
    assert.equal(context?.user.email, 'student@example.test');
    assert.equal(context?.application?.admissionDecisionStatus, 'ADMITTED');
    assert.equal(context?.clearanceRecord?.status, 'ISSUED');
    assert.equal(context?.latestFeeStatusCorrection?.id, 'fsc-1');
    assert.deepEqual(context?.settings, { currentSession: '2025/2026', currentSemester: 'First Semester' });
    assert.ok(contextFixture.statements.some((entry) => entry.sql === 'SET TRANSACTION READ ONLY'));
    assert.ok(contextFixture.statements.every((entry) => !entry.sql.includes('PASSWORD_HASH') && !entry.sql.includes('DATE_OF_BIRTH')));
    assert.equal(contextFixture.releaseCount(), 1);
    console.log('[PASS] Clearance context reads linked student, accepted admission, clearance snapshot, latest correction and required settings in a read-only transaction.');

    const missingFixture = createPool(() => []);
    setPgPoolOverrideForTesting(missingFixture.pool);
    assert.equal(await repository.findContextByUserId('missing-user'), null);
    console.log('[PASS] Missing student context returns null.');

    const duplicateFixture = createPool((sql) => sql.startsWith('SELECT S.ID AS STUDENT_ID') ? [contextRow, { ...contextRow, application_id: 'application-002' }] : []);
    setPgPoolOverrideForTesting(duplicateFixture.pool);
    await assert.rejects(() => repository.findContextByUserId('user-001'), /Multiple admission applications/);
    console.log('[PASS] Ambiguous admission applications fail closed.');

    const correctionFixture = createPool((sql) => sql.startsWith('SELECT PAYLOAD FROM FEE_STATUS_CORRECTIONS') ? [{ payload: { id: 'fsc-2', status: 'UNPAID' } }] : []);
    setPgPoolOverrideForTesting(correctionFixture.pool);
    const correction = await repository.findFeeStatusCorrection('student-001', ['acceptance-student-001', 'obligation-obligation-001']);
    assert.equal(correction?.id, 'fsc-2');
    const correctionQuery = correctionFixture.statements.find((entry) => entry.sql.startsWith('SELECT PAYLOAD FROM FEE_STATUS_CORRECTIONS'))!;
    assert.deepEqual(correctionQuery.params, ['student-001', ['acceptance-student-001', 'obligation-obligation-001']]);
    console.log('[PASS] Fee correction lookup uses student-scoped bound parameters and ordered latest-record selection.');

    const newRecord = { id: 'clr-new', studentId: 'student-001', status: 'ELIGIBLE', clearanceReference: 'CLR/EDOCASTI/2027/ABCDEF12', createdAt: '2027-01-02T00:00:00.000Z' };
    const insertFixture = createPool((sql) => sql.startsWith('INSERT INTO STUDENT_CLEARANCES') ? [{ payload: newRecord }] : []);
    setPgPoolOverrideForTesting(insertFixture.pool);
    assert.deepEqual(await repository.saveClearanceRecord(newRecord, {
      actorUserId: 'admin-001',
      action: 'POST_ADMISSION_CLEARANCE_INITIATED',
      details: { studentId: 'student-001' },
      ipAddress: '127.0.0.1',
    }), newRecord);
    assert.ok(insertFixture.statements.some((entry) => entry.sql.startsWith('SELECT PG_ADVISORY_XACT_LOCK')));
    assert.ok(insertFixture.statements.some((entry) => entry.sql.startsWith('INSERT INTO FEE_AUDIT_LOGS')));
    assert.ok(insertFixture.statements.findIndex((entry) => entry.sql.startsWith('INSERT INTO FEE_AUDIT_LOGS')) < insertFixture.statements.findIndex((entry) => entry.sql === 'COMMIT'));
    console.log('[PASS] Clearance creation and immutable audit event commit in the same serialized transaction.');

    const issuedPayload = { id: 'clr-old', studentId: 'student-001', status: 'ISSUED', clearanceReference: 'CLR/EDOCASTI/2025/ABCD1234', issuedAt: '2025-01-01T00:00:00.000Z', documentReference: 'ELIG-001' };
    let updatedPayload: Record<string, unknown> | null = null;
    const issuedFixture = createPool((sql, params) => {
      if (sql.startsWith('SELECT ID, STATUS, CLEARANCE_REFERENCE, PAYLOAD')) return [{ id: 'clr-old', status: 'ISSUED', clearance_reference: 'CLR/EDOCASTI/2025/ABCD1234', payload: issuedPayload }];
      if (sql.startsWith('UPDATE STUDENT_CLEARANCES')) { updatedPayload = JSON.parse(String(params?.[2])); return [{ payload: updatedPayload }]; }
      return [];
    });
    setPgPoolOverrideForTesting(issuedFixture.pool);
    const savedIssued = await repository.saveClearanceRecord({ ...issuedPayload, status: 'PAYMENT_REQUIRED', paymentStatus: 'PENDING' });
    assert.deepEqual(savedIssued, issuedPayload);
    assert.equal(updatedPayload, null);
    assert.equal(issuedFixture.statements.some((entry) => entry.sql.startsWith('UPDATE STUDENT_CLEARANCES')), false);
    console.log('[PASS] Existing ISSUED clearance status and historical document snapshot are returned unchanged without a write.');

    const revokedFixture = createPool((sql) => sql.startsWith('SELECT ID, STATUS, CLEARANCE_REFERENCE, PAYLOAD') ? [{ id: 'clr-revoked', status: 'REVOKED', clearance_reference: 'CLR/EDOCASTI/2025/REVOKED1', payload: { id: 'clr-revoked', studentId: 'student-001', status: 'REVOKED', clearanceReference: 'CLR/EDOCASTI/2025/REVOKED1' } }] : []);
    setPgPoolOverrideForTesting(revokedFixture.pool);
    await assert.rejects(() => repository.saveClearanceRecord({ ...newRecord, status: 'ELIGIBLE' }), /Revoked clearance cannot be reactivated/);
    console.log('[PASS] REVOKED clearance records cannot be reactivated.');

    const invalidFixture = createPool();
    setPgPoolOverrideForTesting(invalidFixture.pool);
    await assert.rejects(() => repository.saveClearanceRecord({ ...newRecord, status: 'UNKNOWN' }), /clearance status is invalid/);
    assert.equal(invalidFixture.statements.length, 0);
    console.log('[PASS] Invalid clearance status is rejected before opening a database connection.');

    console.log('RESULT: PostgreSQL clearance repository contract tests passed (mocked connection; no database connection or SQL execution).');
  } finally {
    setPgPoolOverrideForTesting(null);
    if (originalExpectedDatabase === undefined) delete process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
    else process.env.EDOCASTI_EXPECTED_DATABASE_NAME = originalExpectedDatabase;
  }
}

main().catch((error) => { console.error('RESULT: PostgreSQL clearance repository contract tests failed.'); console.error(error); process.exitCode = 1; });