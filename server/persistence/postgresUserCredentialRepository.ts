import { withPostgresTransaction } from './postgresTransaction';

/**
 * Restricted credential projection for server-side authentication only.
 * Do not expose this type through API responses or general user lookups.
 */
export interface PostgresUserCredential {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  role: string;
  isActive: boolean;
  isLocked: boolean;
  failedLoginAttempts: number;
  departmentId: string | null;
  schoolId: string | null;
  createdAt: string;
  lastLogin: string | null;
}

export interface PostgresLoginAttemptState {
  id: string;
  email: string;
  isActive: boolean;
  isLocked: boolean;
  failedLoginAttempts: number;
}

type UserCredentialRow = Record<string, unknown>;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`[EDOCASTI] PostgreSQL authentication row has an invalid ${field}.`);
  }
  return value;
}

function nullableText(value: unknown): string | null {
  return value == null ? null : String(value);
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`[EDOCASTI] PostgreSQL authentication row has an invalid ${field}.`);
  }
  return value;
}

function requiredAttemptCount(value: unknown): number {
  const count = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(count) || count < 0 || count > 5) {
    throw new Error('[EDOCASTI] PostgreSQL authentication row has an invalid failed-login count.');
  }
  return count;
}

function mapCredential(row: UserCredentialRow): PostgresUserCredential {
  return {
    id: requiredText(row.id, 'id'),
    email: requiredText(row.email, 'email'),
    passwordHash: requiredText(row.password_hash, 'password_hash'),
    fullName: requiredText(row.full_name, 'full_name'),
    role: requiredText(row.role, 'role'),
    isActive: requiredBoolean(row.is_active, 'is_active'),
    isLocked: requiredBoolean(row.is_locked, 'is_locked'),
    failedLoginAttempts: requiredAttemptCount(row.failed_login_attempts),
    departmentId: nullableText(row.department_id),
    schoolId: nullableText(row.school_id),
    createdAt: requiredText(row.created_at, 'created_at'),
    lastLogin: nullableText(row.last_login),
  };
}

function mapAttemptState(row: UserCredentialRow): PostgresLoginAttemptState {
  return {
    id: requiredText(row.id, 'id'),
    email: requiredText(row.email, 'email'),
    isActive: requiredBoolean(row.is_active, 'is_active'),
    isLocked: requiredBoolean(row.is_locked, 'is_locked'),
    failedLoginAttempts: requiredAttemptCount(row.failed_login_attempts),
  };
}

const CREDENTIAL_SELECT = `
  SELECT
    id,
    email,
    password_hash,
    full_name,
    role,
    is_active,
    is_locked,
    failed_login_attempts,
    department_id,
    school_id,
    created_at,
    last_login
  FROM users
`;

const ATTEMPT_STATE_RETURNING = `
  RETURNING id, email, is_active, is_locked, failed_login_attempts
`;

function normalizeEmailCandidates(email: string): string[] {
  const value = requiredText(email, 'email').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new Error('[EDOCASTI] PostgreSQL authentication email is invalid.');
  }
  const primaryDomain = value.replace('@edocas.edu.ng', '@edocasti.edu.ng');
  const legacyAlias = primaryDomain.replace('@edocasti.edu.ng', '@edocas.edu.ng');
  return [...new Set([value, primaryDomain, legacyAlias])];
}

function assertSingleIdentity(rows: UserCredentialRow[]): void {
  if (rows.length > 1) {
    throw new Error('[EDOCASTI] PostgreSQL authentication identity is ambiguous; duplicate email records require review.');
  }
}

/**
 * Credential-only operations for the existing users table defined by
 * migration 010. No schema changes, route wiring, password reset handling,
 * session handling, or account creation are performed here.
 */
export class PostgresUserCredentialRepository {
  async findCredentialsByEmail(email: string): Promise<PostgresUserCredential | null> {
    const candidates = normalizeEmailCandidates(email);
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `${CREDENTIAL_SELECT}
         WHERE LOWER(email) = ANY($1::text[])
         ORDER BY id ASC
         LIMIT 2`,
        [candidates],
      );
      assertSingleIdentity(result.rows);
      return result.rows[0] ? mapCredential(result.rows[0]) : null;
    });
  }

  async findCredentialsById(userId: string): Promise<PostgresUserCredential | null> {
    const id = requiredText(userId, 'user id');
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `${CREDENTIAL_SELECT}
         WHERE id = $1
         LIMIT 1`,
        [id],
      );
      return result.rows[0] ? mapCredential(result.rows[0]) : null;
    });
  }

  /**
   * Atomically increments the existing five-attempt lockout counter.
   * The password hash observed during verification is part of the predicate,
   * so a concurrent password change cannot be followed by a stale failure.
   */
  async recordFailedLoginAttempt(
    userId: string,
    observedPasswordHash: string,
  ): Promise<PostgresLoginAttemptState | null> {
    const id = requiredText(userId, 'user id');
    const hash = requiredText(observedPasswordHash, 'observed password hash');
    return withPostgresTransaction(async (transaction) => {
      const result = await transaction.query(
        `UPDATE users
         SET
           failed_login_attempts = LEAST(failed_login_attempts + 1, 5),
           is_locked = CASE
             WHEN failed_login_attempts + 1 >= 5 THEN TRUE
             ELSE is_locked
           END
         WHERE id = $1
           AND password_hash = $2
           AND is_active = TRUE
           AND is_locked = FALSE
         ${ATTEMPT_STATE_RETURNING}`,
        [id, hash],
      );
      return result.rows[0] ? mapAttemptState(result.rows[0]) : null;
    });
  }

  /**
   * Clears failed attempts and records last login only if the password hash
   * is still the one verified and the account remains active and unlocked.
   */
  async recordSuccessfulLogin(
    userId: string,
    observedPasswordHash: string,
  ): Promise<PostgresLoginAttemptState | null> {
    const id = requiredText(userId, 'user id');
    const hash = requiredText(observedPasswordHash, 'observed password hash');
    return withPostgresTransaction(async (transaction) => {
      const result = await transaction.query(
        `UPDATE users
         SET failed_login_attempts = 0,
             last_login = CURRENT_TIMESTAMP::text
         WHERE id = $1
           AND password_hash = $2
           AND is_active = TRUE
           AND is_locked = FALSE
         ${ATTEMPT_STATE_RETURNING}`,
        [id, hash],
      );
      return result.rows[0] ? mapAttemptState(result.rows[0]) : null;
    });
  }
}

export const postgresUserCredentialRepository = new PostgresUserCredentialRepository();
