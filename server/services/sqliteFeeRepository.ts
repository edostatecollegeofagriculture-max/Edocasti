import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

type SqliteRow = Record<string, unknown>;

function now(): string {
  return new Date().toISOString();
}

function text(value: unknown, field: string, max = 150): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} is required.`);
  }
  const result = value.trim();
  if (result.length > max) throw new Error(`${field} cannot exceed ${max} characters.`);
  return result;
}

function amount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('Fee amount must be a positive number.');
  }
  const rounded = Math.round(value * 100) / 100;
  if (Math.abs(value - rounded) > 1e-7) {
    throw new Error('Fee amount cannot have more than two decimal places.');
  }
  return rounded;
}

function transaction<T>(database: DatabaseSync, work: () => T): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function audit(
  database: DatabaseSync,
  actor: string,
  action: string,
  resourceType: string,
  resourceId: string | null,
  details: Record<string, unknown> = {},
  ipAddress: string | null = null
): void {
  database.prepare(`
    INSERT INTO fee_audit_logs
      (id, actor_user_id, action, resource_type, resource_id, details, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    text(actor, 'Audit actor', 256),
    text(action, 'Audit action', 100),
    text(resourceType, 'Audit resource type', 100),
    resourceId,
    JSON.stringify(details),
    ipAddress,
    now()
  );
}

function mapCatalog(row: SqliteRow) {
  return {
    id: String(row.id),
    name: String(row.name),
    amount: Number(row.amount),
    feeType: String(row.fee_type),
    category: String(row.category),
    isActive: Number(row.is_active) === 1,
    description: String(row.description ?? ''),
    feeCode: row.fee_code == null ? null : String(row.fee_code),
    chargeMode: row.charge_mode == null ? null : String(row.charge_mode),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function duplicateError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/unique constraint failed/i.test(message)) {
    const conflict = new Error('A fee item with this fee code already exists.') as Error & {
      statusCode?: number;
    };
    conflict.statusCode = 409;
    throw conflict;
  }
  throw error;
}

export function listSqliteFeeCatalogItems(
  database: DatabaseSync,
  includeInactive = false
) {
  const rows = database.prepare(`
    SELECT * FROM fee_catalog
    ${includeInactive ? '' : 'WHERE is_active = 1'}
    ORDER BY created_at DESC, name ASC
  `).all() as SqliteRow[];

  return rows.map(mapCatalog);
}

export function createSqliteFeeCatalogItem(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const actor = text(params.actorUserId, 'Actor user ID', 256);
  const name = text(params.name, 'Fee name');
  const feeAmount = amount(params.amount);
  const feeType = text(params.feeType, 'Fee type');
  const category = text(params.category, 'Fee category');
  const description = params.description == null ? '' : String(params.description).trim();
  if (description.length > 5000) throw new Error('Description cannot exceed 5000 characters.');
  const feeCode = params.feeCode == null || !String(params.feeCode).trim()
    ? null
    : text(params.feeCode, 'Fee code', 64).toUpperCase();
  const id = crypto.randomUUID();
  const timestamp = now();

  if (!['ONE_TIME', 'PER_SESSION'].includes(feeType)) {
    throw new Error('Invalid fee type.');
  }
  if (!['COMPULSORY', 'OPTIONAL'].includes(category)) {
    throw new Error('Invalid fee category.');
  }
  if (feeCode && !/^[A-Z0-9_]+$/.test(feeCode)) {
    throw new Error('Fee code must contain only uppercase letters, numbers and underscores.');
  }

  try {
    return transaction(database, () => {
      database.prepare(`
        INSERT INTO fee_catalog
          (id, name, amount, fee_type, category, is_active, description, fee_code, charge_mode, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
      `).run(id, name, feeAmount, feeType, category, description, feeCode, params.chargeMode ?? null, timestamp, timestamp);

      audit(database, actor, 'FEE_CATALOG_CREATED', 'FEE_CATALOG', id, {
        name, amount: feeAmount, feeType, category, feeCode,
      }, params.ipAddress ?? null);

      return mapCatalog(database.prepare(
        'SELECT * FROM fee_catalog WHERE id = ?'
      ).get(id) as SqliteRow);
    });
  } catch (error) {
    duplicateError(error);
  }
}

export function updateSqliteFeeCatalogItem(
  database: DatabaseSync,
  actorUserId: string,
  itemId: string,
  updates: Record<string, any>,
  ipAddress: string | null = null
) {
  const actor = text(actorUserId, 'Actor user ID', 256);
  const id = text(itemId, 'Fee item ID');
  const allowed = ['name', 'amount', 'feeType', 'category', 'isActive', 'description', 'chargeMode'];

  for (const key of Object.keys(updates)) {
    if (!allowed.includes(key)) throw new Error(`Unsupported fee catalogue field: ${key}`);
  }

  return transaction(database, () => {
    const existing = database.prepare(
      'SELECT * FROM fee_catalog WHERE id = ?'
    ).get(id) as SqliteRow | undefined;

    if (!existing) throw new Error('Fee catalogue item was not found.');
    if (existing.fee_code && 'chargeMode' in updates) throw new Error('Dedicated admission and document fee items must keep their designated workflow.');

    const next = {
      name: updates.name === undefined ? String(existing.name) : text(updates.name, 'Fee name'),
      amount: updates.amount === undefined ? Number(existing.amount) : amount(updates.amount),
      feeType: updates.feeType === undefined ? String(existing.fee_type) : text(updates.feeType, 'Fee type'),
      category: updates.category === undefined ? String(existing.category) : text(updates.category, 'Fee category'),
      isActive: updates.isActive === undefined ? Number(existing.is_active) === 1 : updates.isActive === true,
      description: updates.description === undefined ? String(existing.description ?? '') : String(updates.description).trim(),
    };

    if (!['ONE_TIME', 'PER_SESSION'].includes(next.feeType)) throw new Error('Invalid fee type.');
    if (!['COMPULSORY', 'OPTIONAL'].includes(next.category)) throw new Error('Invalid fee category.');
    if (next.description.length > 5000) throw new Error('Description cannot exceed 5000 characters.');
    const chargeMode = 'chargeMode' in updates ? updates.chargeMode : (existing.charge_mode ?? null);
    if (chargeMode !== null && !['ACADEMIC', 'ON_REQUEST'].includes(chargeMode)) throw new Error('Invalid fee charging mode.');

    database.prepare(`
      UPDATE fee_catalog
      SET name = ?, amount = ?, fee_type = ?, category = ?,
          is_active = ?, description = ?, charge_mode = ?, updated_at = ?
      WHERE id = ?
    `).run(
      next.name, next.amount, next.feeType, next.category,
      next.isActive ? 1 : 0, next.description, chargeMode, now(), id
    );

    audit(database, actor, 'FEE_CATALOG_UPDATED', 'FEE_CATALOG', id, {
      before: mapCatalog(existing),
      after: next,
    }, ipAddress);

    return mapCatalog(database.prepare(
      'SELECT * FROM fee_catalog WHERE id = ?'
    ).get(id) as SqliteRow);
  });
}

export function designateSqliteFeeCatalogItem(
  database: DatabaseSync,
  actorUserId: string,
  itemId: string,
  feeCodeInput: unknown,
  ipAddress: string | null = null
) {
  const actor = text(actorUserId, 'Actor user ID', 256);
  const id = text(itemId, 'Fee item ID');
  const feeCode = text(feeCodeInput, 'Fee code', 64).toUpperCase();

  if (![
    'TRANSCRIPT_PROCESSING_FEE',
    'FINAL_GRADUATION_CERTIFICATE_FEE',
    'ACCEPTANCE_FEE',
    'APPLICATION_FEE_BASIC',
    'APPLICATION_FEE_ND',
    'APPLICATION_FEE_HND',
  ].includes(feeCode)) {
    throw new Error('Unsupported designated fee code.');
  }

  try {
    return transaction(database, () => {
      const item = database.prepare(
        'SELECT * FROM fee_catalog WHERE id = ?'
      ).get(id) as SqliteRow | undefined;

      if (!item) throw new Error('Fee catalogue item was not found.');
      if (item.fee_code) throw new Error('This fee item already has a designated fee code.');

      database.prepare(
        'UPDATE fee_catalog SET fee_code = ?, updated_at = ? WHERE id = ?'
      ).run(feeCode, now(), id);

      audit(database, actor, 'FEE_CATALOG_DESIGNATED', 'FEE_CATALOG', id, {
        feeCode,
      }, ipAddress);

      return mapCatalog(database.prepare(
        'SELECT * FROM fee_catalog WHERE id = ?'
      ).get(id) as SqliteRow);
    });
  } catch (error) {
    duplicateError(error);
  }
}

export function deactivateSqliteFeeCatalogItem(
  database: DatabaseSync,
  itemId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  const id = text(itemId, 'Fee item ID');
  const actor = text(actorUserId, 'Actor user ID', 256);

  return transaction(database, () => {
    const item = database.prepare(
      'SELECT * FROM fee_catalog WHERE id = ?'
    ).get(id) as SqliteRow | undefined;

    if (!item) throw new Error('Fee catalogue item was not found.');

    database.prepare(
      'UPDATE fee_catalog SET is_active = 0, updated_at = ? WHERE id = ?'
    ).run(now(), id);

    audit(database, actor, 'FEE_CATALOG_DEACTIVATED', 'FEE_CATALOG', id, {
      reason: 'SQLite catalogue deletion is deactivation-only while student obligation references are outside this implementation scope.',
    }, ipAddress);

    return { id, deleted: false, deactivated: true };
  });
}

// ==================== PROGRAMME FEE SCHEDULES ====================

function mapScheduleSummary(row: SqliteRow) {
  return {
    id: String(row.id),
    programmeId: String(row.programme_id),
    session: String(row.session),
    level: String(row.level),
    status: String(row.status),
    isActive: Number(row.is_active) === 1,
    createdAt: String(row.created_at),
    publishedAt: row.published_at == null ? null : String(row.published_at),
    createdBy: String(row.created_by),
    itemCount: Number(row.item_count ?? 0),
    totalAmount: Number(row.total_amount ?? 0),
  };
}

function mapScheduleItem(row: SqliteRow) {
  const base = Number(row.base_amount_snapshot);
  const override = row.amount_override == null ? null : Number(row.amount_override);
  return {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    feeCatalogItemId: String(row.fee_catalog_item_id),
    baseAmountSnapshot: base,
    amountOverride: override,
    effectiveAmount: override ?? base,
    feeNameSnapshot: String(row.fee_name_snapshot),
    feeCategorySnapshot: String(row.fee_category_snapshot),
    feeTypeSnapshot: String(row.fee_type_snapshot),
    allocationPriority: Number(row.allocation_priority),
  };
}

function scheduleById(database: DatabaseSync, id: string): SqliteRow {
  const row = database.prepare(`
    SELECT s.*,
      COUNT(i.id) AS item_count,
      COALESCE(SUM(COALESCE(i.amount_override, i.base_amount_snapshot)), 0) AS total_amount
    FROM program_fee_schedule s
    LEFT JOIN program_fee_schedule_items i ON i.schedule_id = s.id
    WHERE s.id = ?
    GROUP BY s.id
  `).get(id) as SqliteRow | undefined;

  if (!row) throw new Error('Fee schedule was not found.');
  return row;
}

function requireDraftSchedule(database: DatabaseSync, id: string): SqliteRow {
  const schedule = database.prepare(
    'SELECT * FROM program_fee_schedule WHERE id = ?'
  ).get(id) as SqliteRow | undefined;

  if (!schedule) throw new Error('Fee schedule was not found.');
  if (schedule.status !== 'DRAFT') {
    throw new Error('Published schedules cannot be edited. Unpublish the schedule first.');
  }
  return schedule;
}

function priority(value: unknown): number {
  if (value === undefined || value === null) return 100;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2147483647) {
    throw new Error('Allocation priority must be a non-negative integer.');
  }
  return value;
}

function scheduleConflict(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/unique constraint failed/i.test(message)) {
    const conflict = new Error(
      'An active fee schedule already exists for this programme, session and level.'
    ) as Error & { statusCode?: number };
    conflict.statusCode = 409;
    throw conflict;
  }
  throw error;
}

export function listSqliteProgramFeeSchedules(
  database: DatabaseSync,
  includeInactive = false
) {
  const rows = database.prepare(`
    SELECT s.*,
      COUNT(i.id) AS item_count,
      COALESCE(SUM(COALESCE(i.amount_override, i.base_amount_snapshot)), 0) AS total_amount
    FROM program_fee_schedule s
    LEFT JOIN program_fee_schedule_items i ON i.schedule_id = s.id
    ${includeInactive ? '' : 'WHERE s.is_active = 1'}
    GROUP BY s.id
    ORDER BY s.created_at DESC
  `).all() as SqliteRow[];

  return rows.map(mapScheduleSummary);
}

export function getSqliteProgramFeeSchedule(
  database: DatabaseSync,
  scheduleId: string
) {
  const id = text(scheduleId, 'Schedule ID');
  const summary = mapScheduleSummary(scheduleById(database, id));

  const items = database.prepare(`
    SELECT * FROM program_fee_schedule_items
    WHERE schedule_id = ?
    ORDER BY
      CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END,
      allocation_priority ASC,
      fee_name_snapshot ASC
  `).all(id) as SqliteRow[];

  return { ...summary, items: items.map(mapScheduleItem) };
}

export function createSqliteProgramFeeSchedule(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const id = crypto.randomUUID();
  const programmeId = text(params.programmeId, 'Programme ID');
  const session = text(params.session, 'Session');
  const level = text(params.level, 'Level');
  const actor = text(params.actorUserId ?? params.createdBy, 'Actor user ID', 256);
  const timestamp = now();

  try {
    return transaction(database, () => {
      database.prepare(`
        INSERT INTO program_fee_schedule
          (id, programme_id, session, level, status, is_active, created_at, published_at, created_by)
        VALUES (?, ?, ?, ?, 'DRAFT', 1, ?, NULL, ?)
      `).run(id, programmeId, session, level, timestamp, actor);

      audit(database, actor, 'FEE_SCHEDULE_CREATED', 'PROGRAM_FEE_SCHEDULE', id, {
        programmeId, session, level,
      }, params.ipAddress ?? null);

      return mapScheduleSummary(scheduleById(database, id));
    });
  } catch (error) {
    scheduleConflict(error);
  }
}

export function addSqliteFeeScheduleItem(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const scheduleId = text(params.scheduleId, 'Schedule ID');
  const catalogId = text(params.feeCatalogItemId, 'Fee catalogue item ID');
  const actor = text(params.actorUserId, 'Actor user ID', 256);
  const itemId = crypto.randomUUID();
  const allocationPriority = priority(params.allocationPriority);

  return transaction(database, () => {
    requireDraftSchedule(database, scheduleId);

    const catalog = database.prepare(
      'SELECT * FROM fee_catalog WHERE id = ? AND is_active = 1'
    ).get(catalogId) as SqliteRow | undefined;

    if (!catalog) throw new Error('An active fee catalogue item was not found.');

    const override = params.amountOverride == null
      ? null
      : amount(params.amountOverride);

    database.prepare(`
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, base_amount_snapshot,
        amount_override, fee_name_snapshot, fee_category_snapshot,
        fee_type_snapshot, allocation_priority
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      itemId, scheduleId, catalogId, Number(catalog.amount), override,
      String(catalog.name), String(catalog.category),
      String(catalog.fee_type), allocationPriority
    );

    audit(database, actor, 'FEE_SCHEDULE_ITEM_ADDED',
      'PROGRAM_FEE_SCHEDULE', scheduleId, {
        itemId, feeCatalogItemId: catalogId, amountOverride: override,
        allocationPriority,
      }, params.ipAddress ?? null);

    return {
      id: itemId,
      effectiveAmount: override ?? Number(catalog.amount),
    };
  });
}

export function updateSqliteFeeScheduleItem(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const scheduleId = text(params.scheduleId, 'Schedule ID');
  const itemId = text(params.itemId, 'Schedule item ID');
  const actor = text(params.actorUserId, 'Actor user ID', 256);

  return transaction(database, () => {
    requireDraftSchedule(database, scheduleId);

    const item = database.prepare(`
      SELECT * FROM program_fee_schedule_items
      WHERE id = ? AND schedule_id = ?
    `).get(itemId, scheduleId) as SqliteRow | undefined;

    if (!item) throw new Error('Fee schedule item was not found.');

    const override: number | null = params.amountOverride === undefined
      ? (item.amount_override == null ? null : Number(item.amount_override))
      : params.amountOverride === null
        ? null
        : amount(params.amountOverride);

    const allocationPriority = params.allocationPriority === undefined
      ? Number(item.allocation_priority)
      : priority(params.allocationPriority);

    database.prepare(`
      UPDATE program_fee_schedule_items
      SET amount_override = ?, allocation_priority = ?
      WHERE id = ? AND schedule_id = ?
    `).run(override, allocationPriority, itemId, scheduleId);

    audit(database, actor, 'FEE_SCHEDULE_ITEM_UPDATED',
      'PROGRAM_FEE_SCHEDULE', scheduleId, {
        itemId,
        previousAmountOverride: item.amount_override,
        amountOverride: override,
        previousAllocationPriority: item.allocation_priority,
        allocationPriority,
      }, params.ipAddress ?? null);

    return {
      id: itemId,
      effectiveAmount: override ?? Number(item.base_amount_snapshot),
    };
  });
}

export function removeSqliteFeeScheduleItem(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const scheduleId = text(params.scheduleId, 'Schedule ID');
  const itemId = text(params.itemId, 'Schedule item ID');
  const actor = text(params.actorUserId, 'Actor user ID', 256);

  return transaction(database, () => {
    requireDraftSchedule(database, scheduleId);

    const item = database.prepare(`
      SELECT * FROM program_fee_schedule_items
      WHERE id = ? AND schedule_id = ?
    `).get(itemId, scheduleId) as SqliteRow | undefined;

    if (!item) throw new Error('Fee schedule item was not found.');

    database.prepare(
      'DELETE FROM program_fee_schedule_items WHERE id = ? AND schedule_id = ?'
    ).run(itemId, scheduleId);

    audit(database, actor, 'FEE_SCHEDULE_ITEM_REMOVED',
      'PROGRAM_FEE_SCHEDULE', scheduleId, {
        itemId,
        feeCatalogItemId: item.fee_catalog_item_id,
        feeNameSnapshot: item.fee_name_snapshot,
      }, params.ipAddress ?? null);

    return { id: itemId, removed: true };
  });
}

export function cloneSqliteProgramFeeSchedule(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const sourceId = text(params.sourceScheduleId ?? params.scheduleId, 'Source schedule ID');
  const actor = text(params.actorUserId, 'Actor user ID', 256);
  const newId = crypto.randomUUID();
  const timestamp = now();

  return transaction(database, () => {
    const source = database.prepare(
      'SELECT * FROM program_fee_schedule WHERE id = ?'
    ).get(sourceId) as SqliteRow | undefined;

    if (!source) throw new Error('Source fee schedule was not found.');

    const programmeId = text(params.programmeId ?? source.programme_id, 'Programme ID');
    const session = text(params.session ?? source.session, 'Session');
    const level = text(params.level ?? source.level, 'Level');

    database.prepare(`
      INSERT INTO program_fee_schedule
        (id, programme_id, session, level, status, is_active, created_at, published_at, created_by)
      VALUES (?, ?, ?, ?, 'DRAFT', 0, ?, NULL, ?)
    `).run(newId, programmeId, session, level, timestamp, actor);

    database.prepare(`
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, base_amount_snapshot,
        amount_override, fee_name_snapshot, fee_category_snapshot,
        fee_type_snapshot, allocation_priority
      )
      SELECT lower(hex(randomblob(16))), ?, fee_catalog_item_id,
        base_amount_snapshot, amount_override, fee_name_snapshot,
        fee_category_snapshot, fee_type_snapshot, allocation_priority
      FROM program_fee_schedule_items
      WHERE schedule_id = ?
    `).run(newId, sourceId);

    audit(database, actor, 'FEE_SCHEDULE_CLONED',
      'PROGRAM_FEE_SCHEDULE', newId, {
        sourceScheduleId: sourceId,
        programmeId, session, level,
      }, params.ipAddress ?? null);

    return { id: newId, isActive: false };
  });
}

export function publishSqliteProgramFeeSchedule(
  database: DatabaseSync,
  scheduleId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  const id = text(scheduleId, 'Schedule ID');
  const actor = text(actorUserId, 'Actor user ID', 256);

  return transaction(database, () => {
    const schedule = requireDraftSchedule(database, id);
    if (Number(schedule.is_active) !== 1) {
      throw new Error('Inactive schedules cannot be published.');
    }

    const count = Number(database.prepare(
      'SELECT COUNT(*) AS count FROM program_fee_schedule_items WHERE schedule_id = ?'
    ).get(id)?.count ?? 0);

    if (count < 1) throw new Error('A fee schedule must contain at least one item before publication.');

    const timestamp = now();
    database.prepare(
      "UPDATE program_fee_schedule SET status = 'PUBLISHED', published_at = ? WHERE id = ?"
    ).run(timestamp, id);

    audit(database, actor, 'FEE_SCHEDULE_PUBLISHED',
      'PROGRAM_FEE_SCHEDULE', id, {}, ipAddress);

    return mapScheduleSummary(scheduleById(database, id));
  });
}

export function unpublishSqliteProgramFeeSchedule(
  database: DatabaseSync,
  scheduleId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  const id = text(scheduleId, 'Schedule ID');
  const actor = text(actorUserId, 'Actor user ID', 256);

  return transaction(database, () => {
    const schedule = database.prepare(
      'SELECT * FROM program_fee_schedule WHERE id = ?'
    ).get(id) as SqliteRow | undefined;

    if (!schedule) throw new Error('Fee schedule was not found.');
    if (schedule.status !== 'PUBLISHED') throw new Error('Only published schedules can be unpublished.');

    database.prepare(
      "UPDATE program_fee_schedule SET status = 'DRAFT', published_at = NULL WHERE id = ?"
    ).run(id);

    audit(database, actor, 'FEE_SCHEDULE_UNPUBLISHED',
      'PROGRAM_FEE_SCHEDULE', id, {}, ipAddress);

    return mapScheduleSummary(scheduleById(database, id));
  });
}

export function setSqliteFeeScheduleActive(
  database: DatabaseSync,
  scheduleId: string,
  active: boolean,
  actorUserId: string,
  ipAddress: string | null = null
) {
  const id = text(scheduleId, 'Schedule ID');
  const actor = text(actorUserId, 'Actor user ID', 256);

  if (typeof active !== 'boolean') throw new Error('Active status must be boolean.');

  try {
    return transaction(database, () => {
      const schedule = database.prepare(
        'SELECT * FROM program_fee_schedule WHERE id = ?'
      ).get(id) as SqliteRow | undefined;

      if (!schedule) throw new Error('Fee schedule was not found.');
      if ((Number(schedule.is_active) === 1) === active) {
        throw new Error('Fee schedule already has the requested active status.');
      }
      if (active && schedule.status !== 'DRAFT') {
        throw new Error('Only draft schedules can be activated.');
      }

      if (active) {
        database.prepare(
          'UPDATE program_fee_schedule SET is_active = 1 WHERE id = ?'
        ).run(id);
      } else {
        database.prepare(`
          UPDATE program_fee_schedule
          SET is_active = 0, status = 'DRAFT', published_at = NULL
          WHERE id = ?
        `).run(id);
      }

      audit(database, actor,
        active ? 'FEE_SCHEDULE_ACTIVATED' : 'FEE_SCHEDULE_DEACTIVATED',
        'PROGRAM_FEE_SCHEDULE', id, {}, ipAddress);

      return mapScheduleSummary(scheduleById(database, id));
    });
  } catch (error) {
    scheduleConflict(error);
  }
}
