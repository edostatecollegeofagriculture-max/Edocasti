import {
  createSqliteFeeDesignation,
  listSqliteFeeDesignations,
  updateSqliteFeeDesignation,
  updateSqliteFeeDesignationAmount,
  setSqliteFeeDesignationActive,
  deleteSqliteFeeDesignation
} from './sqliteFeeRepository';

import {
  createMysqlFeeDesignation,
  listMysqlFeeDesignations,
  updateMysqlFeeDesignation,
  updateMysqlFeeDesignationAmount,
  setMysqlFeeDesignationActive,
  deleteMysqlFeeDesignation
} from './mysqlFeeRepository';

import crypto from 'node:crypto';
import { getPgClient } from '../neon';
import { db } from '../db';

import {
  listSqliteFeeCatalogItems,
  createSqliteFeeCatalogItem,
  updateSqliteFeeCatalogItem,
  designateSqliteFeeCatalogItem,
  deleteSqliteFeeCatalogItem,
  listSqliteProgramFeeSchedules,
  getSqliteProgramFeeSchedule,
  createSqliteProgramFeeSchedule,
  updateSqliteProgramFeeSchedule,
  addSqliteFeeScheduleItem,
  updateSqliteFeeScheduleItem,
  removeSqliteFeeScheduleItem,
  cloneSqliteProgramFeeSchedule,
  publishSqliteProgramFeeSchedule,
  unpublishSqliteProgramFeeSchedule,
  setSqliteFeeScheduleActive,
  deleteSqliteFeeSchedule,
  listSqliteFeeWorkflowAssignments,
  saveSqliteFeeWorkflowAssignment,
  updateSqliteFeeWorkflowAssignment,
  deleteSqliteFeeWorkflowAssignment,
  resolveSqliteWorkflowFeeAmount,
  resolveSqliteSystemWorkflowFeeAmount,
  listSqliteFeeWorkflowKeyOptions,
  createSqliteFeeWorkflowKeyOption,
  updateSqliteFeeWorkflowKeyOption,
  deleteSqliteFeeWorkflowKeyOption,
  generateSqliteStudentFeeObligations,
  createSqliteStudentIdCardObligation,
  startSqliteAdmissionFeeActivation,
  failSqliteAdmissionFeeActivation,
  completeSqliteAdmissionFeeActivation,
  listSqliteRetryableAdmissionFeeActivations,} from './sqliteFeeRepository';
import { listMysqlFeeCatalogItems, createMysqlFeeCatalogItem, updateMysqlFeeCatalogItem, designateMysqlFeeCatalogItem, resolveMysqlDesignatedDocumentFee, deleteMysqlFeeCatalogItem, listMysqlProgramFeeSchedules, getMysqlProgramFeeSchedule, createMysqlProgramFeeSchedule, addMysqlFeeScheduleItem, updateMysqlFeeScheduleItem, removeMysqlFeeScheduleItem, cloneMysqlProgramFeeSchedule, publishMysqlProgramFeeSchedule, unpublishMysqlProgramFeeSchedule, setMysqlFeeScheduleActive, getMysqlStudentFees, getMysqlStudentPaymentHistory, recordMysqlFeePayment, generateMysqlStudentFeeObligations, activateMysqlAdmissionFeeObligations, listMysqlRetryableAdmissionFeeActivations, createMysqlPaystackAttempt, getMysqlPaystackAttempt, settleMysqlPaystackAttempt, updateMysqlPaystackAttemptCheckout, closeMysqlPaystackAttempt, createMysqlDocumentFeeObligation, getMysqlDocumentRequests, getMysqlDocumentRequestByDocumentId, markMysqlDocumentRequestIssued
} from './mysqlFeeRepository';

function reqText(value: unknown, field: string, maxLen = 150): string {
  if (typeof value !== 'string') {
    throw new Error(`${field} must be text.`);
  }
  const res = value.trim();
  if (!res) {
    throw new Error(`${field} is required.`);
  }
  if (res.length > maxLen) {
    throw new Error(`${field} cannot exceed ${maxLen} characters.`);
  }
  return res;
}

function validateAmount(value: unknown, field = 'Fee amount'): number {
  if (typeof value === 'boolean' || typeof value !== 'number') {
    throw new Error(`${field} must be a positive number.`);
  }
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${field} must be a positive number.`);
  }
  const rounded = Math.round(value * 100) / 100;
  if (Math.abs(value - rounded) > 1e-7) {
    throw new Error(`${field} cannot have more than two decimal places.`);
  }
  return rounded;
}

function money(value: unknown): number {
  const val = Number(value);
  if (!Number.isFinite(val)) {
    throw new Error('Invalid monetary value returned by the database.');
  }
  return Math.round(val * 100) / 100;
}

function isoOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) {
    return val.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return String(val);
}

function assertSqliteFeeOperationUnavailable(operation: string): void {
  if (db.getDatabaseAdapter() !== 'sqlite') return;

  const error = new Error(operation + ' is not supported by the SQLite adapter.') as Error & {
    statusCode?: number;
    code?: string;
  };

  error.statusCode = 503;
  error.code = 'FEE_OPERATION_UNAVAILABLE';
  throw error;
}
export async function writeFeeAuditLog(
  client: { query: (text: string, params?: any[]) => Promise<any> },
  actorUserId: string,
  action: string,
  resourceType: string,
  resourceId: string | null = null,
  details: Record<string, any> | null = null,
  ipAddress: string | null = null
): Promise<void> {
  const actor = (actorUserId || '').trim();
  const act = (action || '').trim();
  const resType = (resourceType || '').trim();
  if (!actor || !act || !resType) {
    throw new Error('Fee audit requires an actor user ID, action and resource type.');
  }
  if (act.length > 100 || resType.length > 100) {
    throw new Error('Fee audit action or resource type is too long.');
  }
  const resId = (resourceId || '').trim() || null;
  const ipAddr = (ipAddress || '').trim() || null;
  const det = details !== null && details !== undefined ? details : {};
  if (typeof det !== 'object' || Array.isArray(det)) {
    throw new Error('Fee audit details must be a JSON object.');
  }
  await client.query(
    `
    INSERT INTO fee_audit_logs (
      id, actor_user_id, action, resource_type, resource_id, details, ip_address
    )
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
    `,
    [crypto.randomUUID(), actor, act, resType, resId, JSON.stringify(det), ipAddr]
  );
}

// ==================== FEE CATALOG & DOCUMENT FEE CODES ====================

export const DOCUMENT_FEE_CODES = {
  TRANSCRIPT: 'TRANSCRIPT_PROCESSING_FEE',
  FINAL_CERTIFICATE: 'FINAL_GRADUATION_CERTIFICATE_FEE',
  STATEMENT_OF_RESULT: 'STATEMENT_OF_RESULT_FEE',
} as const;

export type DesignatedDocumentFeeCode =
  (typeof DOCUMENT_FEE_CODES)[keyof typeof DOCUMENT_FEE_CODES];

export const ACCEPTANCE_FEE_CODE = 'ACCEPTANCE_FEE' as const;
export const APPLICATION_FEE_CODES = {
  BASIC: 'APPLICATION_FEE_BASIC',
  ND: 'APPLICATION_FEE_ND',
  HND: 'APPLICATION_FEE_HND',
} as const;
export type DesignatedFeeCode =
  | DesignatedDocumentFeeCode
  | typeof ACCEPTANCE_FEE_CODE
  | (typeof APPLICATION_FEE_CODES)[keyof typeof APPLICATION_FEE_CODES]
  | (string & {});

export const ALLOWED_DESIGNATED_FEE_CODES = new Set<string>([
  DOCUMENT_FEE_CODES.TRANSCRIPT,
  DOCUMENT_FEE_CODES.FINAL_CERTIFICATE,
  DOCUMENT_FEE_CODES.STATEMENT_OF_RESULT,
  ACCEPTANCE_FEE_CODE,
  ...Object.values(APPLICATION_FEE_CODES),
]);

export class DocumentFeeCatalogError extends Error {
  public readonly code:
    | 'DOCUMENT_FEE_CATALOG_UNAVAILABLE'
    | 'DOCUMENT_FEE_NOT_DESIGNATED'
    | 'DOCUMENT_FEE_INACTIVE'
    | 'DOCUMENT_FEE_INVALID_AMOUNT'
    | 'DOCUMENT_FEE_DUPLICATE_DESIGNATION';
  public readonly statusCode: number;
  public readonly feeCode: DesignatedDocumentFeeCode;

  constructor(
    code: DocumentFeeCatalogError['code'],
    statusCode: number,
    feeCode: DesignatedDocumentFeeCode,
    message: string
  ) {
    super(message);
    this.name = 'DocumentFeeCatalogError';
    this.code = code;
    this.statusCode = statusCode;
    this.feeCode = feeCode;
  }
}

function normalizeOptionalFeeCode(value: unknown): DesignatedFeeCode | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Fee code must be text.');
  }
  const clean = value.trim().toUpperCase();
  if (!clean) return null;
  if (!ALLOWED_DESIGNATED_FEE_CODES.has(clean)) {
    if (
      db.getDatabaseAdapter() === 'sqlite' &&
      /^[A-Z0-9_]{1,64}$/.test(clean)
    ) {
      return null;
    }
    throw new Error(
      `Invalid fee code "${clean}". Select one of the supported designated fee codes.`
    );
  }
  return clean as DesignatedFeeCode;
}

function normalizeRequiredFeeCode(value: unknown): DesignatedFeeCode {
  const code = normalizeOptionalFeeCode(value);
  if (!code) {
    throw new Error(
      `A valid designated fee code is required.`
    );
  }
  return code;
}

async function resolveOptionalFeeCode(value: unknown): Promise<DesignatedFeeCode | null> {
  const normalized = normalizeOptionalFeeCode(value);
  if (normalized) return normalized;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error('Fee code must be text.');

  const clean = value.trim().toUpperCase();
  if (!clean) return null;
  if (!/^[A-Z0-9_]{1,64}$/.test(clean)) {
    throw new Error('Invalid fee designation code.');
  }

  const designations = await listFeeDesignations();
  const designation = designations.find((entry: any) => entry.code === clean);
  const active = ['true', '1'].includes(String(designation?.isActive).toLowerCase());
  const system = ['true', '1'].includes(String(designation?.isSystem).toLowerCase());

  if (!designation || !active || system || designation.workflowType != null) {
    throw new Error(`Fee designation "${clean}" is unavailable for Fee Item assignment.`);
  }
  return clean as DesignatedFeeCode;
}

async function resolveRequiredFeeCode(value: unknown): Promise<DesignatedFeeCode> {
  const code = await resolveOptionalFeeCode(value);
  if (!code) throw new Error('A valid designated fee code is required.');
  return code;
}
function mapCatalogRow(row: Record<string, any>) {
  return {
    id: row.id,
    name: row.name,
    amount: Number(row.amount),
    feeType: row.fee_type,
    category: row.category,
    isActive: Boolean(row.is_active),
    description: row.description,
    feeCode: row.fee_code ?? null,
    chargeMode: row.charge_mode ?? null,
    createdAt: isoOrNull(row.created_at),
    updatedAt: isoOrNull(row.updated_at),
  };
}

export async function listFeeCatalogItems(includeInactive = false) {
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => listSqliteFeeCatalogItems(database, includeInactive));
  if (db.getDatabaseAdapter() === 'mysql') return listMysqlFeeCatalogItems(includeInactive);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, charge_mode, created_at, updated_at
        FROM fee_catalog
       WHERE ($1::boolean OR is_active = TRUE)
       ORDER BY created_at DESC, name ASC
      `,
      [includeInactive]
    );
    return res.rows.map(mapCatalogRow);
  } finally {
    client.release();
  }
}

export async function createFeeCatalogItem(params: {
  actorUserId: string;
  name: string;
  amount: unknown;
  feeType: string;
  category: string;
  description?: string | null;
  feeCode?: string | null;
  chargeMode?: 'ACADEMIC' | 'ON_REQUEST' | null;
  ipAddress?: string | null;
}) {
  const actor = reqText(params.actorUserId, 'Actor user ID', 256);
  const cleanName = reqText(params.name, 'Fee name');
  if (params.chargeMode != null && params.chargeMode !== 'ACADEMIC' && params.chargeMode !== 'ON_REQUEST') throw new Error('Invalid fee charging mode.');
  const cleanAmount = validateAmount(params.amount);
  if (params.feeType !== 'ONE_TIME' && params.feeType !== 'PER_SESSION') {
    throw new Error('Invalid fee type.');
  }
  if (params.category !== 'COMPULSORY' && params.category !== 'OPTIONAL') {
    throw new Error('Invalid fee category.');
  }
  const cleanFeeCode = await resolveOptionalFeeCode(params.feeCode);
  let cleanDesc = '';
  if (params.description !== undefined && params.description !== null) {
    if (typeof params.description !== 'string' || params.description.length > 5000) {
      throw new Error('Description cannot exceed 5000 characters.');
    }
    cleanDesc = params.description.trim();
  }
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => createSqliteFeeCatalogItem(database, { actorUserId: actor, name: cleanName, amount: cleanAmount, feeType: params.feeType, category: params.category, description: cleanDesc, feeCode: cleanFeeCode, chargeMode: params.chargeMode ?? null, ipAddress: params.ipAddress ?? null }));
  if (db.getDatabaseAdapter() === 'mysql') return createMysqlFeeCatalogItem({ actorUserId: actor, name: cleanName, amount: cleanAmount, feeType: params.feeType, category: params.category, description: cleanDesc, feeCode: cleanFeeCode, chargeMode: params.chargeMode ?? null, ipAddress: params.ipAddress ?? null });

  const itemId = crypto.randomUUID();
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    if (cleanFeeCode) {
      const dupCheck = await client.query(
        'SELECT id, name FROM fee_catalog WHERE fee_code = $1 FOR SHARE',
        [cleanFeeCode]
      );
      if (dupCheck.rows.length > 0) {
        const err = new Error(
          `Another fee catalog item ("${dupCheck.rows[0].name}") is already designated as ${cleanFeeCode}.`
        );
        (err as any).statusCode = 409;
        throw err;
      }
    }
    const res = await client.query(
      `
      INSERT INTO fee_catalog (
        id, name, amount, fee_type, category, is_active,
        description, fee_code, charge_mode, created_at, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, $8, NOW(), NOW())
      RETURNING id, name, amount, fee_type, category, is_active,
                description, fee_code, charge_mode, created_at, updated_at
      `,
      [itemId, cleanName, cleanAmount, params.feeType, params.category, cleanDesc, cleanFeeCode, params.chargeMode ?? null]
    );
    const item = mapCatalogRow(res.rows[0]);
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_CATALOG_CREATED',
      'FEE_CATALOG_ITEM',
      itemId,
      {
        name: cleanName,
        amount: cleanAmount,
        feeType: params.feeType,
        category: params.category,
        feeCode: cleanFeeCode,
      },
      params.ipAddress ?? null
    );
    await client.query('COMMIT');
    return item;
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505') {
      const dupErr = new Error(
        `Another fee catalog item is already designated with code ${cleanFeeCode}.`
      );
      (dupErr as any).statusCode = 409;
      throw dupErr;
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function updateFeeCatalogItem(
  actorUserId: string,
  itemId: string,
  updates: Record<string, any>,
  ipAddress: string | null = null
) {
  const actor = reqText(actorUserId, 'Actor user ID', 256);
  const cid = reqText(itemId, 'Fee catalog ID', 256);
  if (db.getDatabaseAdapter() === 'sqlite') {
    const clean: Record<string, any> = {};
    const allowed = new Set(['name', 'amount', 'feeType', 'category', 'isActive', 'description', 'chargeMode', 'feeCode', 'scope']);
    for (const key of Object.keys(updates || {})) {
      if (!allowed.has(key)) throw new Error('Unsupported fee catalog field: ' + key);
    }
    if ('name' in updates) clean.name = reqText(updates.name, 'Fee name', 255);
    if ('scope' in updates) clean.scope = updates.scope;
    if ('chargeMode' in updates) { if (updates.chargeMode !== null && updates.chargeMode !== 'ACADEMIC' && updates.chargeMode !== 'ON_REQUEST') throw new Error('Invalid fee charging mode.'); clean.chargeMode = updates.chargeMode; }
    if ('amount' in updates) clean.amount = validateAmount(updates.amount);
    if ('feeCode' in updates) clean.feeCode = await resolveOptionalFeeCode(updates.feeCode);
    if ('feeType' in updates) { if (updates.feeType !== 'ONE_TIME' && updates.feeType !== 'PER_SESSION') throw new Error('Invalid fee type.'); clean.feeType = updates.feeType; }
    if ('category' in updates) { if (updates.category !== 'COMPULSORY' && updates.category !== 'OPTIONAL') throw new Error('Invalid fee category.'); clean.category = updates.category; }
    if ('isActive' in updates) { if (typeof updates.isActive !== 'boolean') throw new Error('Active status must be true or false.'); clean.isActive = updates.isActive; }
    if ('description' in updates) { if (updates.description == null) clean.description = ''; else if (typeof updates.description !== 'string' || updates.description.length > 5000) throw new Error('Description cannot exceed 5000 characters.'); else clean.description = updates.description.trim(); }
    return db.withSqliteDatabase(database => updateSqliteFeeCatalogItem(database, actor, cid, clean, ipAddress));
  }
  if (db.getDatabaseAdapter() === 'mysql') {
    const clean: Record<string, any> = {};
    const allowed = new Set(['name', 'amount', 'feeType', 'category', 'isActive', 'description', 'feeCode', 'chargeMode']);
    for (const key of Object.keys(updates || {})) {
      if (!allowed.has(key)) throw new Error('Unsupported fee catalog field: ' + key);
    }
    if ('name' in updates) clean.name = reqText(updates.name, 'Fee name', 255);
    if ('amount' in updates) clean.amount = validateAmount(updates.amount);
    if ('feeCode' in updates) clean.feeCode = await resolveOptionalFeeCode(updates.feeCode);
    if ('feeType' in updates) {
      if (updates.feeType !== 'ONE_TIME' && updates.feeType !== 'PER_SESSION') throw new Error('Invalid fee type.');
      clean.feeType = updates.feeType;
    }
    if ('category' in updates) {
      if (updates.category !== 'COMPULSORY' && updates.category !== 'OPTIONAL') throw new Error('Invalid fee category.');
      clean.category = updates.category;
    }
    if ('isActive' in updates) {
      if (typeof updates.isActive !== 'boolean') throw new Error('Active status must be true or false.');
      clean.isActive = updates.isActive;
    }
    if ('description' in updates) {
      if (updates.description === null || updates.description === undefined) clean.description = '';
      else if (typeof updates.description !== 'string' || updates.description.length > 5000) throw new Error('Description cannot exceed 5000 characters.');
      else clean.description = updates.description.trim();
    }
    if ('feeCode' in updates) clean.feeCode = updates.feeCode;
    if ('chargeMode' in updates) { if (updates.chargeMode !== null && updates.chargeMode !== 'ACADEMIC' && updates.chargeMode !== 'ON_REQUEST') throw new Error('Invalid fee charging mode.'); clean.chargeMode = updates.chargeMode; }
    return updateMysqlFeeCatalogItem(actor, cid, clean, ipAddress);
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, charge_mode, created_at, updated_at
        FROM fee_catalog
       WHERE id = $1 FOR UPDATE
      `,
      [cid]
    );
    if (existingRes.rows.length === 0) {
      throw new Error('Fee catalog item was not found.');
    }
    const existing = mapCatalogRow(existingRes.rows[0]);
    if (existing.feeCode && 'chargeMode' in updates) throw new Error('Dedicated admission and document fee items must keep their designated workflow.');

    if ('feeCode' in updates && updates.feeCode !== existing.feeCode) {
      const err = new Error(
        'Designated fee identifiers cannot be changed or reassigned through ordinary fee editing.'
      );
      (err as any).statusCode = 400;
      throw err;
    }

    const name = 'name' in updates ? reqText(updates.name, 'Fee name') : existing.name;
    const chargeMode = 'chargeMode' in updates ? updates.chargeMode : existing.chargeMode;
    if (chargeMode !== null && chargeMode !== 'ACADEMIC' && chargeMode !== 'ON_REQUEST') throw new Error('Invalid fee charging mode.');
    const amount = 'amount' in updates ? validateAmount(updates.amount) : existing.amount;
    const feeType = 'feeType' in updates ? updates.feeType : existing.feeType;
    if (feeType !== 'ONE_TIME' && feeType !== 'PER_SESSION') {
      throw new Error('Invalid fee type.');
    }
    const category = 'category' in updates ? updates.category : existing.category;
    if (category !== 'COMPULSORY' && category !== 'OPTIONAL') {
      throw new Error('Invalid fee category.');
    }
    const isActive = 'isActive' in updates ? updates.isActive : existing.isActive;
    if (typeof isActive !== 'boolean') {
      throw new Error('Active status must be true or false.');
    }
    let description = existing.description;
    if ('description' in updates) {
      const descVal = updates.description;
      if (descVal === null || descVal === undefined) {
        description = '';
      } else if (typeof descVal !== 'string' || descVal.length > 5000) {
        throw new Error('Description cannot exceed 5000 characters.');
      } else {
        description = descVal.trim();
      }
    }

    const updatedRes = await client.query(
      `
      UPDATE fee_catalog
         SET name = $1, amount = $2, fee_type = $3,
             category = $4, is_active = $5,
             description = $6, charge_mode = $7, updated_at = NOW()
       WHERE id = $8
       RETURNING id, name, amount, fee_type, category, is_active,
                 description, fee_code, charge_mode, created_at, updated_at
      `,
      [name, amount, feeType, category, isActive, description, chargeMode, cid]
    );
    const item = mapCatalogRow(updatedRes.rows[0]);
    const changed = ['name', 'amount', 'feeType', 'category', 'isActive', 'description', 'chargeMode'].filter(
      (k) => k in updates
    );
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_CATALOG_UPDATED',
      'FEE_CATALOG_ITEM',
      cid,
      { changedFields: changed, feeCode: existing.feeCode },
      ipAddress
    );
    await client.query('COMMIT');
    return item;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function designateFeeCatalogItem(
  actorUserId: string,
  itemId: string,
  feeCodeInput: unknown,
  ipAddress: string | null = null
) {
  const actor = reqText(actorUserId, 'Actor user ID', 256);
  const cid = reqText(itemId, 'Fee catalog ID', 256);
  const targetCode = await resolveRequiredFeeCode(feeCodeInput);
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => designateSqliteFeeCatalogItem(database, actor, cid, targetCode, ipAddress));
  if (db.getDatabaseAdapter() === 'mysql') return designateMysqlFeeCatalogItem(actor, cid, targetCode, ipAddress);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, charge_mode, created_at, updated_at
        FROM fee_catalog
       WHERE id = $1 FOR UPDATE
      `,
      [cid]
    );
    if (existingRes.rows.length === 0) {
      throw new Error('Fee catalog item was not found.');
    }
    const existing = mapCatalogRow(existingRes.rows[0]);
    if (existing.feeCode) {
      const err = new Error(
        `This fee catalog item already carries permanent designation ${existing.feeCode} and cannot be reassigned.`
      );
      (err as any).statusCode = 409;
      throw err;
    }

    const dupRes = await client.query(
      'SELECT id, name FROM fee_catalog WHERE fee_code = $1 AND id <> $2 FOR SHARE',
      [targetCode, cid]
    );
    if (dupRes.rows.length > 0) {
      const err = new Error(
        `Another fee catalog item ("${dupRes.rows[0].name}") is already designated as ${targetCode}.`
      );
      (err as any).statusCode = 409;
      throw err;
    }

    const updRes = await client.query(
      `
      UPDATE fee_catalog
         SET fee_code = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, name, amount, fee_type, category, is_active,
                 description, fee_code, charge_mode, created_at, updated_at
      `,
      [targetCode, cid]
    );
    const item = mapCatalogRow(updRes.rows[0]);
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_CATALOG_DESIGNATED',
      'FEE_CATALOG_ITEM',
      cid,
      { name: item.name, feeCode: targetCode, amount: item.amount },
      ipAddress
    );
    await client.query('COMMIT');
    return item;
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505') {
      const dupErr = new Error(
        `Another fee catalog item is already designated with code ${targetCode}.`
      );
      (dupErr as any).statusCode = 409;
      throw dupErr;
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function resolveMysqlApplicationFee(level: string) {
  const normalizedLevel = String(level || '').trim().toUpperCase();
  const feeCode = normalizedLevel === 'BASIC'
    ? APPLICATION_FEE_CODES.BASIC
    : normalizedLevel === 'ND'
      ? APPLICATION_FEE_CODES.ND
      : normalizedLevel === 'HND'
        ? APPLICATION_FEE_CODES.HND
        : null;
  if (!feeCode) throw new Error('A valid application certification level is required.');
  if (db.getDatabaseAdapter() !== 'mysql') {
    throw new Error('Designated application fees are currently supported on the MySQL fee ledger only.');
  }
  try {
    const item = await resolveMysqlDesignatedDocumentFee(
      feeCode,
      normalizedLevel + ' Application Fee',
      (_code, status, message) => Object.assign(new Error(message), { statusCode: status })
    );
    if (item.feeType !== 'ONE_TIME' || item.category !== 'COMPULSORY') {
      const error: any = new Error('The designated application fee must be a compulsory, one-time fee catalogue item.');
      error.statusCode = 409;
      throw error;
    }
    const designations = await listFeeDesignations();
    const designation = designations.find((entry: any) => entry.code === feeCode);
    const configuredAmount = Number(designation?.amount);

    if (Number.isFinite(configuredAmount) && configuredAmount > 0) {
      return { ...item, amount: configuredAmount };
    }

    return item;
  } catch (error: any) {
    if (error?.statusCode) throw error;
    const unavailable: any = new Error('The MySQL Bursary Fee Catalogue is unavailable. No application payment was initialized.');
    unavailable.statusCode = 503;
    throw unavailable;
  }
}


export async function listFeeWorkflowAssignments() {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow assignments are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    listSqliteFeeWorkflowAssignments(database)
  );
}

export async function listFeeWorkflowKeyOptions(includeInactive = true) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow Key options are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    listSqliteFeeWorkflowKeyOptions(database, includeInactive)
  );
}

export async function createFeeWorkflowKeyOption(params: {
  workflowKey: string;
  contextKey: string;
  actorUserId: string;
  ipAddress?: string | null;
}) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow Key options are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    createSqliteFeeWorkflowKeyOption(database, params)
  );
}

export async function updateFeeWorkflowKeyOption(
  optionId: string,
  params: {
    workflowKey: string;
    contextKey: string;
    isActive: boolean;
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow Key options are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    updateSqliteFeeWorkflowKeyOption(database, optionId, params)
  );
}

export async function deleteFeeWorkflowKeyOption(
  optionId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow Key options are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    deleteSqliteFeeWorkflowKeyOption(database, optionId, actorUserId, ipAddress)
  );
}
export async function saveFeeWorkflowAssignment(params: {
  workflowKey: string;
  contextKey?: string;
  feeCatalogItemId: string | null;
  isActive?: boolean;
  actorUserId: string;
  ipAddress?: string | null;
}) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow assignments are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    saveSqliteFeeWorkflowAssignment(database, params)
  );
}

export async function updateFeeWorkflowAssignment(
  assignmentId: string,
  params: {
    workflowKey: string;
    contextKey?: string;
    feeCatalogItemId: string | null;
    isActive?: boolean;
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow assignments are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    updateSqliteFeeWorkflowAssignment(database, assignmentId, params)
  );
}
export async function deleteFeeWorkflowAssignment(
  assignmentId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow assignments are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    deleteSqliteFeeWorkflowAssignment(database, assignmentId, actorUserId, ipAddress)
  );
}

export async function resolveWorkflowFeeAmount(
  workflowKey: string,
  contextKey = ''
): Promise<number | null> {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Workflow assignments are currently available only with SQLite.');
  }
  return db.withSqliteDatabase(database =>
    resolveSqliteWorkflowFeeAmount(database, workflowKey, contextKey)
  );
}
export async function resolveSystemWorkflowFeeAmount(systemCode: string): Promise<number | null> {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('System workflow fee resolution is currently available only with SQLite.');
  }

  return db.withSqliteDatabase(database =>
    resolveSqliteSystemWorkflowFeeAmount(database, systemCode)
  );
}
export async function resolveApplicationFeeAmountFromRegistry(level: string): Promise<number | null> {
  const normalizedLevel = String(level || '').trim().toUpperCase();

  if (!['BASIC', 'ND', 'HND'].includes(normalizedLevel)) {
    throw new Error('A valid application certification level is required.');
  }

  return resolveSystemWorkflowFeeAmount(`APPLICATION_${normalizedLevel}`);
}
export async function resolveAcceptanceFeeAmountFromRegistry(): Promise<number | null> {
  return resolveSystemWorkflowFeeAmount('ACCEPTANCE_GENERAL');
}
export async function resolveDesignatedDocumentFee(
  docType: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT'
) {
  const feeCode = DOCUMENT_FEE_CODES[docType];

  const label =
    docType === 'TRANSCRIPT'
      ? 'Transcript processing fee'
      : docType === 'STATEMENT_OF_RESULT'
        ? 'Statement of Result fee'
        : 'Final graduation certificate issuance fee';

  if (db.getDatabaseAdapter() === 'sqlite') {
    const sqliteFeeCode =
      docType === 'TRANSCRIPT' ? 'TRANSCRIPT' : docType === 'STATEMENT_OF_RESULT' ? 'STATEMENT_OF_RESULT_FEE' : 'CERTIFICATE_FEE';

    try {
      const rows = db.withSqliteDatabase((database) =>
        database.prepare(`
          SELECT *
          FROM fee_catalog
          WHERE fee_code = ?
        `).all(sqliteFeeCode)
      );

      if (rows.length === 0) {
        throw new DocumentFeeCatalogError(
          'DOCUMENT_FEE_NOT_DESIGNATED',
          409,
          sqliteFeeCode as DesignatedDocumentFeeCode,
          `${label} is not configured in the SQLite Bursary Fee Catalog.`
        );
      }

      if (rows.length > 1) {
        throw new DocumentFeeCatalogError(
          'DOCUMENT_FEE_DUPLICATE_DESIGNATION',
          409,
          sqliteFeeCode as DesignatedDocumentFeeCode,
          `${label} has duplicate entries in the SQLite Bursary Fee Catalog.`
        );
      }

      const item = mapCatalogRow(rows[0]);

      if (!item.isActive) {
        throw new DocumentFeeCatalogError(
          'DOCUMENT_FEE_INACTIVE',
          409,
          sqliteFeeCode as DesignatedDocumentFeeCode,
          `${label} is inactive in the SQLite Bursary Fee Catalog.`
        );
      }

      const amount = money(item.amount);

      if (!Number.isFinite(amount) || amount <= 0) {
        throw new DocumentFeeCatalogError(
          'DOCUMENT_FEE_INVALID_AMOUNT',
          409,
          sqliteFeeCode as DesignatedDocumentFeeCode,
          `${label} has an invalid amount in the SQLite Bursary Fee Catalog.`
        );
      }

      return {
        ...item,
        amount,
      };
    } catch (error) {
      if (error instanceof DocumentFeeCatalogError) {
        throw error;
      }

      throw new DocumentFeeCatalogError(
        'DOCUMENT_FEE_CATALOG_UNAVAILABLE',
        503,
        sqliteFeeCode as DesignatedDocumentFeeCode,
        'Unable to read the SQLite Bursary Fee Catalog.'
      );
    }
  }
  if (db.getDatabaseAdapter() === 'mysql') {
    try {
      return await resolveMysqlDesignatedDocumentFee(feeCode, label, (code, status, message) =>
        new DocumentFeeCatalogError(code as DocumentFeeCatalogError['code'], status, feeCode, message)
      );
    } catch (error) {
      if (error instanceof DocumentFeeCatalogError) throw error;
      throw new DocumentFeeCatalogError('DOCUMENT_FEE_CATALOG_UNAVAILABLE', 503, feeCode, 'The MySQL Bursary Fee Catalog is unavailable.');
    }
  }

  const client = await getPgClient();
  if (!client) {
    throw new DocumentFeeCatalogError(
      'DOCUMENT_FEE_CATALOG_UNAVAILABLE',
      503,
      feeCode,
      `Cannot resolve ${label} (${feeCode}): PostgreSQL Bursary Fee Catalog is unavailable.`
    );
  }

  try {
    const res = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, charge_mode, created_at, updated_at
        FROM fee_catalog
       WHERE fee_code = $1
      `,
      [feeCode]
    );

    if (res.rows.length === 0) {
      throw new DocumentFeeCatalogError(
        'DOCUMENT_FEE_NOT_DESIGNATED',
        409,
        feeCode,
        `${label} is not configured in the Bursary Fee Catalog. Bursary must create and activate a fee catalog item designated as ${feeCode}.`
      );
    }

    if (res.rows.length > 1) {
      throw new DocumentFeeCatalogError(
        'DOCUMENT_FEE_DUPLICATE_DESIGNATION',
        409,
        feeCode,
        `Multiple Bursary Fee Catalog items are designated as ${feeCode}. Ensure only one item holds ${feeCode}.`
      );
    }

    const row = res.rows[0];
    if (!row.is_active) {
      throw new DocumentFeeCatalogError(
        'DOCUMENT_FEE_INACTIVE',
        409,
        feeCode,
        `${label} (${feeCode}, "${row.name}") is currently inactive in the Bursary Fee Catalog.`
      );
    }

    const numericAmount = Number(row.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new DocumentFeeCatalogError(
        'DOCUMENT_FEE_INVALID_AMOUNT',
        409,
        feeCode,
        `${label} (${feeCode}) has an invalid monetary amount in the Bursary Fee Catalog.`
      );
    }

    const item = mapCatalogRow(row);
    item.amount = money(numericAmount);
    return item;
  } finally {
    client.release();
  }
}

export async function resolveDocumentCatalogFeeSafe(
  docType: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT'
): Promise<
  | {
      ok: true;
      feeCatalogItemId: string;
      feeCode: DesignatedDocumentFeeCode;
      feeName: string;
      amount: number;
    }
  | {
      ok: false;
      errorCode: string;
      feeCode: DesignatedDocumentFeeCode;
      message: string;
      statusCode: number;
    }
> {
  try {
    const item = await resolveDesignatedDocumentFee(docType);
    return {
      ok: true,
      feeCatalogItemId: item.id,
      feeCode: item.feeCode as DesignatedDocumentFeeCode,
      feeName: item.name,
      amount: item.amount,
    };
  } catch (err) {
    if (err instanceof DocumentFeeCatalogError) {
      return {
        ok: false,
        errorCode: err.code,
        feeCode: err.feeCode,
        message: err.message,
        statusCode: err.statusCode,
      };
    }
    const feeCode = DOCUMENT_FEE_CODES[docType];
    return {
      ok: false,
      errorCode: 'DOCUMENT_FEE_CATALOG_UNAVAILABLE',
      feeCode,
      message: `Unable to resolve designated Bursary catalog fee (${feeCode}).`,
      statusCode: 503,
    };
  }
}

export async function deleteFeeCatalogItem(
  itemId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  const cid = reqText(itemId, 'Fee catalog ID', 256);
  const actor = reqText(actorUserId, 'Actor user ID', 256);
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => deleteSqliteFeeCatalogItem(database, cid, actor, ipAddress));
  if (db.getDatabaseAdapter() === 'mysql') return deleteMysqlFeeCatalogItem(cid, actor, ipAddress);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id FROM fee_catalog WHERE id = $1 FOR UPDATE', [cid]);
    if (found.rows.length === 0) {
      throw new Error('Fee catalog item was not found.');
    }
    const usedRes = await client.query(
      `
      SELECT (
        EXISTS (SELECT 1 FROM program_fee_schedule_items WHERE fee_catalog_item_id = $1)
        OR EXISTS (SELECT 1 FROM student_fee_obligations WHERE fee_catalog_item_id = $1)
      ) AS is_used
      `,
      [cid]
    );
    const isUsed = Boolean(usedRes.rows[0]?.is_used);
    if (isUsed) {
      await client.query('UPDATE fee_catalog SET is_active = FALSE, updated_at = NOW() WHERE id = $1', [cid]);
      await writeFeeAuditLog(
        client,
        actor,
        'FEE_CATALOG_DEACTIVATED',
        'FEE_CATALOG_ITEM',
        cid,
        { reason: 'Item is referenced by a schedule or student obligation.' },
        ipAddress
      );
      await client.query('COMMIT');
      return { id: cid, deleted: false, deactivated: true };
    }

    await client.query('DELETE FROM fee_catalog WHERE id = $1', [cid]);
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_CATALOG_DELETED',
      'FEE_CATALOG_ITEM',
      cid,
      { reason: 'Item had no schedule or student obligation references.' },
      ipAddress
    );
    await client.query('COMMIT');
    return { id: cid, deleted: true, deactivated: false };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ==================== PROGRAMME FEE SCHEDULES ====================

function mapScheduleSummary(row: Record<string, any>) {
  return {
    id: String(row.id),
    programmeId: String(row.programme_id),
    session: String(row.session),
    level: String(row.level),
    status: String(row.status),
    isActive: Boolean(row.is_active),
    createdAt: isoOrNull(row.created_at),
    publishedAt: isoOrNull(row.published_at),
    createdBy: String(row.created_by),
    itemCount: Number(row.item_count),
    totalAmount: Number(row.total_amount),
  };
}

function mapScheduleItem(row: Record<string, any>) {
  const baseAmount = Number(row.base_amount_snapshot);
  const override =
    row.amount_override === null || row.amount_override === undefined
      ? null
      : Number(row.amount_override);
  return {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    feeCatalogItemId: String(row.fee_catalog_item_id),
    baseAmountSnapshot: baseAmount,
    amountOverride: override,
    effectiveAmount: override !== null ? override : baseAmount,
    feeNameSnapshot: String(row.fee_name_snapshot),
    feeCategorySnapshot: row.fee_category_snapshot,
    feeTypeSnapshot: row.fee_type_snapshot,
    allocationPriority: Number(row.allocation_priority),
  };
}

function validatePriority(val: unknown): number {
  const priority = val === null || val === undefined ? 100 : val;
  if (
    typeof priority === 'boolean' ||
    typeof priority !== 'number' ||
    !Number.isInteger(priority) ||
    priority < 0 ||
    priority > 2147483647
  ) {
    throw new Error('Allocation priority must be a non-negative whole number.');
  }
  return priority;
}

async function lockDraftSchedule(
  client: { query: (text: string, params?: any[]) => Promise<any> },
  scheduleId: string
) {
  const sid = reqText(scheduleId, 'Schedule ID');
  const res = await client.query(
    'SELECT id, status, is_active FROM program_fee_schedule WHERE id = $1 FOR UPDATE',
    [sid]
  );
  if (res.rows.length === 0) {
    throw new Error('Fee schedule was not found.');
  }
  const schedule = res.rows[0];
  if (schedule.status !== 'DRAFT') {
    throw new Error('Published schedules cannot be edited. Unpublish the schedule first.');
  }
  return schedule;
}

export async function listProgramFeeSchedules(includeInactive = false) {

  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => listSqliteProgramFeeSchedules(database, includeInactive));
  if (db.getDatabaseAdapter() === 'mysql') return listMysqlProgramFeeSchedules(includeInactive);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT s.id, s.programme_id, s.session, s.level, s.status,
             s.is_active, s.created_at, s.published_at, s.created_by,
             COUNT(si.id)::integer AS item_count,
             COALESCE(SUM(COALESCE(si.amount_override, si.base_amount_snapshot)), 0)::numeric(12,2) AS total_amount
        FROM program_fee_schedule s
        LEFT JOIN program_fee_schedule_items si ON si.schedule_id = s.id
       WHERE ($1::boolean = TRUE OR s.is_active = TRUE)
       GROUP BY s.id
       ORDER BY s.created_at DESC
      `,
      [includeInactive]
    );
    return res.rows.map(mapScheduleSummary);
  } finally {
    client.release();
  }
}

export async function getProgramFeeSchedule(scheduleId: string) {

  const sid = reqText(scheduleId, 'Schedule ID');
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => { const result = getSqliteProgramFeeSchedule(database, sid); return { schedule: (({ items, ...schedule }) => schedule)(result), items: result.items }; });
  if (db.getDatabaseAdapter() === 'mysql') return getMysqlProgramFeeSchedule(sid);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const schedRes = await client.query(
      `
      SELECT s.id, s.programme_id, s.session, s.level, s.status,
             s.is_active, s.created_at, s.published_at, s.created_by,
             COUNT(si.id)::integer AS item_count,
             COALESCE(SUM(COALESCE(si.amount_override, si.base_amount_snapshot)), 0)::numeric(12,2) AS total_amount
        FROM program_fee_schedule s
        LEFT JOIN program_fee_schedule_items si ON si.schedule_id = s.id
       WHERE s.id = $1
       GROUP BY s.id
      `,
      [sid]
    );
    if (schedRes.rows.length === 0) {
      throw new Error('Fee schedule was not found.');
    }
    const itemsRes = await client.query(
      `
      SELECT * FROM program_fee_schedule_items
       WHERE schedule_id = $1
       ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END,
                allocation_priority ASC, fee_name_snapshot ASC
      `,
      [sid]
    );
    return {
      schedule: mapScheduleSummary(schedRes.rows[0]),
      items: itemsRes.rows.map(mapScheduleItem),
    };
  } finally {
    client.release();
  }
}

export async function updateProgramFeeSchedule(params: {
  scheduleId: string;
  programmeId: string;
  session: string;
  level: string;
  actorUserId: string;
  ipAddress?: string | null;
}) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Draft schedule editing is currently supported only with SQLite.');
  }

  const actor = reqText(params.actorUserId, 'Actor user ID');
  const scheduleId = reqText(params.scheduleId, 'Schedule ID');
  const programmeId = reqText(params.programmeId, 'Programme ID');
  const session = reqText(params.session, 'Academic session');
  const level = reqText(params.level, 'Level');

  return db.withSqliteDatabase(database =>
    updateSqliteProgramFeeSchedule(database, {
      scheduleId,
      programmeId,
      session,
      level,
      actorUserId: actor,
      ipAddress: params.ipAddress ?? null,
    })
  );
}
export async function createProgramFeeSchedule(params: {
  programmeId: string;
  session: string;
  level: string;
  actorUserId: string;
  ipAddress?: string | null;
}) {

  const actor = reqText(params.actorUserId, 'Actor user ID');
  const pid = reqText(params.programmeId, 'Programme ID');
  const sess = reqText(params.session, 'Academic session');
  const lvl = reqText(params.level, 'Level');
  const sid = crypto.randomUUID();

  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => createSqliteProgramFeeSchedule(database, { programmeId: pid, session: sess, level: lvl, actorUserId: actor, ipAddress: params.ipAddress ?? null }));
  if (db.getDatabaseAdapter() === 'mysql') return createMysqlProgramFeeSchedule({ programmeId: pid, session: sess, level: lvl, actorUserId: actor, ipAddress: params.ipAddress ?? null });

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    try {
      await client.query(
        `
        INSERT INTO program_fee_schedule (
          id, programme_id, session, level, status, is_active, created_at, created_by
        )
        VALUES ($1, $2, $3, $4, 'DRAFT', TRUE, NOW(), $5)
        `,
        [sid, pid, sess, lvl, actor]
      );
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new Error(
          'An active schedule already exists for this programme, session and level. Deactivate it before creating another.'
        );
      }
      throw err;
    }
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_SCHEDULE_CREATED',
      'PROGRAM_FEE_SCHEDULE',
      sid,
      { programmeId: pid, session: sess, level: lvl },
      params.ipAddress ?? null
    );
    await client.query('COMMIT');
    return { id: sid };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function addFeeScheduleItem(params: {
  scheduleId: string;
  feeCatalogItemId: string;
  amountOverride: unknown;
  allocationPriority: unknown;
  actorUserId: string;
  ipAddress?: string | null;
}) {

  const actor = reqText(params.actorUserId, 'Actor user ID');
  const sid = reqText(params.scheduleId, 'Schedule ID');
  const catId = reqText(params.feeCatalogItemId, 'Fee catalog item ID');
  const override =
    params.amountOverride === null || params.amountOverride === undefined
      ? null
      : validateAmount(params.amountOverride, 'Amount override');
  const priority = validatePriority(params.allocationPriority);
  const itemId = crypto.randomUUID();

  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => addSqliteFeeScheduleItem(database, { scheduleId: sid, feeCatalogItemId: catId, amountOverride: override, allocationPriority: priority, actorUserId: actor, ipAddress: params.ipAddress ?? null }));
  if (db.getDatabaseAdapter() === 'mysql') return addMysqlFeeScheduleItem({ scheduleId: sid, feeCatalogItemId: catId, amountOverride: override, allocationPriority: priority, actorUserId: actor, ipAddress: params.ipAddress ?? null });

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await lockDraftSchedule(client, sid);
    const catRes = await client.query(
      'SELECT id, name, amount, fee_type, category FROM fee_catalog WHERE id = $1 AND is_active = TRUE FOR SHARE',
      [catId]
    );
    if (catRes.rows.length === 0) {
      throw new Error('Active fee catalog item was not found.');
    }
    const catalog = catRes.rows[0];
    const baseAmount = Number(catalog.amount);
    const effectiveAmount = override !== null ? override : baseAmount;
    await client.query(
      `
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, amount_override, base_amount_snapshot,
        fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        itemId,
        sid,
        catId,
        override,
        baseAmount,
        catalog.name,
        catalog.category,
        catalog.fee_type,
        priority,
      ]
    );
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_SCHEDULE_ITEM_ADDED',
      'PROGRAM_FEE_SCHEDULE',
      sid,
      {
        scheduleItemId: itemId,
        feeCatalogItemId: catId,
        baseAmountSnapshot: baseAmount,
        amountOverride: override,
        effectiveAmount,
        allocationPriority: priority,
      },
      params.ipAddress ?? null
    );
    await client.query('COMMIT');
    return { id: itemId, effectiveAmount };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function updateFeeScheduleItem(params: {
  scheduleId: string;
  itemId: string;
  updates: Record<string, any>;
  actorUserId: string;
  ipAddress?: string | null;
}) {

  const actor = reqText(params.actorUserId, 'Actor user ID');
  const sid = reqText(params.scheduleId, 'Schedule ID');
  const iid = reqText(params.itemId, 'Schedule item ID');
  const hasOverride = 'amountOverride' in params.updates;
  const hasPriority =
    params.updates.allocationPriority !== undefined && params.updates.allocationPriority !== null;
  const reqOverride = hasOverride
    ? params.updates.amountOverride === null || params.updates.amountOverride === undefined
      ? null
      : validateAmount(params.updates.amountOverride, 'Amount override')
    : null;
  const reqPriority = hasPriority ? validatePriority(Number(params.updates.allocationPriority)) : null;

  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => updateSqliteFeeScheduleItem(database, { scheduleId: sid, itemId: iid, amountOverride: hasOverride ? reqOverride : undefined, allocationPriority: hasPriority ? reqPriority : undefined, actorUserId: actor, ipAddress: params.ipAddress ?? null }));
  if (db.getDatabaseAdapter() === 'mysql') return updateMysqlFeeScheduleItem({ scheduleId: sid, itemId: iid, amountOverride: hasOverride ? reqOverride : undefined, allocationPriority: hasPriority ? reqPriority as number : undefined, actorUserId: actor, ipAddress: params.ipAddress ?? null });

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await lockDraftSchedule(client, sid);
    const existingRes = await client.query(
      `
      SELECT id, base_amount_snapshot, amount_override, allocation_priority
        FROM program_fee_schedule_items
       WHERE id = $1 AND schedule_id = $2 FOR UPDATE
      `,
      [iid, sid]
    );
    if (existingRes.rows.length === 0) {
      throw new Error('Schedule item was not found.');
    }
    const existing = existingRes.rows[0];
    const amountOverride = hasOverride
      ? reqOverride
      : existing.amount_override === null || existing.amount_override === undefined
      ? null
      : Number(existing.amount_override);
    const priority = hasPriority ? (reqPriority as number) : Number(existing.allocation_priority);
    await client.query(
      'UPDATE program_fee_schedule_items SET amount_override = $1, allocation_priority = $2 WHERE id = $3 AND schedule_id = $4',
      [amountOverride, priority, iid, sid]
    );
    const effectiveAmount =
      amountOverride !== null ? amountOverride : Number(existing.base_amount_snapshot);
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_SCHEDULE_ITEM_UPDATED',
      'PROGRAM_FEE_SCHEDULE',
      sid,
      {
        scheduleItemId: iid,
        amountOverride,
        allocationPriority: priority,
        effectiveAmount,
        changedAmountOverride: hasOverride,
        changedAllocationPriority: hasPriority,
      },
      params.ipAddress ?? null
    );
    await client.query('COMMIT');
    return { id: iid, effectiveAmount };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function removeFeeScheduleItem(params: {
  scheduleId: string;
  itemId: string;
  actorUserId: string;
  ipAddress?: string | null;
}) {

  const actor = reqText(params.actorUserId, 'Actor user ID');
  const sid = reqText(params.scheduleId, 'Schedule ID');
  const iid = reqText(params.itemId, 'Schedule item ID');

  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => removeSqliteFeeScheduleItem(database, { scheduleId: sid, itemId: iid, actorUserId: actor, ipAddress: params.ipAddress ?? null }));
  if (db.getDatabaseAdapter() === 'mysql') return removeMysqlFeeScheduleItem({ scheduleId: sid, itemId: iid, actorUserId: actor, ipAddress: params.ipAddress ?? null });

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await lockDraftSchedule(client, sid);
    const delRes = await client.query(
      'DELETE FROM program_fee_schedule_items WHERE id = $1 AND schedule_id = $2 RETURNING id, fee_catalog_item_id',
      [iid, sid]
    );
    if (delRes.rows.length === 0) {
      throw new Error('Schedule item was not found.');
    }
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_SCHEDULE_ITEM_REMOVED',
      'PROGRAM_FEE_SCHEDULE',
      sid,
      { scheduleItemId: iid, feeCatalogItemId: delRes.rows[0].fee_catalog_item_id },
      params.ipAddress ?? null
    );
    await client.query('COMMIT');
    return { id: iid, removed: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function cloneProgramFeeSchedule(params: {
  sourceScheduleId: string;
  programmeId?: string | null;
  session?: string | null;
  level?: string | null;
  actorUserId: string;
  ipAddress?: string | null;
}) {

  const actor = reqText(params.actorUserId, 'Actor user ID');
  const srcId = reqText(params.sourceScheduleId, 'Source schedule ID');
  const newId = crypto.randomUUID();

  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => cloneSqliteProgramFeeSchedule(database, { sourceScheduleId: srcId, programmeId: params.programmeId ? reqText(params.programmeId, 'Programme ID') : undefined, session: params.session ? reqText(params.session, 'Academic session') : undefined, level: params.level ? reqText(params.level, 'Level') : undefined, actorUserId: actor, ipAddress: params.ipAddress ?? null }));
  if (db.getDatabaseAdapter() === 'mysql') return cloneMysqlProgramFeeSchedule({ sourceScheduleId: srcId, programmeId: params.programmeId ? reqText(params.programmeId, 'Programme ID') : '', session: params.session ? reqText(params.session, 'Academic session') : '', level: params.level ? reqText(params.level, 'Level') : '', actorUserId: actor, ipAddress: params.ipAddress ?? null });

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const srcRes = await client.query(
      'SELECT id, programme_id, session, level FROM program_fee_schedule WHERE id = $1 FOR SHARE',
      [srcId]
    );
    if (srcRes.rows.length === 0) {
      throw new Error('Source fee schedule was not found.');
    }
    const src = srcRes.rows[0];
    const pid = params.programmeId ? reqText(params.programmeId, 'Programme ID') : String(src.programme_id);
    const sess = params.session ? reqText(params.session, 'Academic session') : String(src.session);
    const lvl = params.level ? reqText(params.level, 'Level') : String(src.level);

    await client.query(
      `
      INSERT INTO program_fee_schedule (
        id, programme_id, session, level, status, is_active, created_at, created_by
      )
      VALUES ($1, $2, $3, $4, 'DRAFT', FALSE, NOW(), $5)
      `,
      [newId, pid, sess, lvl, actor]
    );
    await client.query(
      `
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, amount_override, base_amount_snapshot,
        fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
      )
      SELECT gen_random_uuid()::text, $1, fee_catalog_item_id, amount_override, base_amount_snapshot,
             fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
        FROM program_fee_schedule_items
       WHERE schedule_id = $2
      `,
      [newId, srcId]
    );
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_SCHEDULE_CLONED',
      'PROGRAM_FEE_SCHEDULE',
      newId,
      { sourceScheduleId: srcId, programmeId: pid, session: sess, level: lvl, isActive: false },
      params.ipAddress ?? null
    );
    await client.query('COMMIT');
    return { id: newId, isActive: false };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteProgramFeeSchedule(
  scheduleId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  const actor = reqText(actorUserId, 'Actor user ID');
  const sid = reqText(scheduleId, 'Schedule ID');

  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Permanent programme fee schedule deletion is supported only with SQLite.');
  }

  return db.withSqliteDatabase((database) =>
    deleteSqliteFeeSchedule(database, sid, actor, ipAddress)
  );
}
export async function publishProgramFeeSchedule(
  scheduleId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {

  const actor = reqText(actorUserId, 'Actor user ID');
  const sid = reqText(scheduleId, 'Schedule ID');
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => publishSqliteProgramFeeSchedule(database, sid, actor, ipAddress));
  if (db.getDatabaseAdapter() === 'mysql') return publishMysqlProgramFeeSchedule(sid, actor, ipAddress);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const rowRes = await client.query(
      'SELECT id, status, is_active FROM program_fee_schedule WHERE id = $1 FOR UPDATE',
      [sid]
    );
    if (rowRes.rows.length === 0) {
      throw new Error('Fee schedule was not found.');
    }
    const row = rowRes.rows[0];
    if (!row.is_active) {
      throw new Error('Activate the schedule before publishing it.');
    }
    if (row.status === 'PUBLISHED') {
      throw new Error('This fee schedule is already published.');
    }
    const cntRes = await client.query(
      'SELECT COUNT(*)::integer AS item_count FROM program_fee_schedule_items WHERE schedule_id = $1',
      [sid]
    );
    if (Number(cntRes.rows[0].item_count) < 1) {
      throw new Error('Add at least one fee item before publishing the schedule.');
    }
    await client.query(
      "UPDATE program_fee_schedule SET status = 'PUBLISHED', published_at = NOW() WHERE id = $1",
      [sid]
    );
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_SCHEDULE_PUBLISHED',
      'PROGRAM_FEE_SCHEDULE',
      sid,
      { status: 'PUBLISHED' },
      ipAddress
    );
    await client.query('COMMIT');
    return { id: sid, status: 'PUBLISHED' };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function unpublishProgramFeeSchedule(
  scheduleId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {

  const actor = reqText(actorUserId, 'Actor user ID');
  const sid = reqText(scheduleId, 'Schedule ID');
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => unpublishSqliteProgramFeeSchedule(database, sid, actor, ipAddress));
  if (db.getDatabaseAdapter() === 'mysql') return unpublishMysqlProgramFeeSchedule(sid, actor, ipAddress);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const rowRes = await client.query(
      'SELECT id, status FROM program_fee_schedule WHERE id = $1 FOR UPDATE',
      [sid]
    );
    if (rowRes.rows.length === 0) {
      throw new Error('Fee schedule was not found.');
    }
    if (rowRes.rows[0].status !== 'PUBLISHED') {
      throw new Error('Only published schedules can be unpublished.');
    }
    await client.query(
      "UPDATE program_fee_schedule SET status = 'DRAFT', published_at = NULL WHERE id = $1",
      [sid]
    );
    await writeFeeAuditLog(
      client,
      actor,
      'FEE_SCHEDULE_UNPUBLISHED',
      'PROGRAM_FEE_SCHEDULE',
      sid,
      { status: 'DRAFT' },
      ipAddress
    );
    await client.query('COMMIT');
    return { id: sid, status: 'DRAFT' };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function setFeeScheduleActive(
  scheduleId: string,
  active: boolean,
  actorUserId: string,
  ipAddress: string | null = null
) {

  const actor = reqText(actorUserId, 'Actor user ID');
  const sid = reqText(scheduleId, 'Schedule ID');
  if (db.getDatabaseAdapter() === 'sqlite') return db.withSqliteDatabase(database => setSqliteFeeScheduleActive(database, sid, active, actor, ipAddress));
  if (db.getDatabaseAdapter() === 'mysql') return setMysqlFeeScheduleActive(sid, active, actor, ipAddress);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const rowRes = await client.query(
      'SELECT id, status, is_active FROM program_fee_schedule WHERE id = $1 FOR UPDATE',
      [sid]
    );
    if (rowRes.rows.length === 0) {
      throw new Error('Fee schedule was not found.');
    }
    const row = rowRes.rows[0];
    if (Boolean(row.is_active) === active) {
      throw new Error(active ? 'This schedule is already active.' : 'This schedule is already inactive.');
    }
    if (active && row.status !== 'DRAFT') {
      throw new Error('An inactive schedule must be a draft before it can be activated.');
    }
    if (!active) {
      await client.query(
        "UPDATE program_fee_schedule SET is_active = FALSE, status = 'DRAFT', published_at = NULL WHERE id = $1",
        [sid]
      );
    } else {
      try {
        await client.query('UPDATE program_fee_schedule SET is_active = TRUE WHERE id = $1', [sid]);
      } catch (err: any) {
        if (err?.code === '23505') {
          throw new Error(
            'Another active schedule already exists for this programme, session and level. Deactivate it first.'
          );
        }
        throw err;
      }
    }
    await writeFeeAuditLog(
      client,
      actor,
      active ? 'FEE_SCHEDULE_ACTIVATED' : 'FEE_SCHEDULE_DEACTIVATED',
      'PROGRAM_FEE_SCHEDULE',
      sid,
      { isActive: active, status: 'DRAFT' },
      ipAddress
    );
    await client.query('COMMIT');
    return { id: sid, isActive: active };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ==================== STUDENT OBLIGATIONS & PAYMENTS ====================

export async function getStudentFeesPg(studentId: string) {
  assertSqliteFeeOperationUnavailable('Student fee enquiries');

  const sid = reqText(studentId, 'Student ID', 256);
  if (db.getDatabaseAdapter() === 'mysql') return getMysqlStudentFees(sid);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT id, student_id, programme_id, session, level, fee_catalog_item_id,
             fee_name_snapshot, fee_type_snapshot, fee_category_snapshot,
             allocation_priority_snapshot, amount_due, amount_paid, balance,
             status, due_date, source, generated_at
        FROM student_fee_obligations
       WHERE student_id = $1
       ORDER BY session DESC, allocation_priority_snapshot ASC, generated_at ASC, id ASC
      `,
      [studentId]
    );
    return res.rows;
  } finally {
    client.release();
  }
}

export async function getStudentPaymentHistoryPg(studentId: string) {
  assertSqliteFeeOperationUnavailable('Student payment history');

  const sid = reqText(studentId, 'Student ID', 256);
  if (db.getDatabaseAdapter() === 'mysql') return getMysqlStudentPaymentHistory(sid);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const payRes = await client.query(
      `
      SELECT p.id, p.receipt_number, p.student_id, p.amount, p.method,
             p.recorded_by, p.recorded_at, p.notes, p.session,
             p.allocation_category, p.fee_catalog_item_id
        FROM student_payments p
       WHERE p.student_id = $1
       ORDER BY p.recorded_at DESC, p.id DESC
      `,
      [studentId]
    );
    const allocRes = await client.query(
      `
      SELECT a.id, a.payment_id, a.obligation_id, a.fee_catalog_item_id,
             a.fee_name_snapshot, a.fee_category_snapshot, a.amount_allocated
        FROM student_payment_allocations a
        INNER JOIN student_payments p ON p.id = a.payment_id
       WHERE p.student_id = $1
       ORDER BY p.recorded_at DESC, a.id ASC
      `,
      [studentId]
    );
    return { payments: payRes.rows, allocations: allocRes.rows };
  } finally {
    client.release();
  }
}

function makeReceiptNumber(): string {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `EDO-FEE-${day}-${suffix}`;
}

export async function recordFeePayment(params: {
  studentId: string;
  amount: unknown;
  method: string;
  recordedBy: string;
  idempotencyKey: string;
  notes: string;
  session?: string | null;
  ipAddress?: string | null;
  allocationCategory?: string | null;
  feeCatalogItemId?: string | null;
}) {
  assertSqliteFeeOperationUnavailable('Fee payment recording');

  const sid = (params.studentId || '').trim();
  const recBy = (params.recordedBy || '').trim();
  const meth = (params.method || '').trim();
  const idem = (params.idempotencyKey || '').trim();
  const cleanAmount = validateAmount(params.amount, 'Payment amount');

  if (!sid || !recBy || !meth || !idem) {
    throw new Error('Student, payment method, recording user and idempotency key are required.');
  }
  if (idem.length > 200) {
    throw new Error('Idempotency key is too long.');
  }
  const allocCat = params.allocationCategory ?? null;
  if (allocCat !== null && allocCat !== 'COMPULSORY' && allocCat !== 'OPTIONAL') {
    throw new Error('Payment category must be COMPULSORY or OPTIONAL.');
  }
  const feeCatId = (params.feeCatalogItemId || '').trim() || null;
  if (feeCatId && feeCatId.length > 256) {
    throw new Error('Fee item ID is too long.');
  }
  if (allocCat && feeCatId) {
    throw new Error('Select either a payment category or an individual fee item, not both.');
  }

  const cleanNotes = reqText(params.notes, 'Payment evidence or receipt reference', 500);
  const cleanSession =
    typeof params.session === 'string' && params.session.trim() ? params.session.trim() : null;

  if (db.getDatabaseAdapter() === 'mysql') return recordMysqlFeePayment({ studentId: sid, amount: cleanAmount, method: meth, recordedBy: recBy, idempotencyKey: idem, notes: cleanNotes, session: cleanSession, allocationCategory: allocCat, feeCatalogItemId: feeCatId, ipAddress: params.ipAddress ?? null });

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `
      SELECT id, receipt_number, student_id, amount, method, recorded_by,
             recorded_at, notes, session, allocation_category, fee_catalog_item_id
        FROM student_payments
       WHERE idempotency_key = $1
      `,
      [idem]
    );
    if (existingRes.rows.length > 0) {
      const existing = existingRes.rows[0];
      const same =
        existing.student_id === sid &&
        money(existing.amount) === cleanAmount &&
        existing.method === meth &&
        existing.recorded_by === recBy &&
        (existing.notes || null) === cleanNotes &&
        (existing.session || null) === cleanSession &&
        (existing.allocation_category || null) === allocCat &&
        (existing.fee_catalog_item_id || null) === feeCatId;
      if (!same) {
        throw new Error('This idempotency key has already been used for a different payment request.');
      }
      const allocRes = await client.query(
        `
        SELECT obligation_id, fee_catalog_item_id, fee_name_snapshot,
               fee_category_snapshot, amount_allocated
          FROM student_payment_allocations
         WHERE payment_id = $1
         ORDER BY id
        `,
        [existing.id]
      );
      await client.query('COMMIT');
      return {
        id: existing.id,
        receiptNumber: existing.receipt_number,
        studentId: existing.student_id,
        amount: money(existing.amount),
        method: existing.method,
        recordedBy: existing.recorded_by,
        recordedAt: isoOrNull(existing.recorded_at),
        allocations: allocRes.rows.map((r: any) => ({
          obligationId: r.obligation_id,
          feeCatalogItemId: r.fee_catalog_item_id,
          feeName: r.fee_name_snapshot,
          category: r.fee_category_snapshot,
          amountAllocated: money(r.amount_allocated),
        })),
      };
    }

    const obRes = await client.query(
      `
      SELECT id, fee_catalog_item_id, fee_name_snapshot, fee_category_snapshot,
             allocation_priority_snapshot, amount_due, amount_paid, balance, due_date, generated_at
        FROM student_fee_obligations
       WHERE student_id = $1 AND balance > 0
         AND ($2::text IS NULL OR fee_category_snapshot = $2)
         AND ($3::text IS NULL OR fee_catalog_item_id = $3)
       ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END ASC,
                allocation_priority_snapshot ASC, due_date ASC NULLS LAST,
                generated_at ASC, id ASC
       FOR UPDATE
      `,
      [sid, allocCat, feeCatId]
    );
    const obligations = obRes.rows;
    const totalOutstanding =
      Math.round(obligations.reduce((sum: number, r: any) => sum + money(r.balance), 0) * 100) /
      100;
    if (cleanAmount > totalOutstanding) {
      throw new Error(
        `Payment exceeds the student's outstanding balance of ${totalOutstanding.toFixed(2)}.`
      );
    }
    if (totalOutstanding <= 0) {
      throw new Error('This student has no outstanding fee obligations.');
    }

    const paymentId = crypto.randomUUID();
    const receiptNumber = makeReceiptNumber();
    const recordedAt = new Date();
    const payInsert = await client.query(
      `
      INSERT INTO student_payments (
        id, receipt_number, idempotency_key, student_id, amount, method,
        recorded_by, recorded_at, notes, session, allocation_category, fee_catalog_item_id
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING id
      `,
      [
        paymentId,
        receiptNumber,
        idem,
        sid,
        cleanAmount,
        meth,
        recBy,
        recordedAt.toISOString(),
        cleanNotes,
        cleanSession,
        allocCat,
        feeCatId,
      ]
    );
    if ((payInsert.rowCount ?? payInsert.rows.length) !== 1) {
      throw new Error('Payment record could not be created.');
    }

    let remaining = cleanAmount;
    const allocations: Array<Record<string, any>> = [];
    for (const ob of obligations) {
      if (remaining <= 0) break;
      const balance = money(ob.balance);
      const allocated = Math.round(Math.min(balance, remaining) * 100) / 100;
      if (allocated <= 0) continue;
      const newPaid = Math.round((money(ob.amount_paid) + allocated) * 100) / 100;
      const newBalance = Math.round((balance - allocated) * 100) / 100;
      const status = newBalance === 0 ? 'PAID' : newPaid > 0 ? 'PARTIALLY_PAID' : 'UNPAID';

      await client.query(
        'UPDATE student_fee_obligations SET amount_paid = $1, balance = $2, status = $3 WHERE id = $4',
        [newPaid, newBalance, status, ob.id]
      );
      await client.query(
        `
        INSERT INTO student_payment_allocations (
          id, payment_id, obligation_id, fee_catalog_item_id,
          fee_name_snapshot, fee_category_snapshot, amount_allocated
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        `,
        [
          crypto.randomUUID(),
          paymentId,
          ob.id,
          ob.fee_catalog_item_id,
          ob.fee_name_snapshot,
          ob.fee_category_snapshot,
          allocated,
        ]
      );
      allocations.push({
        obligationId: ob.id,
        feeCatalogItemId: ob.fee_catalog_item_id,
        feeName: ob.fee_name_snapshot,
        category: ob.fee_category_snapshot,
        amountAllocated: allocated,
      });
      remaining = Math.round((remaining - allocated) * 100) / 100;
    }

    if (remaining !== 0) {
      throw new Error('Payment could not be fully allocated across student fee obligations.');
    }

    await writeFeeAuditLog(
      client,
      recBy,
      'STUDENT_FEE_PAYMENT_RECORDED',
      'STUDENT_PAYMENT',
      paymentId,
      {
        receiptNumber,
        studentId: sid,
        amount: cleanAmount,
        method: meth,
        allocationCategory: allocCat,
        feeCatalogItemId: feeCatId,
        allocationCount: allocations.length,
        evidenceReferenceProvided: true,
      },
      params.ipAddress ?? null
    );
    await client.query('COMMIT');
    return {
      id: paymentId,
      receiptNumber,
      studentId: sid,
      amount: cleanAmount,
      method: meth,
      recordedBy: recBy,
      recordedAt: isoOrNull(recordedAt),
      allocations,
    };
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505') {
      throw new Error(
        'This payment request may already have been processed. Check its idempotency key before retrying.'
      );
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function createStudentIdCardObligation(params: {
  studentId: string;
  programmeId: string;
  session: string;
  level: string;
  feeCatalogItemId: string;
  actorUserId: string;
  ipAddress?: string | null;
}) {
  if (db.getDatabaseAdapter() !== 'sqlite') {
    throw new Error('Student ID Card obligation creation is currently supported only with SQLite.');
  }

  const studentId = reqText(params.studentId, 'Student ID', 200);
  const programmeId = reqText(params.programmeId, 'Programme ID', 200);
  const session = reqText(params.session, 'Academic session', 200);
  const level = reqText(params.level, 'Student level', 200);
  const feeCatalogItemId = reqText(params.feeCatalogItemId, 'Fee Item ID', 200);
  const actorUserId = reqText(params.actorUserId, 'Actor user ID', 256);

  return db.withSqliteDatabase(database =>
    createSqliteStudentIdCardObligation(database, {
      studentId,
      programmeId,
      session,
      level,
      feeCatalogItemId,
      actorUserId,
      ipAddress: params.ipAddress ?? null,
    })
  );
}
export async function generateStudentFeeObligations(
  studentId: string,
  programmeId: string,
  session: string,
  level: string,
  source: string,
  actorUserId: string,
  ipAddress: string | null = null
) {

  const actor = reqText(actorUserId, 'Actor user ID');
  const sid = reqText(studentId, 'Student ID');
  const pid = reqText(programmeId, 'Programme ID');
  const sess = reqText(session, 'Academic session');
  const lvl = reqText(level, 'Student level');
  if (source !== 'ADMISSION' && source !== 'NEW_SESSION') {
    throw new Error('Invalid obligation generation source.');
  }
  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase((database) =>
      generateSqliteStudentFeeObligations(database, {
        studentId: sid,
        programmeId: pid,
        session: sess,
        level: lvl,
        source,
        actorUserId: actor,
        ipAddress,
      })
    );
  }

  if (db.getDatabaseAdapter() === 'mysql') return generateMysqlStudentFeeObligations(sid, pid, sess, lvl, source, actor, ipAddress);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const schedRes = await client.query(
      `
      SELECT id FROM program_fee_schedule
       WHERE programme_id = $1 AND session = $2 AND level = $3
         AND status = 'PUBLISHED' AND is_active = TRUE
       FOR SHARE
      `,
      [pid, sess, lvl]
    );
    if (schedRes.rows.length === 0) {
      throw new Error(
        'No active published fee schedule exists for this programme, session and level.'
      );
    }
    const schedId = schedRes.rows[0].id;
    const feeCond = source === 'ADMISSION' ? '' : "AND item.fee_type_snapshot = 'PER_SESSION'";
    const cntRes = await client.query(
      `
      SELECT COUNT(*)::integer AS candidate_count
        FROM program_fee_schedule_items AS item
       WHERE item.schedule_id = $1 ${feeCond}
      `,
      [schedId]
    );
    const candidateCount = Number(cntRes.rows[0].candidate_count);
    if (candidateCount < 1) {
      throw new Error(
        source === 'ADMISSION'
          ? 'The published schedule has no fee items.'
          : 'The published schedule has no per-session fee items for this session.'
      );
    }

    const invalidCatalogRes = await client.query(
      `
      SELECT COUNT(*)::integer AS invalid_count
        FROM program_fee_schedule_items AS item
        LEFT JOIN fee_catalog AS fc ON fc.id = item.fee_catalog_item_id
       WHERE item.schedule_id = $1 ${feeCond}
         AND (
           fc.id IS NULL
           OR fc.is_active IS DISTINCT FROM TRUE
           OR fc.amount IS NULL
           OR fc.amount <= 0
         )
      `,
      [schedId]
    );
    if (Number(invalidCatalogRes.rows[0].invalid_count) > 0) {
      throw new Error(
        'A scheduled fee item is missing an active Fee Item catalogue entry with a valid amount. Correct the catalogue before generating student obligations.'
      );
    }
    const insRes = await client.query(
      `
      INSERT INTO student_fee_obligations (
        id, student_id, programme_id, session, level, fee_catalog_item_id,
        fee_name_snapshot, fee_category_snapshot, fee_type_snapshot,
        allocation_priority_snapshot, amount_due, amount_paid, balance,
        status, due_date, source, generated_at
      )
      SELECT gen_random_uuid()::text, $1, $2, $3, $4, item.fee_catalog_item_id,
             item.fee_name_snapshot, item.fee_category_snapshot, item.fee_type_snapshot,
             item.allocation_priority, fc.amount,
             0, fc.amount,
             'UNPAID', NULL, $5, NOW()
        FROM program_fee_schedule_items AS item
        INNER JOIN fee_catalog AS fc ON fc.id = item.fee_catalog_item_id
       WHERE item.schedule_id = $6 ${feeCond}
       ON CONFLICT (student_id, fee_catalog_item_id)
       WHERE fee_type_snapshot = 'ONE_TIME'
       DO NOTHING
       RETURNING id, amount_due
      `,
      [sid, pid, sess, lvl, source, schedId]
    );
    const inserted = insRes.rows;
    const obligationIds = inserted.map((r: any) => r.id);
    const totalAmount =
      Math.round(inserted.reduce((sum: number, r: any) => sum + Number(r.amount_due), 0) * 100) /
      100;
    const generatedCount = inserted.length;
    const skippedCount = candidateCount - generatedCount;

    if (generatedCount > 0) {
      await writeFeeAuditLog(
        client,
        actor,
        'STUDENT_FEE_OBLIGATIONS_GENERATED',
        'STUDENT',
        sid,
        {
          scheduleId: schedId,
          programmeId: pid,
          session: sess,
          level: lvl,
          source,
          generatedCount,
          skippedCount,
          totalAmount,
        },
        ipAddress
      );
    }
    await client.query('COMMIT');
    return {
      studentId: sid,
      scheduleId: schedId,
      session: sess,
      source,
      generatedCount,
      skippedCount,
      totalAmount,
      obligationIds,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function activateAdmissionFeeObligations(params: {
  applicationId: string;
  studentId: string;
  programmeId: string;
  session: string;
  level: string;
  activatedBy: string;
  ipAddress?: string | null;
}) {


  const appId = reqText(params.applicationId, 'Application ID', 200);
  const sid = reqText(params.studentId, 'Student ID', 200);
  const pid = reqText(params.programmeId, 'Programme ID', 200);
  const sess = reqText(params.session, 'Academic session', 200);
  const lvl = reqText(params.level, 'Student level', 200);
  const actor = reqText(params.activatedBy, 'Activating user ID', 200);
  const ipAddr = (params.ipAddress || '').trim() || null;

  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase(async (database) => {
      const started = startSqliteAdmissionFeeActivation(database, {
        applicationId: appId,
        studentId: sid,
        programmeId: pid,
        session: sess,
        level: lvl,
        activatedBy: actor,
        ipAddress: ipAddr,
      });

      if (started.alreadyCompleted) {
        return {
          applicationId: appId,
          studentId: sid,
          status: 'COMPLETED',
          alreadyCompleted: true,
          obligations: null,
        };
      }

      let obligations;

      try {
        obligations = generateSqliteStudentFeeObligations(database, {
          studentId: sid,
          programmeId: pid,
          session: sess,
          level: lvl,
          source: 'ADMISSION',
          actorUserId: actor,
          ipAddress: ipAddr,
        });
      } catch {
        try {
          failSqliteAdmissionFeeActivation(database, {
            applicationId: appId,
            studentId: sid,
            activatedBy: actor,
            ipAddress: ipAddr,
          });
        } catch {
          // Keep the original generation failure as the primary error.
        }

        throw new Error(
          'Fee obligation generation failed. The admission activation is recorded for retry.'
        );
      }

      completeSqliteAdmissionFeeActivation(database, {
        applicationId: appId,
        studentId: sid,
        programmeId: pid,
        session: sess,
        level: lvl,
        activatedBy: actor,
        generatedCount: obligations.generatedCount,
        skippedCount: obligations.skippedCount,
        totalAmount: obligations.totalAmount,
        ipAddress: ipAddr,
      });

      return {
        applicationId: appId,
        studentId: sid,
        status: 'COMPLETED',
        alreadyCompleted: false,
        obligations,
      };
    });
  }
  if (db.getDatabaseAdapter() === 'mysql') {
    return activateMysqlAdmissionFeeObligations({
      applicationId: appId,
      studentId: sid,
      programmeId: pid,
      session: sess,
      level: lvl,
      activatedBy: actor,
      ipAddress: ipAddr,
    });
  }

  const lockClient = await getPgClient();
  if (!lockClient) throw new Error('PostgreSQL is not configured.');
  let lockAcquired = false;
  try {
    await lockClient.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [appId]);
    lockAcquired = true;

    let alreadyCompleted = false;
    const client = await getPgClient();
    if (!client) throw new Error('PostgreSQL is not configured.');
    try {
      await client.query('BEGIN');
      await client.query(
        `
        INSERT INTO admission_fee_activation_ledger (
          application_id, student_id, programme_id, academic_session, level, status, activated_by
        )
        VALUES ($1,$2,$3,$4,$5,'PENDING',$6)
        ON CONFLICT (application_id) DO NOTHING
        `,
        [appId, sid, pid, sess, lvl, actor]
      );
      const rowRes = await client.query(
        `
        SELECT application_id, student_id, programme_id, academic_session, level, status
          FROM admission_fee_activation_ledger
         WHERE application_id = $1 FOR UPDATE
        `,
        [appId]
      );
      if (rowRes.rows.length === 0) {
        throw new Error('Admission activation ledger record could not be loaded.');
      }
      const row = rowRes.rows[0];
      if (
        row.student_id !== sid ||
        row.programme_id !== pid ||
        row.academic_session !== sess ||
        row.level !== lvl
      ) {
        throw new Error('Admission activation details do not match the existing ledger record.');
      }
      if (row.status === 'COMPLETED') {
        alreadyCompleted = true;
      } else {
        await client.query(
          `
          UPDATE admission_fee_activation_ledger
             SET status = 'PENDING', attempts = attempts + 1, last_error = NULL, updated_at = NOW()
           WHERE application_id = $1
          `,
          [appId]
        );
        await writeFeeAuditLog(
          client,
          actor,
          'ADMISSION_FEE_ACTIVATION_STARTED',
          'ADMISSION_FEE_ACTIVATION',
          appId,
          { studentId: sid, programmeId: pid, session: sess, level: lvl },
          ipAddr
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if (alreadyCompleted) {
      return {
        applicationId: appId,
        studentId: sid,
        status: 'COMPLETED',
        alreadyCompleted: true,
        obligations: null,
      };
    }

    let obligations: any;
    try {
      obligations = await generateStudentFeeObligations(
        sid,
        pid,
        sess,
        lvl,
        'ADMISSION',
        actor,
        ipAddr
      );
    } catch {
      const fClient = await getPgClient();
      if (fClient) {
        try {
          await fClient.query('BEGIN');
          await fClient.query(
            `
            UPDATE admission_fee_activation_ledger
               SET status = 'FAILED', last_error = $1, completed_at = NULL, updated_at = NOW()
             WHERE application_id = $2
            `,
            ['FEE_OBLIGATION_GENERATION_FAILED', appId]
          );
          await writeFeeAuditLog(
            fClient,
            actor,
            'ADMISSION_FEE_ACTIVATION_FAILED',
            'ADMISSION_FEE_ACTIVATION',
            appId,
            { studentId: sid, errorCode: 'FEE_OBLIGATION_GENERATION_FAILED' },
            ipAddr
          );
          await fClient.query('COMMIT');
        } catch {
          await fClient.query('ROLLBACK').catch(() => {});
        } finally {
          fClient.release();
        }
      }
      throw new Error(
        'Fee obligation generation failed. The admission activation is recorded for retry.'
      );
    }

    const cClient = await getPgClient();
    if (cClient) {
      try {
        await cClient.query('BEGIN');
        const upd = await cClient.query(
          `
          UPDATE admission_fee_activation_ledger
             SET status = 'COMPLETED', last_error = NULL, completed_at = NOW(), updated_at = NOW()
           WHERE application_id = $1 AND status = 'PENDING'
          `,
          [appId]
        );
        if ((upd.rowCount ?? 0) !== 1) {
          throw new Error('Admission activation could not be marked as completed.');
        }
        await writeFeeAuditLog(
          cClient,
          actor,
          'ADMISSION_FEE_ACTIVATION_COMPLETED',
          'ADMISSION_FEE_ACTIVATION',
          appId,
          {
            studentId: sid,
            programmeId: pid,
            session: sess,
            level: lvl,
            generatedCount: obligations.generatedCount,
            skippedCount: obligations.skippedCount,
            totalAmount: obligations.totalAmount,
          },
          ipAddr
        );
        await cClient.query('COMMIT');
      } catch (err) {
        await cClient.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        cClient.release();
      }
    }

    return {
      applicationId: appId,
      studentId: sid,
      status: 'COMPLETED',
      alreadyCompleted: false,
      obligations,
    };
  } finally {
    if (lockAcquired) {
      await lockClient
        .query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [appId])
        .catch(() => {});
    }
    lockClient.release();
  }
}

export async function listRetryableAdmissionFeeActivations(limit = 50) {


  const safeLimit = Math.min(Math.max(Number.isFinite(limit) ? Math.trunc(limit) : 50, 1), 200);
  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase((database) =>
      listSqliteRetryableAdmissionFeeActivations(database, safeLimit)
    );
  }

  if (db.getDatabaseAdapter() === 'mysql') return listMysqlRetryableAdmissionFeeActivations(limit);

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT application_id AS "applicationId", student_id AS "studentId",
             programme_id AS "programmeId", academic_session AS "academicSession",
             level, status, attempts, last_error AS "lastError", activated_at AS "activatedAt"
        FROM admission_fee_activation_ledger
       WHERE status IN ('PENDING', 'FAILED')
       ORDER BY created_at ASC
       LIMIT $1
      `,
      [safeLimit]
    );
    return res.rows.map((r: any) => ({
      ...r,
      attempts: Number(r.attempts),
      activatedAt: isoOrNull(r.activatedAt),
    }));
  } finally {
    client.release();
  }
}


export async function createRelationalPaystackAttempt(params: Parameters<typeof createMysqlPaystackAttempt>[0]) {
 if (db.getDatabaseAdapter() !== 'mysql') throw new Error('Relational Paystack attempts require the MySQL adapter.');
 return createMysqlPaystackAttempt(params);
}
export async function getRelationalPaystackAttempt(reference:string) {
 if (db.getDatabaseAdapter() !== 'mysql') throw new Error('Relational Paystack attempts require the MySQL adapter.');
 return getMysqlPaystackAttempt(reference);
}
export async function settleRelationalPaystackAttempt(params: Parameters<typeof settleMysqlPaystackAttempt>[0]) {
 if (db.getDatabaseAdapter() !== 'mysql') throw new Error('Relational Paystack settlement requires the MySQL adapter.');
 return settleMysqlPaystackAttempt(params);
}
export async function updateRelationalPaystackCheckout(reference:string,url:string,accessCode:string|null) {
 if (db.getDatabaseAdapter() !== 'mysql') throw new Error('Relational Paystack checkout requires the MySQL adapter.');
 return updateMysqlPaystackAttemptCheckout(reference,url,accessCode);
}
export async function closeRelationalPaystackAttempt(reference:string,status:'FAILED'|'ABANDONED') {
 if (db.getDatabaseAdapter() !== 'mysql') throw new Error('Relational Paystack attempts require the MySQL adapter.');
 return closeMysqlPaystackAttempt(reference,status);
}


export async function createRelationalDocumentFeeObligation(params:Parameters<typeof createMysqlDocumentFeeObligation>[0]){
 if(db.getDatabaseAdapter()!=='mysql')throw new Error('Relational document fee requests require the MySQL adapter.');
 return createMysqlDocumentFeeObligation(params);
}
export async function getRelationalDocumentRequests(studentId:string,documentType?:'TRANSCRIPT'|'FINAL_CERTIFICATE'|'STATEMENT_OF_RESULT'){
 if(db.getDatabaseAdapter()!=='mysql')throw new Error('Relational document requests require the MySQL adapter.');
 return getMysqlDocumentRequests(studentId,documentType);
}
export async function getRelationalDocumentRequestByDocumentId(documentId:string){
 if(db.getDatabaseAdapter()!=='mysql')throw new Error('Relational document requests require the MySQL adapter.');
 return getMysqlDocumentRequestByDocumentId(documentId);
}
export async function markRelationalDocumentRequestIssued(documentId:string,actor:string,ipAddress:string|null){
 if(db.getDatabaseAdapter()!=='mysql')throw new Error('Relational document requests require the MySQL adapter.');
 return markMysqlDocumentRequestIssued(documentId,actor,ipAddress);
}

const ALLOWED_FEE_DESIGNATION_WORKFLOWS = [
  'TRANSCRIPT',
  'FINAL_CERTIFICATE',
  'ACCEPTANCE',
  'APPLICATION_BASIC',
  'APPLICATION_ND',
  'APPLICATION_HND'
] as const;

function validateFeeDesignationCode(code: string): string {
  const value = String(code ?? '').trim();
  if (!/^[A-Z0-9_]{1,64}$/.test(value)) {
    const error: any = new Error('A valid designation code is required.');
    error.statusCode = 400;
    throw error;
  }
  return value;
}

function validateFeeDesignationActor(actor: string): string {
  const value = String(actor ?? '').trim();
  if (!value) {
    const error: any = new Error('A Super Admin actor is required.');
    error.statusCode = 400;
    throw error;
  }
  return value;
}

function validateFeeDesignationFields(displayName: string, description: string) {
  const name = String(displayName ?? '').trim();
  const detail = String(description ?? '').trim();

  if (!name || name.length > 150) {
    const error: any = new Error('Display name is required and must not exceed 150 characters.');
    error.statusCode = 400;
    throw error;
  }

  if (detail.length > 5000) {
    const error: any = new Error('Description must not exceed 5000 characters.');
    error.statusCode = 400;
    throw error;
  }

  return { displayName: name, description: detail };
}

function assertFeeDesignationAdapterSupported(): void {
  if (['sqlite', 'mysql', 'postgres'].includes(db.getDatabaseAdapter())) return;

  const error: any = new Error('Fee designation management is not supported by the configured database adapter.');
  error.statusCode = 503;
  error.code = 'FEE_DESIGNATION_ADAPTER_UNAVAILABLE';
  throw error;
}

export async function listFeeDesignations() {
  assertFeeDesignationAdapterSupported();

  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase(database => listSqliteFeeDesignations(database));
  }

  if (db.getDatabaseAdapter() === 'mysql') {
    return listMysqlFeeDesignations();
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    const result = await client.query(
      `SELECT code,
              display_name AS "displayName",
              description,
              workflow_type AS "workflowType",
              is_active AS "isActive",
              is_system AS "isSystem",
              amount,
              created_at AS "createdAt",
              updated_at AS "updatedAt"
       FROM fee_designation_registry
       ORDER BY is_system DESC, display_name ASC`
    );
    return result.rows;
  } finally {
    (client as any).release?.();
  }
}


export async function createFeeDesignation(
  actorUserId: string,
  code: string,
  displayName: string,
  description: string,
  ipAddress?: string
) {
  assertFeeDesignationAdapterSupported();

  const actor = validateFeeDesignationActor(actorUserId);
  const designationCode = validateFeeDesignationCode(code);
  const fields = validateFeeDesignationFields(displayName, description);
  const ip = ipAddress ?? null;

  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase(database =>
      createSqliteFeeDesignation(
        database,
        actor,
        designationCode,
        fields.displayName,
        fields.description,
        ip
      )
    );
  }

  if (db.getDatabaseAdapter() === 'mysql') {
    return createMysqlFeeDesignation(
      actor,
      designationCode,
      fields.displayName,
      fields.description,
      ip
    );
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO fee_designation_registry (
         code, display_name, description, workflow_type,
         is_active, is_system, amount, created_at, updated_at
       )
       VALUES ($1, $2, $3, NULL, TRUE, FALSE, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [designationCode, fields.displayName, fields.description]
    );

    await writeFeeAuditLog(
      client,
      actor,
      'FEE_DESIGNATION_CREATED',
      'FEE_DESIGNATION',
      designationCode,
      {
        code: designationCode,
        displayName: fields.displayName,
        description: fields.description
      },
      ip
    );

    const result = await client.query(
      `SELECT code,
              display_name AS "displayName",
              description,
              workflow_type AS "workflowType",
              is_active AS "isActive",
              is_system AS "isSystem",
              amount,
              created_at AS "createdAt",
              updated_at AS "updatedAt"
       FROM fee_designation_registry
       WHERE code = $1`,
      [designationCode]
    );

    if (!result.rows[0]) {
      throw new Error('Created fee designation could not be read back.');
    }

    await client.query('COMMIT');
    return result.rows[0];
  } catch (error: any) {
    await client.query('ROLLBACK').catch(() => {});

    if (error?.code === '23505') {
      const conflict: any = new Error('A fee designation with this code already exists.');
      conflict.statusCode = 409;
      throw conflict;
    }

    throw error;
  } finally {
    (client as any).release?.();
  }
}
export async function updateFeeDesignation(
  actorUserId: string,
  code: string,
  displayName: string,
  description: string,
  ipAddress?: string
) {
  assertFeeDesignationAdapterSupported();

  const actor = validateFeeDesignationActor(actorUserId);
  const designationCode = validateFeeDesignationCode(code);
  const fields = validateFeeDesignationFields(displayName, description);

  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase(database =>
      updateSqliteFeeDesignation(
        database, actor, designationCode,
        fields.displayName, fields.description, ipAddress
      )
    );
  }

  if (db.getDatabaseAdapter() === 'mysql') {
    return updateMysqlFeeDesignation(
      actor, designationCode,
      fields.displayName, fields.description, ipAddress
    );
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    await client.query('BEGIN');

    const existingResult = await client.query(
      `SELECT display_name, description
       FROM fee_designation_registry
       WHERE code = $1
       FOR UPDATE`,
      [designationCode]
    );

    if (!existingResult.rows[0]) {
      const error: any = new Error('Fee designation was not found.');
      error.statusCode = 404;
      throw error;
    }

    await client.query(
      `UPDATE fee_designation_registry
       SET display_name = $1, description = $2, updated_at = CURRENT_TIMESTAMP
       WHERE code = $3`,
      [fields.displayName, fields.description, designationCode]
    );

    await writeFeeAuditLog(
      client, actor, 'FEE_DESIGNATION_UPDATED', 'FEE_DESIGNATION',
      designationCode,
      {
        previousDisplayName: existingResult.rows[0].display_name,
        previousDescription: existingResult.rows[0].description,
        displayName: fields.displayName,
        description: fields.description
      },
      ipAddress ?? null
    );

    await client.query('COMMIT');
    return { code: designationCode, ...fields };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    (client as any).release?.();
  }
}


export async function updateFeeDesignationAmount(
  actorUserId: string,
  code: string,
  amount: number,
  ipAddress?: string
) {
  assertFeeDesignationAdapterSupported();

  if (!Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) !== amount * 100) {
    const error: any = new Error('Fee designation amount must be positive and have no more than two decimal places.');
    error.statusCode = 400;
    throw error;
  }

  const actor = validateFeeDesignationActor(actorUserId);
  const designationCode = validateFeeDesignationCode(code);

  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase(database =>
      updateSqliteFeeDesignationAmount(database, actor, designationCode, amount, ipAddress)
    );
  }

  if (db.getDatabaseAdapter() === 'mysql') {
    return updateMysqlFeeDesignationAmount(actor, designationCode, amount, ipAddress);
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    await client.query('BEGIN');

    const existingResult = await client.query(
      `SELECT amount
       FROM fee_designation_registry
       WHERE code = $1
       FOR UPDATE`,
      [designationCode]
    );

    if (!existingResult.rows[0]) {
      const error: any = new Error('Fee designation was not found.');
      error.statusCode = 404;
      throw error;
    }

    const previousAmount = existingResult.rows[0].amount == null
      ? null
      : Number(existingResult.rows[0].amount);

    await client.query(
      `UPDATE fee_designation_registry
       SET amount = $1, updated_at = CURRENT_TIMESTAMP
       WHERE code = $2`,
      [amount, designationCode]
    );

    await writeFeeAuditLog(
      client,
      actor,
      'FEE_DESIGNATION_AMOUNT_UPDATED',
      'FEE_DESIGNATION',
      designationCode,
      { previousAmount, newAmount: amount },
      ipAddress ?? null
    );

    await client.query('COMMIT');
    return { code: designationCode, amount };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    (client as any).release?.();
  }
}

export async function setFeeDesignationActive(
  actorUserId: string,
  code: string,
  active: boolean,
  ipAddress?: string
) {
  assertFeeDesignationAdapterSupported();

  if (typeof active !== 'boolean') {
    const error: any = new Error('Active status must be a boolean.');
    error.statusCode = 400;
    throw error;
  }

  const actor = validateFeeDesignationActor(actorUserId);
  const designationCode = validateFeeDesignationCode(code);

  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase(database =>
      setSqliteFeeDesignationActive(database, actor, designationCode, active, ipAddress)
    );
  }

  if (db.getDatabaseAdapter() === 'mysql') {
    return setMysqlFeeDesignationActive(actor, designationCode, active, ipAddress);
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    await client.query('BEGIN');

    const existingResult = await client.query(
      `SELECT is_active
       FROM fee_designation_registry
       WHERE code = $1
       FOR UPDATE`,
      [designationCode]
    );

    if (!existingResult.rows[0]) {
      const error: any = new Error('Fee designation was not found.');
      error.statusCode = 404;
      throw error;
    }

    await client.query(
      `UPDATE fee_designation_registry
       SET is_active = $1, updated_at = CURRENT_TIMESTAMP
       WHERE code = $2`,
      [active, designationCode]
    );

    await writeFeeAuditLog(
      client, actor,
      active ? 'FEE_DESIGNATION_ACTIVATED' : 'FEE_DESIGNATION_DEACTIVATED',
      'FEE_DESIGNATION',
      designationCode,
      { previousActive: existingResult.rows[0].is_active, active },
      ipAddress ?? null
    );

    await client.query('COMMIT');
    return { code: designationCode, isActive: active };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    (client as any).release?.();
  }
}

export async function deleteFeeDesignation(
  actorUserId: string,
  code: string,
  ipAddress?: string
) {
  assertFeeDesignationAdapterSupported();

  const actor = validateFeeDesignationActor(actorUserId);
  const designationCode = validateFeeDesignationCode(code);

  if (db.getDatabaseAdapter() === 'sqlite') {
    return db.withSqliteDatabase(database =>
      deleteSqliteFeeDesignation(database, actor, designationCode, ipAddress)
    );
  }

  if (db.getDatabaseAdapter() === 'mysql') {
    return deleteMysqlFeeDesignation(actor, designationCode, ipAddress);
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');

  try {
    await client.query('BEGIN');

    const existingResult = await client.query(
      `SELECT is_system
       FROM fee_designation_registry
       WHERE code = $1
       FOR UPDATE`,
      [designationCode]
    );

    const existing = existingResult.rows[0];
    if (!existing) {
      const error: any = new Error('Fee designation was not found.');
      error.statusCode = 404;
      throw error;
    }

    if (existing.is_system) {
      const error: any = new Error('Built-in fee designations cannot be deleted.');
      error.statusCode = 409;
      throw error;
    }

    const usageResult = await client.query(
      'SELECT COUNT(*)::int AS usage_count FROM fee_catalog WHERE fee_code = $1',
      [designationCode]
    );

    if (Number(usageResult.rows[0]?.usage_count ?? 0) > 0) {
      await client.query(
        `UPDATE fee_designation_registry
         SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP
         WHERE code = $1`,
        [designationCode]
      );

      await writeFeeAuditLog(
        client, actor, 'FEE_DESIGNATION_ARCHIVED', 'FEE_DESIGNATION',
        designationCode,
        { code: designationCode, reason: 'Referenced by fee catalogue items' },
        ipAddress ?? null
      );

      await client.query('COMMIT');
      return { code: designationCode, deleted: false, archived: true };
    }

    await client.query(
      'DELETE FROM fee_designation_registry WHERE code = $1',
      [designationCode]
    );

    await writeFeeAuditLog(
      client, actor, 'FEE_DESIGNATION_DELETED', 'FEE_DESIGNATION',
      designationCode, { code: designationCode }, ipAddress ?? null
    );

    await client.query('COMMIT');
    return { code: designationCode, deleted: true };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    (client as any).release?.();
  }
}
