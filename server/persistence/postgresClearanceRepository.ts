import crypto from 'node:crypto';
import { withPostgresTransaction } from './postgresTransaction';

export interface PostgresClearanceContext {
  student: Record<string, unknown>;
  user: Record<string, unknown>;
  application: Record<string, unknown> | null;
  programme: Record<string, unknown>;
  department: Record<string, unknown>;
  clearanceRecord: Record<string, unknown> | null;
  latestFeeStatusCorrection: Record<string, unknown> | null;
  settings: { currentSession: string | null; currentSemester: string | null };
}

type Row = Record<string, unknown>;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`[EDOCASTI] PostgreSQL clearance row has an invalid ${field}.`);
  }
  return value;
}

function nullableText(value: unknown): string | null {
  return value == null ? null : value instanceof Date ? value.toISOString() : String(value);
}

function objectPayload(value: unknown, field: string): Record<string, unknown> {
  let parsed = value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { throw new Error(`[EDOCASTI] PostgreSQL clearance ${field} JSON is invalid.`); }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`[EDOCASTI] PostgreSQL clearance ${field} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function mapApplication(row: Row): Record<string, unknown> | null {
  if (row.application_id == null) return null;
  return {
    id: requiredText(row.application_id, 'application id'),
    userId: requiredText(row.application_user_id, 'application user id'),
    applicationNumber: nullableText(row.application_number),
    programmeId: nullableText(row.application_programme_id),
    session: nullableText(row.application_session),
    status: nullableText(row.application_status),
    admissionDecisionStatus: nullableText(row.admission_decision_status),
    photoUrl: nullableText(row.application_photo_url),
    decisionAt: nullableText(row.application_decision_at),
  };
}

export class PostgresClearanceRepository {
  async findContextByUserId(userId: string): Promise<PostgresClearanceContext | null> {
    const cleanUserId = requiredText(userId, 'user id');
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `SELECT s.id AS student_id, s.user_id, s.matric_number, s.photo_url AS student_photo_url,
                s.programme_id, p.name AS programme_name, p.qualification AS programme_qualification,
                s.department_id, d.name AS department_name, s.school_id, s.level,
                s.session_admitted, s.academic_status,
                u.email AS user_email, u.full_name AS user_full_name, u.photo_url AS user_photo_url,
                a.id AS application_id, a.user_id AS application_user_id,
                a.application_number, a.programme_id AS application_programme_id,
                a.session AS application_session, a.status AS application_status,
                a.admission_decision_status, a.photo_url AS application_photo_url,
                a.decision_at AS application_decision_at
           FROM students s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN programmes p ON p.id = s.programme_id
           LEFT JOIN departments d ON d.id = s.department_id
           LEFT JOIN admission_applications a ON a.user_id = s.user_id
          WHERE s.user_id = $1
          ORDER BY a.decision_at DESC NULLS LAST, a.id ASC
          LIMIT 2`,
        [cleanUserId],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length > 1) {
        throw new Error('[EDOCASTI] Multiple admission applications are linked to this student; clearance is blocked pending reconciliation.');
      }
      const row = result.rows[0] as Row;
      const student = {
        id: requiredText(row.student_id, 'student id'),
        userId: requiredText(row.user_id, 'student user id'),
        matricNumber: requiredText(row.matric_number, 'matric number'),
        photoUrl: nullableText(row.student_photo_url),
        programmeId: requiredText(row.programme_id, 'programme id'),
        programmeName: nullableText(row.programme_name),
        departmentId: requiredText(row.department_id, 'department id'),
        departmentName: nullableText(row.department_name),
        schoolId: nullableText(row.school_id),
        level: requiredText(row.level, 'student level'),
        sessionAdmitted: requiredText(row.session_admitted, 'admission session'),
        academicStatus: nullableText(row.academic_status),
      };
      const application = mapApplication(row);
      const user = {
        id: student.userId,
        email: requiredText(row.user_email, 'user email'),
        fullName: nullableText(row.user_full_name),
        photoUrl: nullableText(row.user_photo_url),
      };
      const programme = {
        id: student.programmeId,
        name: nullableText(row.programme_name),
        qualification: nullableText(row.programme_qualification),
      };
      const department = { id: student.departmentId, name: nullableText(row.department_name) };

      const [clearanceResult, correctionResult, settingsResult] = await Promise.all([
        transaction.query(
          `SELECT payload FROM student_clearances WHERE student_id = $1 LIMIT 1`,
          [student.id],
        ),
        transaction.query(
          `SELECT payload FROM fee_status_corrections
            WHERE student_id = $1 AND fee_item_id = ANY($2::text[])
            ORDER BY corrected_at DESC, id DESC LIMIT 1`,
          [student.id, [`acceptance-${student.id}`]],
        ),
        transaction.query(
          `SELECT setting_key, setting_value #>> '{}' AS setting_value
             FROM ecasti_application_settings
            WHERE setting_key IN ('currentSession', 'currentSemester')`,
        ),
      ]);
      const settings = { currentSession: null as string | null, currentSemester: null as string | null };
      for (const setting of settingsResult.rows as Row[]) {
        if (setting.setting_key === 'currentSession') settings.currentSession = nullableText(setting.setting_value);
        if (setting.setting_key === 'currentSemester') settings.currentSemester = nullableText(setting.setting_value);
      }
      return {
        student, user, application, programme, department,
        clearanceRecord: clearanceResult.rows[0] ? objectPayload((clearanceResult.rows[0] as Row).payload, 'clearance payload') : null,
        latestFeeStatusCorrection: correctionResult.rows[0] ? objectPayload((correctionResult.rows[0] as Row).payload, 'fee correction payload') : null,
        settings,
      };
    });
  }

  async findFeeStatusCorrection(studentId: string, feeItemIds: string[]): Promise<Record<string, unknown> | null> {
    const cleanStudentId = requiredText(studentId, 'student id');
    const ids = [...new Set(feeItemIds.map((value) => value.trim()).filter(Boolean))];
    if (ids.length === 0) return null;
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        `SELECT payload FROM fee_status_corrections
          WHERE student_id = $1 AND fee_item_id = ANY($2::text[])
          ORDER BY corrected_at DESC, id DESC LIMIT 1`,
        [cleanStudentId, ids],
      );
      return result.rows[0] ? objectPayload((result.rows[0] as Row).payload, 'fee correction payload') : null;
    });
  }

  async findClearanceRecord(studentId: string): Promise<Record<string, unknown> | null> {
    const cleanStudentId = requiredText(studentId, 'student id');
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SET TRANSACTION READ ONLY');
      const result = await transaction.query(
        'SELECT payload FROM student_clearances WHERE student_id = $1 LIMIT 1',
        [cleanStudentId],
      );
      return result.rows[0] ? objectPayload((result.rows[0] as Row).payload, 'clearance payload') : null;
    });
  }

  async saveClearanceRecord(
    record: Record<string, unknown>,
    audit?: { actorUserId: string; action: string; details: Record<string, unknown>; ipAddress?: string | null },
  ): Promise<Record<string, unknown>> {
    const id = requiredText(record.id, 'clearance id');
    const studentId = requiredText(record.studentId, 'clearance student id');
    const clearanceReference = requiredText(record.clearanceReference, 'clearance reference');
    const status = requiredText(record.status, 'clearance status').toUpperCase();
    if (!['NOT_STARTED', 'PAYMENT_REQUIRED', 'ELIGIBLE', 'ISSUED', 'REVOKED'].includes(status)) {
      throw new Error('[EDOCASTI] PostgreSQL clearance status is invalid.');
    }
    const payload = { ...record, id, studentId, clearanceReference, status };
    return withPostgresTransaction(async (transaction) => {
      await transaction.query('SELECT pg_advisory_xact_lock(hashtext($1))', [studentId]);
      const existingResult = await transaction.query(
        `SELECT id, status, clearance_reference, payload
           FROM student_clearances WHERE student_id = $1 FOR UPDATE`,
        [studentId],
      );
      const existing = existingResult.rows[0] as Row | undefined;
      if (existing) {
        const currentStatus = requiredText(existing.status, 'stored clearance status').toUpperCase();
        if (currentStatus === 'REVOKED') {
          throw new Error('[EDOCASTI] Revoked clearance cannot be reactivated.');
        }
        const oldPayload = objectPayload(existing.payload, 'stored clearance payload');
        // Issued forms are historical documents: return their exact stored
        // snapshot and do not rewrite it during a later eligibility request.
        if (currentStatus === 'ISSUED') return oldPayload;
        const nextStatus = currentStatus === 'ELIGIBLE' && status === 'PAYMENT_REQUIRED'
          ? currentStatus : status;
        const merged = {
          ...oldPayload, ...payload,
          id: requiredText(existing.id, 'stored clearance id'),
          studentId,
          clearanceReference: requiredText(existing.clearance_reference, 'stored clearance reference'),
          status: nextStatus,
        };
        const updated = await transaction.query(
          `UPDATE student_clearances
              SET status = $2, payload = $3::jsonb, updated_at = NOW()
            WHERE student_id = $1 RETURNING payload`,
          [studentId, nextStatus, JSON.stringify(merged)],
        );
        if (audit) await this.insertAudit(transaction, audit, studentId);
        return objectPayload((updated.rows[0] as Row).payload, 'updated clearance payload');
      }
      const inserted = await transaction.query(
        `INSERT INTO student_clearances (id, student_id, status, clearance_reference, payload)
         VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING payload`,
        [id, studentId, status, clearanceReference, JSON.stringify(payload)],
      );
      if (audit) await this.insertAudit(transaction, audit, studentId);
      return objectPayload((inserted.rows[0] as Row).payload, 'inserted clearance payload');
    });
  }

  private async insertAudit(
    transaction: import('./postgresTransaction').PostgresRepositoryTransaction,
    audit: { actorUserId: string; action: string; details: Record<string, unknown>; ipAddress?: string | null },
    studentId: string,
  ): Promise<void> {
    const actorUserId = requiredText(audit.actorUserId, 'audit actor user id');
    const action = requiredText(audit.action, 'audit action');
    if (!audit.details || typeof audit.details !== 'object' || Array.isArray(audit.details)) {
      throw new Error('[EDOCASTI] Clearance audit details must be an object.');
    }
    await transaction.query(
      `INSERT INTO fee_audit_logs
        (id, actor_user_id, action, resource_type, resource_id, details, ip_address)
       VALUES ($1, $2, $3, 'STUDENT_CLEARANCE', $4, $5::jsonb, $6)`,
      [crypto.randomUUID(), actorUserId, action, studentId, JSON.stringify(audit.details), audit.ipAddress || null],
    );
  }
}

export const postgresClearanceRepository = new PostgresClearanceRepository();