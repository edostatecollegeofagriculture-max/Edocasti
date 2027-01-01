import { withPostgresTransaction } from './postgresTransaction';
import type { RepositoryReader } from './repositoryContracts';

/**
 * Minimal internal user projection for identity and authorization lookups.
 * Authentication credentials, contact phone, photo and other profile data
 * are deliberately excluded. This repository never returns password hashes.
 */
export interface PostgresUserSummary {
  id: string;
  email: string;
  fullName: string;
  role: string;
  isActive: boolean;
  isLocked: boolean;
  departmentId: string | null;
  schoolId: string | null;
  createdAt: string;
  lastLogin: string | null;
}

type UserRow = Record<string, unknown>;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`[EDOCASTI] PostgreSQL user row has an invalid ${field}.`);
  }
  return value;
}

function nullableText(value: unknown): string | null {
  return value == null ? null : String(value);
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`[EDOCASTI] PostgreSQL user row has an invalid ${field}.`);
  }
  return value;
}

function mapUser(row: UserRow): PostgresUserSummary {
  return {
    id: requiredText(row.id, 'id'),
    email: requiredText(row.email, 'email'),
    fullName: requiredText(row.full_name, 'full_name'),
    role: requiredText(row.role, 'role'),
    isActive: requiredBoolean(row.is_active, 'is_active'),
    isLocked: requiredBoolean(row.is_locked, 'is_locked'),
    departmentId: nullableText(row.department_id),
    schoolId: nullableText(row.school_id),
    createdAt: requiredText(row.created_at, 'created_at'),
    lastLogin: nullableText(row.last_login),
  };
}

const USER_SUMMARY_SELECT = `
  SELECT
    id,
    email,
    full_name,
    role,
    is_active,
    is_locked,
    department_id,
    school_id,
    created_at,
    last_login
  FROM users
`;

function assertSingleMatch(rows: UserRow[]): void {
  if (rows.length > 1) {
    throw new Error('[EDOCASTI] PostgreSQL user lookup is ambiguous; duplicate identity records require review.');
  }
}

export class PostgresUserRepository
  implements RepositoryReader<PostgresUserSummary, string>
{
  async findById(id: string): Promise<PostgresUserSummary | null> {
    const userId = requiredText(id, 'user id');
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `${USER_SUMMARY_SELECT}
         WHERE id = $1
         LIMIT 1`,
        [userId],
      );
      return result.rows[0] ? mapUser(result.rows[0]) : null;
    });
  }

  async findByEmail(email: string): Promise<PostgresUserSummary | null> {
    const value = requiredText(email, 'email').trim().toLowerCase();
    if (!value.includes('@')) {
      throw new Error('[EDOCASTI] PostgreSQL user email is invalid.');
    }

    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `${USER_SUMMARY_SELECT}
         WHERE LOWER(email) = $1
         ORDER BY id ASC
         LIMIT 2`,
        [value],
      );
      assertSingleMatch(result.rows);
      return result.rows[0] ? mapUser(result.rows[0]) : null;
    });
  }
}

export const postgresUserRepository = new PostgresUserRepository();
