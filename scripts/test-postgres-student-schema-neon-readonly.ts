import assert from 'node:assert/strict';
import pg from 'pg';

const { Pool } = pg;
const DATABASE_NAME = 'edocasti_student_schema_test';
const ACKNOWLEDGEMENT = 'I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_STUDENT_SCHEMA_TEST_BRANCH';
const REQUIRED_COLUMNS: Record<string, string[]> = {
  users: ['id', 'email', 'password_hash', 'full_name', 'role', 'is_active', 'is_locked', 'failed_login_attempts', 'department_id', 'school_id', 'created_at', 'last_login'],
  auth_sessions: ['id', 'user_id', 'issued_at', 'expires_at', 'revoked_at', 'impersonated_by'],
  students: ['id', 'matric_number', 'user_id', 'programme_id', 'department_id', 'school_id', 'level', 'session_admitted', 'academic_status'],
  programmes: ['id', 'name'],
  departments: ['id', 'name'],
  schools: ['id', 'name'],
};

function requiredEnv(name: string): string {
  const value = (process.env[name] || '').trim();
  if (!value) throw new Error(`${name} is required; DATABASE_URL is never used as a fallback.`);
  return value;
}

function getConfig() {
  assert.equal(requiredEnv('EDOCASTI_STUDENT_SCHEMA_NEON_TEST_ALLOW_REMOTE'), ACKNOWLEDGEMENT,
    'Explicit disposable Neon student-schema-test acknowledgement is required.');
  const raw = requiredEnv('EDOCASTI_STUDENT_SCHEMA_NEON_TEST_DATABASE_URL');
  const expectedHost = requiredEnv('EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_HOST').toLowerCase();
  const expectedUser = requiredEnv('EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_USER');
  const expectedDatabase = requiredEnv('EDOCASTI_STUDENT_SCHEMA_NEON_TEST_EXPECTED_DATABASE_NAME');
  assert.equal(expectedDatabase, DATABASE_NAME, `Expected database must be exactly ${DATABASE_NAME}.`);
  const parsed = new URL(raw);
  assert.ok(['postgres:', 'postgresql:'].includes(parsed.protocol), 'Only PostgreSQL URLs are accepted.');
  assert.ok(parsed.hostname.endsWith('.neon.tech'), 'Only Neon PostgreSQL is accepted.');
  assert.equal(parsed.hostname.toLowerCase(), expectedHost, 'Neon hostname does not match the expected host.');
  assert.equal(decodeURIComponent(parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname), DATABASE_NAME, 'Unexpected database name.');
  assert.equal(decodeURIComponent(parsed.username), expectedUser, 'Database role does not match expected role.');
  assert.ok(parsed.password, 'Dedicated test URL must include its password.');
  for (const key of parsed.searchParams.keys()) {
    assert.ok(['sslmode', 'channel_binding'].includes(key), `Unexpected connection parameter: ${key}`);
    if (key === 'channel_binding') assert.equal(parsed.searchParams.get(key), 'require');
  }
  assert.ok(['require', 'verify-full'].includes((parsed.searchParams.get('sslmode') || '').toLowerCase()),
    'TLS must be explicitly required.');
  for (const key of parsed.searchParams.keys()) {
    assert.ok(['sslmode', 'channel_binding'].includes(key), `Unexpected connection parameter: ${key}`);
    if (key === 'channel_binding') assert.equal(parsed.searchParams.get(key), 'require');
  }
  parsed.search = '';
  return { connectionString: parsed.toString(), expectedHost, expectedUser };
}

async function main() {
  const config = getConfig();
  const pool = new Pool({
    connectionString: config.connectionString,
    max: 2,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 10000,
    ssl: { rejectUnauthorized: true },
    options: '-c default_transaction_read_only=on',
  });

  try {
    const identity = await pool.query(
      `SELECT current_database() AS database_name,
              current_user AS role_name,
              current_setting('default_transaction_read_only') AS default_read_only`
    );
    const actual = identity.rows[0] || {};
    assert.equal(actual.database_name, DATABASE_NAME);
    assert.equal(actual.role_name, config.expectedUser);
    assert.equal(actual.default_read_only, 'on');
    console.log('[PASS] Dedicated Neon host, database, role and read-only session identity verified.');

    const client = await pool.connect();
    let transactionOpen = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      const mode = await client.query('SHOW transaction_read_only');
      assert.equal(mode.rows[0]?.transaction_read_only, 'on');
      await client.query('ROLLBACK');
      transactionOpen = false;
    } finally {
      if (transactionOpen) await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    console.log('[PASS] PostgreSQL confirms the test connection cannot write within transactions.');

    const schema = await pool.query(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])`,
      [Object.keys(REQUIRED_COLUMNS)]
    );
    const found = new Map<string, Set<string>>();
    for (const row of schema.rows) {
      const table = String(row.table_name);
      const columns = found.get(table) ?? new Set<string>();
      columns.add(String(row.column_name));
      found.set(table, columns);
    }
    const missing: string[] = [];
    for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
      const actualColumns = found.get(table);
      if (!actualColumns) missing.push(`public.${table} (table)`);
      else for (const column of columns) {
        if (!actualColumns.has(column)) missing.push(`public.${table}.${column}`);
      }
    }
    assert.deepEqual(missing, [], `Neon schema is missing required columns: ${missing.join(', ')}`);
    console.log('[PASS] Actual Neon users, auth_sessions, students, programmes, departments and schools columns match migrations 010 and 018.');

    // Exercise the actual repository SQL only with fixed synthetic identifiers.
    // A matching row is treated as an unexpected fixture collision and never displayed.
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.EDOCASTI_EXPECTED_DATABASE_NAME = DATABASE_NAME;
    const neon = await import('../server/neon');
    neon.setPgPoolOverrideForTesting(pool);
    try {
      const { PostgresStudentRepository } = await import('../server/persistence/postgresStudentRepository');
      const repository = new PostgresStudentRepository();
      const byId = await repository.findById('__edocasti_student_schema_probe_nonexistent__');
      const byMatric = await repository.findByMatricNumber('__EDOCASTI_SCHEMA_PROBE_NONEXISTENT__');
      assert.equal(byId, null, 'Fixed synthetic ID unexpectedly matched a student; row details are intentionally suppressed.');
      assert.equal(byMatric, null, 'Fixed synthetic matric number unexpectedly matched a student; row details are intentionally suppressed.');
    } finally {
      neon.setPgPoolOverrideForTesting(null);
    }
    console.log('[PASS] Actual read-only student repository queries ran using fixed non-identifying probe values and returned no records.');
    console.log('RESULT: Dedicated Neon student schema read-only integration check passed.');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('RESULT: Dedicated Neon student schema read-only integration check failed.');
  console.error(error instanceof Error ? error.message : 'Unknown integration-test error.');
  process.exitCode = 1;
});
