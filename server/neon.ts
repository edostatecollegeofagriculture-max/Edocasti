import dotenv from 'dotenv';
import pg from 'pg';

// Respect platform-injected environment variables (Render/CI); .env only fills gaps.
dotenv.config({ override: false });

const { Pool } = pg;
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const IS_POSTGRES_URL = /^postgres(?:ql)?:\/\//i.test(DATABASE_URL);

export type PgClientLike = {
  query: (text: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
  release: () => void;
};

export type PgPoolLike = {
  query: (text: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
  connect: () => Promise<PgClientLike>;
};

let pgPool: PgPoolLike | null = null;
let pgPoolOverride: PgPoolLike | null = null;
let postgresDisabled = false;

function isExplicitLocalIntegrationTest(): boolean {
  if (
    process.env.NODE_ENV !== 'test' ||
    process.env.EDOCASTI_TEST_ALLOW_INSECURE_LOCAL_PG !== 'true' ||
    (process.env.EDOCASTI_EXPECTED_DATABASE_NAME || '').trim() !== 'edocasti_test'
  ) {
    return false;
  }

  try {
    const parsed = new URL(DATABASE_URL);
    return (
      ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) &&
      parsed.pathname === '/edocasti_test'
    );
  } catch {
    return false;
  }
}

if (DATABASE_URL && IS_POSTGRES_URL) {
  try {
    const pool = new Pool({
      connectionString: DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
      // Plaintext is permitted only for the explicitly named local CI test database.
      // All other PostgreSQL connections retain certificate-verified TLS.
      ssl: isExplicitLocalIntegrationTest()
        ? false
        : { rejectUnauthorized: true },
    });

    pool.on('error', (err) => {
      console.warn(
        '[EDOCASTI] PostgreSQL pool idle-connection error:',
        (err as any)?.message || err
      );
    });

    pgPool = pool;
  } catch (err) {
    console.warn('[EDOCASTI] PostgreSQL pool initialization failed:', err);
    pgPool = null;
  }
} else if (DATABASE_URL) {
  console.log('[EDOCASTI] DATABASE_URL is not PostgreSQL; PostgreSQL-only legacy services are unavailable.');
} else {
  console.log('[EDOCASTI] PostgreSQL DATABASE_URL not configured.');
}

function getExpectedDatabaseName(): string {
  return (process.env.EDOCASTI_EXPECTED_DATABASE_NAME || '').trim();
}

function assertExpectedDatabaseConfigured(): string {
  const expected = getExpectedDatabaseName();

  if (!expected) {
    throw new Error(
      '[EDOCASTI] PostgreSQL access refused: EDOCASTI_EXPECTED_DATABASE_NAME must be explicitly configured.'
    );
  }

  return expected;
}

async function verifyDatabaseIdentity(client: PgClientLike): Promise<void> {
  const expected = assertExpectedDatabaseConfigured();

  const result = await client.query(
    'SELECT current_database() AS database_name'
  );

  const actual = String(result.rows?.[0]?.database_name || '').trim();

  if (!actual || actual !== expected) {
    throw new Error(
      `[EDOCASTI] PostgreSQL identity mismatch: expected database "${expected}", received "${actual || 'unknown'}". Connection refused.`
    );
  }
}

export function setPgPoolOverrideForTesting(pool: PgPoolLike | null): void {
  pgPoolOverride = pool;
}

export function isPostgresConfigured(): boolean {
  return Boolean(pgPoolOverride || (IS_POSTGRES_URL && DATABASE_URL && pgPool && !postgresDisabled));
}

export async function getPgClient(): Promise<PgClientLike | null> {
  if (!pgPoolOverride && (!IS_POSTGRES_URL || !pgPool)) return null;

  // Refuse before connecting if the required identity is not configured.
  assertExpectedDatabaseConfigured();

  let client: PgClientLike;

  try {
    client = pgPoolOverride
      ? await pgPoolOverride.connect()
      : await pgPool!.connect();
  } catch (err: any) {
    const msg = String(err?.message || err || '');

    const isHardFailure =
      msg.includes('password authentication failed') ||
      (msg.includes('database') && msg.includes('does not exist')) ||
      (msg.includes('role') && msg.includes('does not exist'));

    if (isHardFailure) {
      console.warn(
        '[EDOCASTI] PostgreSQL authentication/configuration failure - disabling until restart:',
        msg
      );
      postgresDisabled = true;
    } else {
      console.warn(
        '[EDOCASTI] PostgreSQL transient connection failure - will retry next call:',
        msg
      );
    }

    return null;
  }

  try {
    await verifyDatabaseIdentity(client);

    if (!pgPoolOverride) {
      postgresDisabled = false;
    }

    return client;
  } catch (err) {
    client.release();
    throw err;
  }
}

export async function testPostgresConnection(): Promise<boolean> {
  const client = await getPgClient();

  if (!client) return false;

  try {
    const res = await client.query('SELECT 1 AS connected');
    return Boolean(res.rows?.[0]?.connected === 1);
  } finally {
    client.release();
  }
}
