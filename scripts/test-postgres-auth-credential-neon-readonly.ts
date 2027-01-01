const REQUIRED_ACKNOWLEDGEMENT = 'I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_AUTH_TEST_BRANCH';

function requiredEnv(name: string): string {
  const value = (process.env[name] || '').trim();
  if (!value) throw new Error(`${name} is required; DATABASE_URL is never used as a fallback.`);
  return value;
}

async function main(): Promise<void> {
  const connectionString = requiredEnv('EDOCASTI_AUTH_NEON_TEST_DATABASE_URL');
  if (requiredEnv('EDOCASTI_AUTH_NEON_TEST_ALLOW_REMOTE') !== REQUIRED_ACKNOWLEDGEMENT) {
    throw new Error('Explicit disposable Neon authentication-test acknowledgement is required.');
  }

  const expectedHost = requiredEnv('EDOCASTI_AUTH_NEON_TEST_EXPECTED_HOST').toLowerCase();
  const expectedDatabase = requiredEnv('EDOCASTI_AUTH_NEON_TEST_EXPECTED_DATABASE_NAME');
  const expectedUser = requiredEnv('EDOCASTI_AUTH_NEON_TEST_EXPECTED_USER');
  const parsed = new URL(connectionString);

  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('Authentication test URL must use PostgreSQL.');
  }
  if (!parsed.hostname.endsWith('.neon.tech') || parsed.hostname.toLowerCase() !== expectedHost) {
    throw new Error('Authentication test URL host does not match the explicitly expected Neon host.');
  }
  if (decodeURIComponent(parsed.pathname.replace(/^\\//, '')) !== expectedDatabase) {
    throw new Error('Authentication test URL database does not match the explicitly expected database.');
  }
  if (decodeURIComponent(parsed.username) !== expectedUser || !parsed.password) {
    throw new Error('Authentication test URL role does not match the explicitly expected role.');
  }
  if (!['require', 'verify-full'].includes((parsed.searchParams.get('sslmode') || '').toLowerCase())) {
    throw new Error('Authentication test URL must explicitly require TLS.');
  }

  // The Neon client module reads DATABASE_URL during module initialization.
  // Set it exclusively from the dedicated AUTH test variable; never inherit the
  // application or payment-test DATABASE_URL.
  process.env.DATABASE_URL = connectionString;
  process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

  const { getPgClient } = await import('../server/neon');
  const client = await getPgClient();
  if (!client) throw new Error('Dedicated Neon authentication-test connection is unavailable.');

  try {
    await client.query('BEGIN READ ONLY');
    const identity = await client.query(
      'SELECT current_database() AS database_name, current_user AS role_name, current_setting(\'transaction_read_only\') AS read_only'
    );
    const actual = identity.rows[0] || {};
    if (actual.database_name !== expectedDatabase || actual.role_name !== expectedUser || actual.read_only !== 'on') {
      throw new Error('Neon database, role or read-only transaction identity check failed.');
    }

    const table = await client.query(
      "SELECT to_regclass('public.users') AS users_table"
    );
    if (!table.rows[0]?.users_table) {
      throw new Error('The disposable Neon test database does not yet contain public.users. No schema was created or changed.');
    }

    const columns = await client.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'users'`
    );
    const actualColumns = new Set(columns.rows.map((row: Record<string, unknown>) => String(row.column_name)));
    const requiredColumns = [
      'id', 'email', 'password_hash', 'full_name', 'role', 'is_active',
      'is_locked', 'failed_login_attempts', 'department_id', 'school_id',
      'created_at', 'last_login',
    ];
    const missing = requiredColumns.filter((column) => !actualColumns.has(column));
    if (missing.length) {
      throw new Error(`Neon public.users is missing required migration-010 columns: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
    console.log('[PASS] Dedicated Neon endpoint, database, role and read-only transaction identity verified.');
    console.log('[PASS] Actual public.users credential columns match migration 010.');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* preserve original error */ }
    throw error;
  } finally {
    client.release();
  }

  const { PostgresUserCredentialRepository } = await import('../server/persistence/postgresUserCredentialRepository');
  const repository = new PostgresUserCredentialRepository();
  const probe = await repository.findCredentialsByEmail('edocasti-auth-schema-probe-nobody@example.invalid');
  if (probe !== null) {
    throw new Error('The fixed synthetic schema-probe address unexpectedly matched a user; no credential data will be displayed.');
  }
  console.log('[PASS] Actual Neon credential lookup executed successfully and returned no matching identity.');
  console.log('[PASS] No user credential rows or real student identities were selected.');
  console.log('RESULT: PostgreSQL authentication credential repository Neon read-only integration test passed.');
}

main().catch((error) => {
  console.error('RESULT: PostgreSQL authentication credential repository Neon read-only integration test failed.');
  console.error(error instanceof Error ? error.message : 'Unknown integration-test failure.');
  process.exitCode = 1;
});
