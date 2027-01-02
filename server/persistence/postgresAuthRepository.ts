import crypto from 'node:crypto';
import { withPostgresTransaction } from './postgresTransaction';

export interface PostgresAuthSession {
  id: string;
  userId: string;
  issuedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  impersonatedBy: string | null;
}

export interface PostgresIssuedResetToken {
  id: string;
  userId: string;
  expiresAt: string;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`[EDOCASTI] PostgreSQL authentication ${field} is invalid.`);
  }
  return value.trim();
}

function validSha256(value: string): string {
  const hash = requiredText(value, 'reset-token hash').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error('[EDOCASTI] Password reset token hash must be a SHA-256 hex digest.');
  }
  return hash;
}

function mapSession(row: Record<string, unknown>): PostgresAuthSession {
  return {
    id: requiredText(row.id, 'session id'),
    userId: requiredText(row.user_id, 'session user id'),
    issuedAt: requiredText(String(row.issued_at ?? ''), 'session issue time'),
    expiresAt: requiredText(String(row.expires_at ?? ''), 'session expiry'),
    revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
    impersonatedBy: row.impersonated_by == null ? null : String(row.impersonated_by),
  };
}

/**
 * Durable PostgreSQL session and password-reset storage.
 * Raw JWTs and raw reset tokens are never persisted; only JWT jti values and
 * SHA-256 reset-token digests are stored. This repository does not issue JWTs,
 * send email, or alter routes.
 */
export class PostgresAuthRepository {
  async createSession(input: {
    id: string;
    userId: string;
    issuedAt: string;
    expiresAt: string;
    impersonatedBy?: string | null;
    impersonatorSessionId?: string | null;
  }): Promise<PostgresAuthSession> {
    const id = requiredText(input.id, 'session id');
    const userId = requiredText(input.userId, 'session user id');
    const issuedAt = requiredText(input.issuedAt, 'session issue time');
    const expiresAt = requiredText(input.expiresAt, 'session expiry');
    return withPostgresTransaction(async (tx) => {
      const result = await tx.query(
        `INSERT INTO auth_sessions
          (id, user_id, issued_at, expires_at, impersonated_by)
         SELECT $1, u.id, $3::timestamptz, $4::timestamptz, $5
         FROM users u
         WHERE u.id = $2 AND u.is_active = TRUE AND u.is_locked = FALSE
           AND (
             $5::text IS NULL OR (
               $6::text IS NOT NULL AND EXISTS (
                 SELECT 1
                 FROM users admin
                 JOIN auth_sessions admin_session
                   ON admin_session.user_id = admin.id
                 WHERE admin.id = $5
                   AND admin.role = 'SUPER_ADMIN'
                   AND admin.is_active = TRUE
                   AND admin.is_locked = FALSE
                   AND admin_session.id = $6
                   AND admin_session.revoked_at IS NULL
                   AND admin_session.expires_at > CURRENT_TIMESTAMP
                   AND admin_session.impersonated_by IS NULL
               )
             )
           )
         RETURNING id, user_id, issued_at::text, expires_at::text, revoked_at::text, impersonated_by`,
        [id, userId, issuedAt, expiresAt, input.impersonatedBy ?? null, input.impersonatorSessionId ?? null],
      );
      if (!result.rows[0]) {
        throw new Error('[EDOCASTI] Cannot create a session for a missing, inactive or locked user.');
      }
      return mapSession(result.rows[0]);
    });
  }

  async findActiveSession(id: string, userId: string): Promise<PostgresAuthSession | null> {
    const sessionId = requiredText(id, 'session id');
    const ownerId = requiredText(userId, 'session user id');
    return withPostgresTransaction(async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY');
      const result = await tx.query(
        `SELECT s.id, s.user_id, s.issued_at::text, s.expires_at::text,
                s.revoked_at::text, s.impersonated_by
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = $1 AND s.user_id = $2
           AND s.revoked_at IS NULL
           AND s.expires_at > CURRENT_TIMESTAMP
           AND u.is_active = TRUE AND u.is_locked = FALSE
         LIMIT 1`,
        [sessionId, ownerId],
      );
      return result.rows[0] ? mapSession(result.rows[0]) : null;
    });
  }

  async revokeSession(id: string, userId: string): Promise<boolean> {
    const sessionId = requiredText(id, 'session id');
    const ownerId = requiredText(userId, 'session user id');
    return withPostgresTransaction(async (tx) => {
      const result = await tx.query(
        `UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING id`,
        [sessionId, ownerId],
      );
      if (result.rows.length !== 1) return false;
      // Signing out the initiating administrator also closes every active
      // impersonation session attributed to that administrator.
      await tx.query(
        `UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP
         WHERE impersonated_by = $1 AND revoked_at IS NULL`,
        [ownerId],
      );
      return true;
    });
  }

  async revokeAllSessions(userId: string, exceptSessionId?: string | null): Promise<number> {
    const ownerId = requiredText(userId, 'session user id');
    return withPostgresTransaction(async (tx) => {
      const result = await tx.query(
        `UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP
         WHERE (user_id = $1 OR impersonated_by = $1) AND revoked_at IS NULL
           AND (user_id <> $1 OR $2::text IS NULL OR id <> $2)
         RETURNING id`,
        [ownerId, exceptSessionId ? requiredText(exceptSessionId, 'session id') : null],
      );
      return result.rowCount ?? result.rows.length;
    });
  }

  /**
   * Changes a password only if the previously verified hash is still current.
   * Revokes every active session in the same transaction.
   */
  async changePassword(input: {
    userId: string;
    observedPasswordHash: string;
    newPasswordHash: string;
  }): Promise<boolean> {
    const userId = requiredText(input.userId, 'password-change user id');
    const observedHash = requiredText(input.observedPasswordHash, 'observed password hash');
    const newHash = requiredText(input.newPasswordHash, 'new password hash');
    return withPostgresTransaction(async (tx) => {
      const updated = await tx.query(
        `UPDATE users
         SET password_hash = $3,
             failed_login_attempts = 0,
             is_locked = FALSE
         WHERE id = $1
           AND password_hash = $2
           AND is_active = TRUE
         RETURNING id`,
        [userId, observedHash, newHash],
      );
      if (updated.rows.length !== 1) return false;
      await tx.query(
        `UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP
         WHERE (user_id = $1 OR impersonated_by = $1) AND revoked_at IS NULL`,
        [userId],
      );
      return true;
    });
  }

  async issuePasswordResetToken(input: {
    userId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<PostgresIssuedResetToken> {
    const userId = requiredText(input.userId, 'reset-token user id');
    const tokenHash = validSha256(input.tokenHash);
    const expiresAt = requiredText(input.expiresAt, 'reset-token expiry');
    const id = `prt-${crypto.randomUUID()}`;
    return withPostgresTransaction(async (tx) => {
      await tx.query(
        `UPDATE password_reset_tokens
         SET used_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND used_at IS NULL`,
        [userId],
      );
      const result = await tx.query(
        `INSERT INTO password_reset_tokens
          (id, user_id, token_hash, created_at, expires_at)
         SELECT $1, u.id, $2, CURRENT_TIMESTAMP, $3::timestamptz
         FROM users u WHERE u.id = $4 AND u.is_active = TRUE
         RETURNING id, user_id, expires_at::text`,
        [id, tokenHash, expiresAt, userId],
      );
      if (!result.rows[0]) {
        throw new Error('[EDOCASTI] Cannot issue a reset token for a missing or inactive user.');
      }
      return {
        id: requiredText(result.rows[0].id, 'reset-token id'),
        userId: requiredText(result.rows[0].user_id, 'reset-token user id'),
        expiresAt: requiredText(String(result.rows[0].expires_at ?? ''), 'reset-token expiry'),
      };
    });
  }

  /**
   * Consumes a reset digest and updates the password in one transaction.
   * A token can succeed once only; all existing sessions are revoked atomically.
   */
  async consumePasswordResetToken(tokenHashInput: string, newPasswordHashInput: string): Promise<string | null> {
    const tokenHash = validSha256(tokenHashInput);
    const passwordHash = requiredText(newPasswordHashInput, 'new password hash');
    return withPostgresTransaction(async (tx) => {
      const selected = await tx.query(
        `SELECT id, user_id FROM password_reset_tokens
         WHERE token_hash = $1 AND used_at IS NULL
           AND expires_at > CURRENT_TIMESTAMP
         FOR UPDATE`,
        [tokenHash],
      );
      if (!selected.rows[0]) return null;
      const tokenId = requiredText(selected.rows[0].id, 'reset-token id');
      const userId = requiredText(selected.rows[0].user_id, 'reset-token user id');
      const consumed = await tx.query(
        `UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND used_at IS NULL
         RETURNING id`,
        [tokenId],
      );
      if (consumed.rows.length !== 1) return null;
      const updated = await tx.query(
        `UPDATE users
         SET password_hash = $2, failed_login_attempts = 0, is_locked = FALSE
         WHERE id = $1 AND is_active = TRUE
         RETURNING id`,
        [userId, passwordHash],
      );
      if (updated.rows.length !== 1) {
        throw new Error('[EDOCASTI] Password reset user is missing or inactive; transaction rolled back.');
      }
      await tx.query(
        `UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP
         WHERE (user_id = $1 OR impersonated_by = $1) AND revoked_at IS NULL`,
        [userId],
      );
      return userId;
    });
  }
}

export const postgresAuthRepository = new PostgresAuthRepository();
