import { withPostgresTransaction } from '../persistence/postgresTransaction';
import type { RepositoryReader } from '../persistence/repositoryContracts';

/**
 * Minimal student projection for internal read-only workflows.
 *
 * Deliberately excludes date of birth, emergency/next-of-kin contacts,
 * authentication credentials, email, and finance/payment information.
 */
export interface PostgresStudentSummary {
  id: string;
  matricNumber: string;
  userId: string;
  fullName: string | null;
  programmeId: string;
  programmeName: string | null;
  departmentId: string;
  departmentName: string | null;
  schoolId: string;
  schoolName: string | null;
  level: string;
  sessionAdmitted: string;
  academicStatus: string;
}

type StudentRow = Record<string, unknown>;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`[EDOCASTI] PostgreSQL student row has an invalid ${field}.`);
  }
  return value;
}

function nullableText(value: unknown): string | null {
  return value == null ? null : String(value);
}

function mapStudent(row: StudentRow): PostgresStudentSummary {
  return {
    id: requiredText(row.id, 'id'),
    matricNumber: requiredText(row.matric_number, 'matric_number'),
    userId: requiredText(row.user_id, 'user_id'),
    fullName: nullableText(row.full_name),
    programmeId: requiredText(row.programme_id, 'programme_id'),
    programmeName: nullableText(row.programme_name),
    departmentId: requiredText(row.department_id, 'department_id'),
    departmentName: nullableText(row.department_name),
    schoolId: requiredText(row.school_id, 'school_id'),
    schoolName: nullableText(row.school_name),
    level: requiredText(row.level, 'level'),
    sessionAdmitted: requiredText(row.session_admitted, 'session_admitted'),
    academicStatus: requiredText(row.academic_status, 'academic_status'),
  };
}

const STUDENT_SUMMARY_SELECT = `
  SELECT
    s.id,
    s.matric_number,
    s.user_id,
    u.full_name,
    s.programme_id,
    p.name AS programme_name,
    s.department_id,
    d.name AS department_name,
    s.school_id,
    sc.name AS school_name,
    s.level,
    s.session_admitted,
    s.academic_status
  FROM students s
  LEFT JOIN users u ON u.id = s.user_id
  LEFT JOIN programmes p ON p.id = s.programme_id
  LEFT JOIN departments d ON d.id = s.department_id
  LEFT JOIN schools sc ON sc.id = s.school_id
`;

export class PostgresStudentRepository
  implements RepositoryReader<PostgresStudentSummary, string>
{
  async findById(id: string): Promise<PostgresStudentSummary | null> {
    const studentId = requiredText(id, 'student id');
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `${STUDENT_SUMMARY_SELECT}
         WHERE s.id = $1
         LIMIT 1`,
        [studentId],
      );
      return result.rows[0] ? mapStudent(result.rows[0]) : null;
    });
  }

  async findByMatricNumber(matricNumber: string): Promise<PostgresStudentSummary | null> {
    const value = requiredText(matricNumber, 'matric number');
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `${STUDENT_SUMMARY_SELECT}
         WHERE s.matric_number = $1
         LIMIT 1`,
        [value],
      );
      return result.rows[0] ? mapStudent(result.rows[0]) : null;
    });
  }
}

export const postgresStudentRepository = new PostgresStudentRepository();
