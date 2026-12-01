import dotenv from 'dotenv';
import pg from 'pg';

dotenv.config({ override: true });

const { Pool } = pg;

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();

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

if (DATABASE_URL) {
  try {
    const pool = new Pool({
      connectionString: DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
      ssl: { rejectUnauthorized: false },
    });
    pool.on('error', (err) => {
      console.warn('[EDOCASTI] PostgreSQL pool idle-connection error:', (err as any)?.message || err);
    });
    pgPool = pool;
  } catch (err) {
    console.warn('[EDOCASTI] PostgreSQL pool init skipped - using local store:', err);
    pgPool = null;
  }
} else {
  console.log('[EDOCASTI] DATABASE_URL not configured - using local JSON/in-memory store.');
}

export function setPgPoolOverrideForTesting(pool: PgPoolLike | null): void {
  pgPoolOverride = pool;
}

export function isPostgresConfigured(): boolean {
  return Boolean(pgPoolOverride || (DATABASE_URL && pgPool && !postgresDisabled));
}

export async function getPgClient(): Promise<PgClientLike | null> {
  if (pgPoolOverride) {
    return await pgPoolOverride.connect();
  }
  if (!pgPool) return null;
  try {
    const client = await pgPool.connect();
    postgresDisabled = false;
    return client;
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    const isHardFailure =
      msg.includes('password authentication failed') ||
      (msg.includes('database') && msg.includes('does not exist')) ||
      (msg.includes('role') && msg.includes('does not exist'));
    if (isHardFailure) {
      console.warn(
        '[EDOCASTI] PostgreSQL hard-failure (auth/config) - disabling until restart:',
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
}

export async function testPostgresConnection(): Promise<boolean> {
  if (pgPoolOverride) {
    try {
      const res = await pgPoolOverride.query('SELECT 1 AS connected');
      return Boolean(res.rows?.[0]?.connected === 1);
    } catch {
      return false;
    }
  }
  if (!pgPool) return false;
  try {
    const res = await pgPool.query('SELECT 1 AS connected');
    postgresDisabled = false;
    return Boolean(res.rows?.[0]?.connected === 1);
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    if (
      msg.includes('password authentication failed') ||
      (msg.includes('database') && msg.includes('does not exist')) ||
      (msg.includes('role') && msg.includes('does not exist'))
    ) {
      postgresDisabled = true;
    }
    return false;
  }
}