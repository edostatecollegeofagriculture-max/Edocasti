import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync(new URL('../database/migrations/010_core_entities_and_legacy_finance.sql', import.meta.url), 'utf8');
const authMigration = fs.readFileSync(new URL('../database/migrations/018_postgres_auth_sessions_and_reset_tokens.sql', import.meta.url), 'utf8');
const studentRepository = fs.readFileSync(new URL('../server/persistence/postgresStudentRepository.ts', import.meta.url), 'utf8');
const hostedApi = fs.readFileSync(new URL('../server/vercelApi.ts', import.meta.url), 'utf8');

function tableBody(source: string, table: string): string {
  const match = source.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`, 'i'));
  assert.ok(match, `Expected CREATE TABLE for ${table}`);
  return match[1];
}

const expectedColumns: Record<string, string[]> = {
  students: ['id', 'matric_number', 'user_id', 'programme_id', 'department_id', 'school_id', 'level', 'session_admitted', 'academic_status'],
  users: ['id', 'full_name'],
  programmes: ['id', 'name'],
  departments: ['id', 'name'],
  schools: ['id', 'name'],
};

for (const [table, columns] of Object.entries(expectedColumns)) {
  const body = tableBody(migration, table);
  for (const column of columns) {
    assert.match(body, new RegExp(`(^|\\n)\\s*${column}\\s`, 'i'), `${table}.${column} must exist in migration 010`);
  }
  console.log(`[PASS] Migration 010 defines the columns required from ${table}.`);
}

const sessions = tableBody(authMigration, 'auth_sessions');
for (const column of ['id', 'user_id', 'issued_at', 'expires_at', 'revoked_at', 'impersonated_by']) {
  assert.match(sessions, new RegExp(`(^|\\n)\\s*${column}\\s`, 'i'), `auth_sessions.${column} must exist in migration 018`);
}
console.log('[PASS] Migration 018 defines the durable session columns required by hosted authentication.');

for (const column of [
  'matric_number', 'user_id', 'programme_id', 'department_id',
  'school_id', 'level', 'session_admitted', 'academic_status',
  'programmes.id', 'programmes.name',
  'departments.id', 'departments.name',
  'schools.id', 'schools.name',
]) {
  assert.ok(hostedApi.includes(`'${column}'`), `Hosted readiness check must require ${column}`);
}
for (const column of [
  'password_hash', 'full_name', 'role', 'is_active', 'is_locked',
  'failed_login_attempts', 'created_at', 'last_login',
  'issued_at', 'expires_at', 'revoked_at', 'impersonated_by',
]) {
  assert.ok(hostedApi.includes(`'${column}'`), `Hosted readiness check must require ${column}`);
}
console.log('[PASS] Hosted health readiness requirements cover the same student and auth columns defined by migrations 010 and 018.');

for (const field of [
  's.id', 's.matric_number', 's.user_id', 'u.full_name',
  's.programme_id', 'p.name AS programme_name',
  's.department_id', 'd.name AS department_name',
  's.school_id', 'sc.name AS school_name',
  's.level', 's.session_admitted', 's.academic_status',
]) {
  assert.ok(studentRepository.includes(field), `Student repository projection must select ${field}`);
}
assert.match(studentRepository, /SET TRANSACTION READ ONLY/);
assert.match(studentRepository, /WHERE s\.id = \$1/);
assert.match(studentRepository, /WHERE s\.matric_number = \$1/);
console.log('[PASS] Read-only student repository projection matches migration 010 and uses parameterized lookups.');

const routeStart = hostedApi.indexOf("app.get('/api/v1/students/:studentId/summary'");
assert.ok(routeStart >= 0, 'Hosted student summary route must exist');
const routeEnd = hostedApi.indexOf("app.get('/api/v1/auth/me'", routeStart);
assert.ok(routeEnd > routeStart, 'Hosted student summary route must have a bounded source section');
const route = hostedApi.slice(routeStart, routeEnd);
assert.match(route, /req\.authUser\.role !== 'SUPER_ADMIN'/);
assert.match(route, /matricNumber: student\.matricNumber/);
assert.doesNotMatch(route, /userId: student\.userId/);
assert.doesNotMatch(route, /dateOfBirth|emergencyContact|nextOfKin|passwordHash|phone:/i);
console.log('[PASS] Hosted route is Super Admin-only and does not serialize internal user ID or sensitive student fields.');

const neonCheck = fs.readFileSync(new URL('./test-postgres-student-schema-neon-readonly.ts', import.meta.url), 'utf8');
assert.match(neonCheck, /edocasti_student_schema_test/);
assert.match(neonCheck, /EDOCASTI_STUDENT_SCHEMA_NEON_TEST_DATABASE_URL/);
assert.match(neonCheck, /DATABASE_URL is never used as a fallback/);
assert.match(neonCheck, /default_transaction_read_only=on/);
assert.match(neonCheck, /BEGIN/);
assert.match(neonCheck, /ROLLBACK/);
assert.match(neonCheck, /information_schema\.columns/);
assert.match(neonCheck, /__edocasti_student_schema_probe_nonexistent__/);
assert.match(neonCheck, /__EDOCASTI_SCHEMA_PROBE_NONEXISTENT__/);
assert.doesNotMatch(neonCheck, /\\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\\s/i);
console.log('[PASS] Neon integration harness is isolated, read-only, uses synthetic probes, and contains no schema/data mutation statements.');

console.log('RESULT: PostgreSQL student schema contract passed (migration/source inspection only; no database connection or SQL execution).');
