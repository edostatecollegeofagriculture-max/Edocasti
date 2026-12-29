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
  if (result.length > max) {
    throw new Error(`${field} cannot exceed ${max} characters.`);
  }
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
    const conflict = new Error(
      'A fee item with this fee code already exists.'
    ) as Error & { statusCode?: number };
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
    SELECT *
    FROM fee_catalog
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
  const description = params.description == null
    ? ''
    : String(params.description).trim();

  if (description.length > 5000) {
    throw new Error('Description cannot exceed 5000 characters.');
  }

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
    throw new Error(
      'Fee code must contain only uppercase letters, numbers and underscores.'
    );
  }

  try {
    return transaction(database, () => {
      database.prepare(`
        INSERT INTO fee_catalog
          (id, name, amount, fee_type, category, is_active, description,
           fee_code, charge_mode, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
      `).run(
        id,
        name,
        feeAmount,
        feeType,
        category,
        description,
        feeCode,
        params.chargeMode ?? null,
        timestamp,
        timestamp
      );

      audit(database, actor, 'FEE_CATALOG_CREATED', 'FEE_CATALOG', id, {
        name,
        amount: feeAmount,
        feeType,
        category,
        feeCode,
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
  const allowed = [
    'name',
    'amount',
    'feeType',
    'category',
    'isActive',
    'description',
    'chargeMode',
    'feeCode',
    'scope',
  ];

  for (const key of Object.keys(updates)) {
    if (!allowed.includes(key)) {
      throw new Error(`Unsupported fee catalogue field: ${key}`);
    }
  }

  return transaction(database, () => {
    const existing = database.prepare(
      'SELECT * FROM fee_catalog WHERE id = ?'
    ).get(id) as SqliteRow | undefined;

    if (!existing) {
      throw new Error('Fee catalogue item was not found.');
    }
    // System Fee Item designations are permanent; charging mode remains editable.
    if (existing.fee_code && 'feeCode' in updates) {
      const requestedFeeCode = updates.feeCode == null
        ? null
        : String(updates.feeCode).trim();

      if (requestedFeeCode !== String(existing.fee_code)) {
        throw new Error(
          'A system Fee Item designation cannot be changed or removed.'
        );
      }
    }

    const next = {
      name: updates.name === undefined
        ? String(existing.name)
        : text(updates.name, 'Fee name'),
      amount: updates.amount === undefined
        ? Number(existing.amount)
        : amount(updates.amount),
      feeType: updates.feeType === undefined
        ? String(existing.fee_type)
        : text(updates.feeType, 'Fee type'),
      category: updates.category === undefined
        ? String(existing.category)
        : text(updates.category, 'Fee category'),
      isActive: updates.isActive === undefined
        ? Number(existing.is_active) === 1
        : updates.isActive === true,
      description: updates.description === undefined
        ? String(existing.description ?? '')
        : String(updates.description).trim(),
      feeCode: updates.feeCode === undefined ? (existing.fee_code ?? null) : updates.feeCode,
    };

    if (!['ONE_TIME', 'PER_SESSION'].includes(next.feeType)) {
      throw new Error('Invalid fee type.');
    }
    if (!['COMPULSORY', 'OPTIONAL'].includes(next.category)) {
      throw new Error('Invalid fee category.');
    }
    if (next.description.length > 5000) {
      throw new Error('Description cannot exceed 5000 characters.');
    }

    if (next.feeCode) {
      const duplicate = database.prepare(
        'SELECT id FROM fee_catalog WHERE fee_code = ? AND id <> ?'
      ).get(next.feeCode, id) as SqliteRow | undefined;
      if (duplicate) {
        throw new Error('This designation is already assigned to another Fee Item.');
      }
    }

    const chargeMode = 'chargeMode' in updates
      ? updates.chargeMode
      : (existing.charge_mode ?? null);

    if (
      chargeMode !== null &&
      !['ACADEMIC', 'ON_REQUEST'].includes(chargeMode)
    ) {
      throw new Error('Invalid fee charging mode.');
    }


    const requestedScope = updates.scope;
    if (chargeMode === 'ACADEMIC') {
      if (!requestedScope || !['GENERAL', 'PROGRAMME', 'PROGRAMME_LEVEL'].includes(requestedScope.type)) {
        throw new Error('Choose a valid academic Fee Item scope.');
      }
      if (requestedScope.type !== 'GENERAL') {
        requestedScope.programmeId = text(requestedScope.programmeId, 'Programme ID', 256);
      }
      if (requestedScope.type === 'PROGRAMME_LEVEL') {
        requestedScope.level = text(requestedScope.level, 'Programme level', 100);
      }
    }
    database.prepare(`
      UPDATE fee_catalog
      SET name = ?, amount = ?, fee_type = ?, category = ?,
          is_active = ?, description = ?, fee_code = ?, charge_mode = ?, updated_at = ?
      WHERE id = ?
    `).run(
      next.name,
      next.amount,
      next.feeType,
      next.category,
      next.isActive ? 1 : 0,
      next.description,
      next.feeCode,
      chargeMode,
      now(),
      id
    );

    // Synchronize this Fee Item across currently published, active schedules.
    // Existing student obligations and payment records are deliberately untouched.
    const publishedSchedules = database.prepare(`
      SELECT id, programme_id, session, level
      FROM program_fee_schedule
      WHERE status = 'PUBLISHED' AND is_active = 1
    `).all() as SqliteRow[];
    for (const schedule of publishedSchedules) {
      const existingScheduleItem = database.prepare(`
        SELECT id, amount_override, allocation_priority,
               fee_name_snapshot, fee_category_snapshot, fee_type_snapshot
        FROM program_fee_schedule_items
        WHERE schedule_id = $scheduleId AND fee_catalog_item_id = $feeCatalogItemId
      `).get({
        '$scheduleId': String(schedule.id),
        '$feeCatalogItemId': id,
      }) as SqliteRow | undefined;
      const matchesScope =
        next.isActive &&
        chargeMode === 'ACADEMIC' &&
        (
          requestedScope.type === 'GENERAL' ||
          (
            requestedScope.programmeId === String(schedule.programme_id) &&
            (
              requestedScope.type === 'PROGRAMME' ||
              (
                requestedScope.type === 'PROGRAMME_LEVEL' &&
                requestedScope.level === String(schedule.level)
              )
            )
          )
        );
      if (matchesScope && existingScheduleItem) {
        database.prepare(`
          UPDATE program_fee_schedule_items
          SET base_amount_snapshot = $baseAmount, fee_name_snapshot = $feeName, fee_category_snapshot = $feeCategory, fee_type_snapshot = $feeType WHERE id = $itemId AND schedule_id = $scheduleId
        `).run({
          '$baseAmount': next.amount,
          '$feeName': next.name,
          '$feeCategory': next.category,
          '$feeType': next.feeType,
          '$itemId': String(existingScheduleItem.id),
          '$scheduleId': String(schedule.id),
        });
        audit(database, actor, 'FEE_SCHEDULE_ITEM_UPDATED',
          'PROGRAM_FEE_SCHEDULE', String(schedule.id), {
            itemId: existingScheduleItem.id,
            feeCatalogItemId: id,
            reason: 'FEE_CATALOG_SCOPE_SYNC',
            preservedAmountOverride: existingScheduleItem.amount_override,
            preservedAllocationPriority: existingScheduleItem.allocation_priority,
            updatedBaseAmount: next.amount,
            feeNameSnapshot: next.name,
          }, ipAddress);
      } else if (matchesScope && !existingScheduleItem) {
        const scheduleItemId = crypto.randomUUID();
        database.prepare(`
          INSERT INTO program_fee_schedule_items (
            id, schedule_id, fee_catalog_item_id, base_amount_snapshot,
            amount_override, fee_name_snapshot, fee_category_snapshot,
            fee_type_snapshot, allocation_priority
          ) VALUES ($itemId, $scheduleId, $feeCatalogItemId, $baseAmount, NULL, $feeName, $feeCategory, $feeType, 100)
        `).run({
          '$itemId': scheduleItemId,
          '$scheduleId': String(schedule.id),
          '$feeCatalogItemId': id,
          '$baseAmount': next.amount,
          '$feeName': next.name,
          '$feeCategory': next.category,
          '$feeType': next.feeType,
        });
        audit(database, actor, 'FEE_SCHEDULE_ITEM_ADDED',
          'PROGRAM_FEE_SCHEDULE', String(schedule.id), {
            itemId: scheduleItemId,
            feeCatalogItemId: id,
            reason: 'FEE_CATALOG_SCOPE_SYNC',
            amountOverride: null,
            allocationPriority: 100,
          }, ipAddress);
      } else if (!matchesScope && existingScheduleItem) {
        database.prepare(`
          DELETE FROM program_fee_schedule_items
          WHERE id = $itemId AND schedule_id = $scheduleId
        `).run({
          '$itemId': String(existingScheduleItem.id),
          '$scheduleId': String(schedule.id),
        });
        audit(database, actor, 'FEE_SCHEDULE_ITEM_REMOVED',
          'PROGRAM_FEE_SCHEDULE', String(schedule.id), {
            itemId: existingScheduleItem.id,
            feeCatalogItemId: id,
            feeNameSnapshot: existingScheduleItem.fee_name_snapshot,
            reason: 'FEE_CATALOG_SCOPE_SYNC',
          }, ipAddress);
      }
    }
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

  const builtInFeeCodes = [
    'TRANSCRIPT_PROCESSING_FEE',
    'FINAL_GRADUATION_CERTIFICATE_FEE',
  ];

  if (!builtInFeeCodes.includes(feeCode)) {
    const customDesignation = database.prepare(`
      SELECT code
      FROM fee_designation_registry
      WHERE code = ?
        AND is_active = 1
        AND is_system = 0
        AND workflow_type IS NULL
    `).get(feeCode);

    if (!customDesignation) {
      throw new Error('Unsupported or inactive designated fee code.');
    }
  }

  try {
    return transaction(database, () => {
      const item = database.prepare(
        'SELECT * FROM fee_catalog WHERE id = ?'
      ).get(id) as SqliteRow | undefined;

      if (!item) {
        throw new Error('Fee catalogue item was not found.');
      }
      if (item.fee_code) {
        throw new Error('This fee item already has a designated fee code.');
      }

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

export function deleteSqliteFeeCatalogItem(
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

    if (!item) {
      const error = new Error(
        'Fee catalogue item was not found.'
      ) as Error & { statusCode?: number };
      error.statusCode = 404;
      throw error;
    }

    // Historical schedule references are detached by ON DELETE SET NULL.
    // Their saved names and amounts remain unchanged.
    audit(
      database,
      actor,
      'FEE_CATALOG_ITEM_PERMANENTLY_DELETED',
      'FEE_CATALOG',
      id,
      {
        before: { ...item },
        reason: 'Permanent deletion requested by Super Admin; historical snapshots are retained.',
      },
      ipAddress
    );

    database.prepare(
      'DELETE FROM fee_catalog WHERE id = ?'
    ).run(id);

    return { id, deleted: true, permanentlyDeleted: true };
  });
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

    if (!item) {
      throw new Error('Fee catalogue item was not found.');
    }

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
    publishedAt: row.published_at == null
      ? null
      : String(row.published_at),
    createdBy: String(row.created_by),
    itemCount: Number(row.item_count ?? 0),
    totalAmount: Number(row.total_amount ?? 0),
  };
}

function mapScheduleItem(row: SqliteRow) {
  const base = Number(row.base_amount_snapshot);
  const override = row.amount_override == null
    ? null
    : Number(row.amount_override);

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
      COALESCE(
        SUM(COALESCE(i.amount_override, i.base_amount_snapshot)), 0
      ) AS total_amount
    FROM program_fee_schedule s
    LEFT JOIN program_fee_schedule_items i ON i.schedule_id = s.id
    WHERE s.id = ?
    GROUP BY s.id
  `).get(id) as SqliteRow | undefined;

  if (!row) {
    throw new Error('Fee schedule was not found.');
  }
  return row;
}

function requireDraftSchedule(
  database: DatabaseSync,
  id: string
): SqliteRow {
  const schedule = database.prepare(
    'SELECT * FROM program_fee_schedule WHERE id = ?'
  ).get(id) as SqliteRow | undefined;

  if (!schedule) {
    throw new Error('Fee schedule was not found.');
  }
  if (schedule.status !== 'DRAFT') {
    throw new Error(
      'Published schedules cannot be edited. Unpublish the schedule first.'
    );
  }
  return schedule;
}

function priority(value: unknown): number {
  if (value === undefined || value === null) return 100;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 2147483647
  ) {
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
      COALESCE(
        SUM(COALESCE(i.amount_override, i.base_amount_snapshot)), 0
      ) AS total_amount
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
    SELECT *
    FROM program_fee_schedule_items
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
  const actor = text(
    params.actorUserId ?? params.createdBy,
    'Actor user ID',
    256
  );
  const timestamp = now();

  try {
    return transaction(database, () => {
      database.prepare(`
        INSERT INTO program_fee_schedule
          (id, programme_id, session, level, status, is_active,
           created_at, published_at, created_by)
        VALUES (?, ?, ?, ?, 'DRAFT', 1, ?, NULL, ?)
      `).run(
        id,
        programmeId,
        session,
        level,
        timestamp,
        actor
      );

      audit(database, actor, 'FEE_SCHEDULE_CREATED',
        'PROGRAM_FEE_SCHEDULE', id, {
          programmeId,
          session,
          level,
        }, params.ipAddress ?? null);

      return mapScheduleSummary(scheduleById(database, id));
    });
  } catch (error) {
    scheduleConflict(error);
  }
}

export function updateSqliteProgramFeeSchedule(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const id = text(params.scheduleId, 'Schedule ID');
  const programmeId = text(params.programmeId, 'Programme ID');
  const session = text(params.session, 'Session');
  const level = text(params.level, 'Level');
  const actor = text(params.actorUserId, 'Actor user ID', 256);
  const ipAddress = params.ipAddress ?? null;

  try {
    return transaction(database, () => {
      const current = database.prepare(
        'SELECT * FROM program_fee_schedule WHERE id = ?'
      ).get(id) as SqliteRow | undefined;

      if (!current) {
        throw new Error('Fee schedule was not found.');
      }

      if (current.status !== 'DRAFT') {
        throw new Error('Only draft schedules can be edited.');
      }

      database.prepare(`
        UPDATE program_fee_schedule
        SET programme_id = ?, session = ?, level = ?
        WHERE id = ? AND status = 'DRAFT'
      `).run(programmeId, session, level, id);

      audit(database, actor, 'FEE_SCHEDULE_UPDATED',
        'PROGRAM_FEE_SCHEDULE', id, {
          previous: {
            programmeId: current.programme_id,
            session: current.session,
            level: current.level,
          },
          updated: { programmeId, session, level },
        }, ipAddress);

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

    if (!catalog) {
      throw new Error('An active fee catalogue item was not found.');
    }

    const override = null;

    database.prepare(`
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, base_amount_snapshot,
        amount_override, fee_name_snapshot, fee_category_snapshot,
        fee_type_snapshot, allocation_priority
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      itemId,
      scheduleId,
      catalogId,
      Number(catalog.amount),
      override,
      String(catalog.name),
      String(catalog.category),
      String(catalog.fee_type),
      allocationPriority
    );

    audit(database, actor, 'FEE_SCHEDULE_ITEM_ADDED',
      'PROGRAM_FEE_SCHEDULE', scheduleId, {
        itemId,
        feeCatalogItemId: catalogId,
        amountOverride: override,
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
      SELECT *
      FROM program_fee_schedule_items
      WHERE id = ? AND schedule_id = ?
    `).get(itemId, scheduleId) as SqliteRow | undefined;

    if (!item) {
      throw new Error('Fee schedule item was not found.');
    }

    const allocationPriority = params.allocationPriority === undefined
      ? Number(item.allocation_priority)
      : priority(params.allocationPriority);

    database.prepare(`
      UPDATE program_fee_schedule_items
      SET allocation_priority = ?
      WHERE id = ? AND schedule_id = ?
    `).run(allocationPriority, itemId, scheduleId);

    audit(database, actor, 'FEE_SCHEDULE_ITEM_UPDATED',
      'PROGRAM_FEE_SCHEDULE', scheduleId, {
        itemId,
        previousAmountOverride: item.amount_override,
        previousAllocationPriority: item.allocation_priority,
        allocationPriority,
      }, params.ipAddress ?? null);

    return {
      id: itemId,
      effectiveAmount: item.amount_override == null
        ? Number(item.base_amount_snapshot)
        : Number(item.amount_override),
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
      SELECT *
      FROM program_fee_schedule_items
      WHERE id = ? AND schedule_id = ?
    `).get(itemId, scheduleId) as SqliteRow | undefined;

    if (!item) {
      throw new Error('Fee schedule item was not found.');
    }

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

export function deleteSqliteFeeSchedule(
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

    if (!schedule) {
      const error = new Error(
        'Fee schedule was not found.'
      ) as Error & { statusCode?: number };
      error.statusCode = 404;
      throw error;
    }

    const items = database.prepare(`
      SELECT *
      FROM program_fee_schedule_items
      WHERE schedule_id = ?
      ORDER BY fee_name_snapshot ASC, id ASC
    `).all(id) as SqliteRow[];

    audit(
      database,
      actor,
      'FEE_SCHEDULE_PERMANENTLY_DELETED',
      'PROGRAM_FEE_SCHEDULE',
      id,
      {
        before: { ...schedule },
        items: items.map((item) => ({ ...item })),
        reason: 'Permanent deletion requested by Super Admin; historical financial records and saved fee item snapshots are retained.'
      },
      ipAddress
    );

    database.prepare(
      'DELETE FROM program_fee_schedule WHERE id = ?'
    ).run(id);

    return {
      id,
      deleted: true,
      permanentlyDeleted: true,
      detachedScheduleItems: items.length
    };
  });
}

export function cloneSqliteProgramFeeSchedule(
  database: DatabaseSync,
  params: Record<string, any>
) {
  const sourceId = text(
    params.sourceScheduleId ?? params.scheduleId,
    'Source schedule ID'
  );
  const actor = text(params.actorUserId, 'Actor user ID', 256);
  const newId = crypto.randomUUID();
  const timestamp = now();

  return transaction(database, () => {
    const source = database.prepare(
      'SELECT * FROM program_fee_schedule WHERE id = ?'
    ).get(sourceId) as SqliteRow | undefined;

    if (!source) {
      throw new Error('Source fee schedule was not found.');
    }

    const programmeId = text(
      params.programmeId ?? source.programme_id,
      'Programme ID'
    );
    const session = text(params.session ?? source.session, 'Session');
    const level = text(params.level ?? source.level, 'Level');

    database.prepare(`
      INSERT INTO program_fee_schedule
        (id, programme_id, session, level, status, is_active,
         created_at, published_at, created_by)
      VALUES (?, ?, ?, ?, 'DRAFT', 0, ?, NULL, ?)
    `).run(
      newId,
      programmeId,
      session,
      level,
      timestamp,
      actor
    );

    database.prepare(`
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, base_amount_snapshot,
        amount_override, fee_name_snapshot, fee_category_snapshot,
        fee_type_snapshot, allocation_priority
      )
      SELECT lower(hex(randomblob(16))), ?, fee_catalog_item_id,
        base_amount_snapshot, NULL, fee_name_snapshot,
        fee_category_snapshot, fee_type_snapshot, allocation_priority
      FROM program_fee_schedule_items
      WHERE schedule_id = ?
    `).run(newId, sourceId);

    audit(database, actor, 'FEE_SCHEDULE_CLONED',
      'PROGRAM_FEE_SCHEDULE', newId, {
        sourceScheduleId: sourceId,
        programmeId,
        session,
        level,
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

    if (count < 1) {
      throw new Error(
        'A fee schedule must contain at least one item before publication.'
      );
    }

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

    if (!schedule) {
      throw new Error('Fee schedule was not found.');
    }
    if (schedule.status !== 'PUBLISHED') {
      throw new Error('Only published schedules can be unpublished.');
    }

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

  if (typeof active !== 'boolean') {
    throw new Error('Active status must be boolean.');
  }

  try {
    return transaction(database, () => {
      const schedule = database.prepare(
        'SELECT * FROM program_fee_schedule WHERE id = ?'
      ).get(id) as SqliteRow | undefined;

      if (!schedule) {
        throw new Error('Fee schedule was not found.');
      }
      if ((Number(schedule.is_active) === 1) === active) {
        throw new Error(
          'Fee schedule already has the requested active status.'
        );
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

// Fee designation registry ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Super Admin management operations.

function mapFeeDesignation(row: SqliteRow) {
  return {
    code: String(row.code),
    displayName: String(row.display_name),
    description: String(row.description ?? ''),
    workflowType: row.workflow_type == null
      ? null
      : String(row.workflow_type),
    isActive: Number(row.is_active) === 1,
    isSystem: Number(row.is_system) === 1,
    amount: row.amount == null ? null : Number(row.amount),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}


export function listSqliteStudentFeeObligations(
  database: DatabaseSync,
  studentId: string
) {
  const id = text(studentId, 'Student ID', 256);

  const rows = database.prepare(`
    SELECT
      o.id,
      o.student_id,
      o.programme_id,
      o.session,
      o.level,
      o.fee_catalog_item_id,
      fc.fee_code AS fee_code,
      o.fee_name_snapshot,
      o.fee_category_snapshot,
      o.fee_type_snapshot,
      o.allocation_priority_snapshot,
      o.amount_due,
      o.amount_paid,
      o.balance,
      o.status,
      o.due_date,
      o.source,
      o.generated_at
    FROM student_fee_obligations o
    LEFT JOIN fee_catalog fc
      ON fc.id = o.fee_catalog_item_id
    WHERE o.student_id = ?
    ORDER BY o.generated_at ASC, o.id ASC
  `).all(id) as SqliteRow[];

  return rows.map((row) => ({
    id: String(row.id),
    studentId: String(row.student_id),
    programmeId: String(row.programme_id),
    session: String(row.session),
    level: String(row.level),
    feeCatalogItemId: row.fee_catalog_item_id == null
      ? null
      : String(row.fee_catalog_item_id),
    feeCode: row.fee_code == null ? undefined : String(row.fee_code),
    feeNameSnapshot: String(row.fee_name_snapshot),
    feeCategorySnapshot: String(row.fee_category_snapshot),
    feeTypeSnapshot: String(row.fee_type_snapshot),
    allocationPrioritySnapshot: Number(row.allocation_priority_snapshot),
    amountDue: Number(row.amount_due),
    amountPaid: Number(row.amount_paid),
    balance: Number(row.balance),
    status: String(row.status),
    dueDate: row.due_date == null ? null : String(row.due_date),
    source: String(row.source),
    generatedAt: String(row.generated_at),
  }));
}
export function generateSqliteStudentFeeObligations(
  database: DatabaseSync,
  params: {
    studentId: string;
    programmeId: string;
    session: string;
    level: string;
    source: 'ADMISSION' | 'NEW_SESSION';
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  const studentId = text(params.studentId, 'Student ID', 256);
  const programmeId = text(params.programmeId, 'Programme ID', 256);
  const session = text(params.session, 'Academic session');
  const level = text(params.level, 'Level');
  const actor = text(params.actorUserId, 'Actor user ID', 256);
  const source = params.source;

  if (source !== 'ADMISSION' && source !== 'NEW_SESSION') {
    throw new Error('Invalid fee obligation generation source.');
  }

  return transaction(database, () => {
    const schedule = database.prepare(`
      SELECT id
      FROM program_fee_schedule
      WHERE programme_id = ?
        AND session = ?
        AND level = ?
        AND status = 'PUBLISHED'
        AND is_active = 1
      LIMIT 1
    `).get(programmeId, session, level) as SqliteRow | undefined;

    if (!schedule) {
      throw new Error(
        'No active published fee schedule exists for this programme, session and level.'
      );
    }

    const scheduleId = String(schedule.id);

    const items = database.prepare(`
      SELECT
        i.fee_catalog_item_id,
        i.fee_name_snapshot,
        i.fee_category_snapshot,
        i.fee_type_snapshot,
        i.allocation_priority,
        fc.amount,
        fc.is_active
      FROM program_fee_schedule_items i
      LEFT JOIN fee_catalog fc
        ON fc.id = i.fee_catalog_item_id
      WHERE i.schedule_id = ?
        AND (? = 'ADMISSION' OR i.fee_type_snapshot = 'PER_SESSION')
      ORDER BY i.allocation_priority ASC, i.fee_name_snapshot ASC
    `).all(scheduleId, source) as SqliteRow[];

    if (items.length === 0) {
      throw new Error(
        source === 'ADMISSION'
          ? 'The published schedule has no fee items.'
          : 'The published schedule has no per-session fee items for this session.'
      );
    }

    for (const item of items) {
      if (
        item.amount == null ||
        Number(item.is_active) !== 1 ||
        !Number.isFinite(Number(item.amount)) ||
        Number(item.amount) <= 0
      ) {
        throw new Error(
          `A scheduled Fee Item is missing, inactive or has an invalid amount: ${String(item.fee_name_snapshot)}.`
        );
      }
    }

    const insert = database.prepare(`
      INSERT INTO student_fee_obligations (
        id,
        student_id,
        programme_id,
        session,
        level,
        fee_catalog_item_id,
        fee_name_snapshot,
        fee_category_snapshot,
        fee_type_snapshot,
        allocation_priority_snapshot,
        amount_due,
        amount_paid,
        balance,
        status,
        due_date,
        source,
        generated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'UNPAID', NULL, ?, ?)
      ON CONFLICT DO NOTHING
    `);

    const obligationIds: string[] = [];
    let totalAmount = 0;

    for (const item of items) {
      const feeAmount = amount(Number(item.amount));
      const obligationId = crypto.randomUUID();

      const result = insert.run(
        obligationId,
        studentId,
        programmeId,
        session,
        level,
        String(item.fee_catalog_item_id),
        String(item.fee_name_snapshot),
        String(item.fee_category_snapshot),
        String(item.fee_type_snapshot),
        Number(item.allocation_priority),
        feeAmount,
        feeAmount,
        source,
        now()
      );

      if (Number(result.changes) > 0) {
        obligationIds.push(obligationId);
        totalAmount += feeAmount;
      }
    }

    const generatedCount = obligationIds.length;
    const skippedCount = items.length - generatedCount;

    if (generatedCount > 0) {
      audit(
        database,
        actor,
        'STUDENT_FEE_OBLIGATIONS_GENERATED',
        'STUDENT',
        studentId,
        {
          scheduleId,
          programmeId,
          session,
          level,
          source,
          generatedCount,
          skippedCount,
          totalAmount,
        },
        params.ipAddress ?? null
      );
    }

    return {
      studentId,
      scheduleId,
      session,
      source,
      generatedCount,
      skippedCount,
      totalAmount,
      obligationIds,
    };
  });
}


export function createSqliteStudentIdCardObligation(
  database: DatabaseSync,
  params: {
    studentId: string;
    programmeId: string;
    session: string;
    level: string;
    feeCatalogItemId: string;
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  const studentId = text(params.studentId, 'Student ID', 200);
  const programmeId = text(params.programmeId, 'Programme ID', 200);
  const session = text(params.session, 'Academic session', 200);
  const level = text(params.level, 'Student level', 200);
  const feeCatalogItemId = text(params.feeCatalogItemId, 'Fee Item ID', 200);
  const actor = text(params.actorUserId, 'Actor user ID', 256);

  return transaction(database, () => {
    const item = database.prepare(`
      SELECT
        i.fee_catalog_item_id,
        i.fee_name_snapshot,
        i.fee_category_snapshot,
        i.fee_type_snapshot,
        i.allocation_priority,
        COALESCE(i.amount_override, i.base_amount_snapshot) AS scheduled_amount,
        fc.fee_code,
        fc.charge_mode,
        fc.is_active
      FROM program_fee_schedule s
      INNER JOIN program_fee_schedule_items i
        ON i.schedule_id = s.id
      INNER JOIN fee_catalog fc
        ON fc.id = i.fee_catalog_item_id
      WHERE s.programme_id = ?
        AND s.session = ?
        AND s.level = ?
        AND s.status = 'PUBLISHED'
        AND s.is_active = 1
        AND i.fee_catalog_item_id = ?
      ORDER BY s.published_at DESC
      LIMIT 1
    `).get(
      programmeId,
      session,
      level,
      feeCatalogItemId
    ) as SqliteRow | undefined;

    if (!item) {
      throw new Error(
        'Student ID Card Fee is not assigned to an active published schedule for this student.'
      );
    }

    if (String(item.fee_code) !== 'STUDENT_ID_CARD') {
      throw new Error('The selected Fee Item is not the Student ID Card Fee.');
    }

    if (String(item.charge_mode) !== 'ACADEMIC' || Number(item.is_active) !== 1) {
      throw new Error('Student ID Card Fee must be active and configured for academic billing.');
    }

    if (String(item.fee_type_snapshot) !== 'ONE_TIME') {
      throw new Error('Student ID Card Fee must be configured as a one-time fee.');
    }

    const feeAmount = amount(Number(item.scheduled_amount));

    const existing = database.prepare(`
      SELECT id, programme_id, level, amount_due
      FROM student_fee_obligations
      WHERE student_id = ?
        AND fee_catalog_item_id = ?
        AND session = ?
      LIMIT 1
    `).get(
      studentId,
      feeCatalogItemId,
      session
    ) as SqliteRow | undefined;

    if (existing) {
      if (
        String(existing.programme_id) !== programmeId ||
        String(existing.level) !== level
      ) {
        throw new Error(
          'An ID Card Fee obligation already exists for this student and session under a different programme or level.'
        );
      }

      return {
        created: false,
        alreadyExists: true,
        obligationId: String(existing.id),
        amount: Number(existing.amount_due),
      };
    }

    const obligationId = crypto.randomUUID();

    database.prepare(`
      INSERT INTO student_fee_obligations (
        id,
        student_id,
        programme_id,
        session,
        level,
        fee_catalog_item_id,
        fee_name_snapshot,
        fee_category_snapshot,
        fee_type_snapshot,
        allocation_priority_snapshot,
        amount_due,
        amount_paid,
        balance,
        status,
        due_date,
        source,
        generated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'UNPAID', NULL, 'ADMISSION', ?)
    `).run(
      obligationId,
      studentId,
      programmeId,
      session,
      level,
      feeCatalogItemId,
      String(item.fee_name_snapshot),
      String(item.fee_category_snapshot),
      String(item.fee_type_snapshot),
      Number(item.allocation_priority),
      feeAmount,
      feeAmount,
      now()
    );

    audit(
      database,
      actor,
      'STUDENT_SINGLE_FEE_OBLIGATION_GENERATED',
      'STUDENT_FEE_OBLIGATION',
      obligationId,
      {
        studentId,
        feeCatalogItemId,
        feeCode: 'STUDENT_ID_CARD',
        feeName: String(item.fee_name_snapshot),
        amount: feeAmount,
        programmeId,
        session,
        level,
      },
      params.ipAddress ?? null
    );

    return {
      created: true,
      alreadyExists: false,
      obligationId,
      amount: feeAmount,
    };
  });
}

export function startSqliteAdmissionFeeActivation(
  database: DatabaseSync,
  params: {
    applicationId: string;
    studentId: string;
    programmeId: string;
    session: string;
    level: string;
    activatedBy: string;
    ipAddress?: string | null;
  }
) {
  const appId = text(params.applicationId, 'Application ID', 200);
  const studentId = text(params.studentId, 'Student ID', 200);
  const programmeId = text(params.programmeId, 'Programme ID', 200);
  const session = text(params.session, 'Academic session', 200);
  const level = text(params.level, 'Student level', 200);
  const actor = text(params.activatedBy, 'Activating user ID', 200);
  const ipAddress = params.ipAddress ?? null;

  return transaction(database, () => {
    const timestamp = now();

    database.prepare(`
      INSERT INTO admission_fee_activation_ledger (
        application_id, student_id, programme_id, academic_session,
        level, status, activated_by, attempts, last_error,
        activated_at, completed_at, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, 'PENDING', ?, 0, NULL, ?, NULL, ?, ?)
      ON CONFLICT(application_id) DO NOTHING
    `).run(
      appId, studentId, programmeId, session, level,
      actor, timestamp, timestamp, timestamp
    );

    const existing = database.prepare(`
      SELECT student_id, programme_id, academic_session, level, status
      FROM admission_fee_activation_ledger
      WHERE application_id = ?
    `).get(appId) as SqliteRow | undefined;

    if (!existing) {
      throw new Error('Admission activation ledger record could not be loaded.');
    }

    if (
      existing.student_id !== studentId ||
      existing.programme_id !== programmeId ||
      existing.academic_session !== session ||
      existing.level !== level
    ) {
      throw new Error(
        'Admission activation details do not match the existing ledger record.'
      );
    }

    if (existing.status === 'COMPLETED') {
      return {
        applicationId: appId,
        studentId,
        status: 'COMPLETED',
        alreadyCompleted: true,
      };
    }

    database.prepare(`
      UPDATE admission_fee_activation_ledger
      SET status = 'PENDING',
          attempts = attempts + 1,
          last_error = NULL,
          updated_at = ?
      WHERE application_id = ?
    `).run(timestamp, appId);

    audit(
      database,
      actor,
      'ADMISSION_FEE_ACTIVATION_STARTED',
      'ADMISSION_FEE_ACTIVATION',
      appId,
      { studentId, programmeId, session, level },
      ipAddress
    );

    return {
      applicationId: appId,
      studentId,
      status: 'PENDING',
      alreadyCompleted: false,
    };
  });
}

export function failSqliteAdmissionFeeActivation(
  database: DatabaseSync,
  params: {
    applicationId: string;
    studentId: string;
    activatedBy: string;
    ipAddress?: string | null;
  }
) {
  const appId = text(params.applicationId, 'Application ID', 200);
  const studentId = text(params.studentId, 'Student ID', 200);
  const actor = text(params.activatedBy, 'Activating user ID', 200);

  return transaction(database, () => {
    const timestamp = now();

    const result = database.prepare(`
      UPDATE admission_fee_activation_ledger
      SET status = 'FAILED',
          last_error = 'FEE_OBLIGATION_GENERATION_FAILED',
          completed_at = NULL,
          updated_at = ?
      WHERE application_id = ?
        AND student_id = ?
        AND status = 'PENDING'
    `).run(timestamp, appId, studentId);

    if (Number(result.changes) !== 1) {
      throw new Error('Pending admission activation could not be marked as failed.');
    }

    audit(
      database,
      actor,
      'ADMISSION_FEE_ACTIVATION_FAILED',
      'ADMISSION_FEE_ACTIVATION',
      appId,
      {
        studentId,
        errorCode: 'FEE_OBLIGATION_GENERATION_FAILED',
      },
      params.ipAddress ?? null
    );

    return { applicationId: appId, studentId, status: 'FAILED' };
  });
}

export function completeSqliteAdmissionFeeActivation(
  database: DatabaseSync,
  params: {
    applicationId: string;
    studentId: string;
    programmeId: string;
    session: string;
    level: string;
    activatedBy: string;
    generatedCount: number;
    skippedCount: number;
    totalAmount: number;
    ipAddress?: string | null;
  }
) {
  const appId = text(params.applicationId, 'Application ID', 200);
  const studentId = text(params.studentId, 'Student ID', 200);
  const actor = text(params.activatedBy, 'Activating user ID', 200);

  return transaction(database, () => {
    const timestamp = now();

    const result = database.prepare(`
      UPDATE admission_fee_activation_ledger
      SET status = 'COMPLETED',
          last_error = NULL,
          completed_at = ?,
          updated_at = ?
      WHERE application_id = ?
        AND student_id = ?
        AND status = 'PENDING'
    `).run(timestamp, timestamp, appId, studentId);

    if (Number(result.changes) !== 1) {
      throw new Error('Admission activation could not be marked as completed.');
    }

    audit(
      database,
      actor,
      'ADMISSION_FEE_ACTIVATION_COMPLETED',
      'ADMISSION_FEE_ACTIVATION',
      appId,
      {
        studentId,
        programmeId: params.programmeId,
        session: params.session,
        level: params.level,
        generatedCount: params.generatedCount,
        skippedCount: params.skippedCount,
        totalAmount: params.totalAmount,
      },
      params.ipAddress ?? null
    );

    return { applicationId: appId, studentId, status: 'COMPLETED' };
  });
}

export function listSqliteRetryableAdmissionFeeActivations(
  database: DatabaseSync,
  limit = 50
) {
  const safeLimit = Math.min(
    Math.max(Number.isFinite(limit) ? Math.trunc(limit) : 50, 1),
    200
  );

  const rows = database.prepare(`
    SELECT
      application_id AS applicationId,
      student_id AS studentId,
      programme_id AS programmeId,
      academic_session AS academicSession,
      level,
      status,
      attempts,
      last_error AS lastError,
      activated_at AS activatedAt
    FROM admission_fee_activation_ledger
    WHERE status IN ('PENDING', 'FAILED')
    ORDER BY created_at ASC
    LIMIT ?
  `).all(safeLimit) as SqliteRow[];

  return rows.map((row) => ({
    applicationId: row.applicationId,
    studentId: row.studentId,
    programmeId: row.programmeId,
    academicSession: row.academicSession,
    level: row.level,
    status: row.status,
    attempts: Number(row.attempts),
    lastError: row.lastError,
    activatedAt: row.activatedAt,
  }));
}
export function listSqliteFeeDesignations(database: DatabaseSync) {
  const rows = database.prepare(`
    SELECT *
    FROM fee_designation_registry
    ORDER BY is_system DESC, display_name ASC
  `).all() as SqliteRow[];

  return rows.map(mapFeeDesignation);
}

export function updateSqliteFeeDesignation(
  database: DatabaseSync,
  actor: string,
  codeInput: string,
  displayNameInput: string,
  descriptionInput: string,
  ipAddress: string | null = null
) {
  const code = text(codeInput, 'Designation code', 64);
  const displayName = text(displayNameInput, 'Display name', 150);

  if (
    typeof descriptionInput !== 'string' ||
    descriptionInput.length > 1000
  ) {
    throw new Error(
      'Description must be text and cannot exceed 1000 characters.'
    );
  }

  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT *
      FROM fee_designation_registry
      WHERE code = ?
    `).get(code) as SqliteRow | undefined;

    if (!existing) {
      const error = new Error(
        'Fee designation was not found.'
      ) as Error & { statusCode?: number };
      error.statusCode = 404;
      throw error;
    }

    database.prepare(`
      UPDATE fee_designation_registry
      SET display_name = ?, description = ?, updated_at = ?
      WHERE code = ?
    `).run(displayName, descriptionInput.trim(), now(), code);

    audit(database, actor, 'FEE_DESIGNATION_UPDATED',
      'FEE_DESIGNATION', code, {
        displayName,
        description: descriptionInput.trim(),
      }, ipAddress);

    const updated = database.prepare(`
      SELECT *
      FROM fee_designation_registry
      WHERE code = ?
    `).get(code) as SqliteRow;

    return mapFeeDesignation(updated);
  });
}

export function setSqliteFeeDesignationActive(
  database: DatabaseSync,
  actor: string,
  codeInput: string,
  active: boolean,
  ipAddress: string | null = null
) {
  const code = text(codeInput, 'Designation code', 64);

  if (typeof active !== 'boolean') {
    throw new Error('Active status must be a boolean.');
  }

  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT *
      FROM fee_designation_registry
      WHERE code = ?
    `).get(code) as SqliteRow | undefined;

    if (!existing) {
      const error = new Error(
        'Fee designation was not found.'
      ) as Error & { statusCode?: number };
      error.statusCode = 404;
      throw error;
    }

    database.prepare(`
      UPDATE fee_designation_registry
      SET is_active = ?, updated_at = ?
      WHERE code = ?
    `).run(active ? 1 : 0, now(), code);

    audit(database, actor,
      active
        ? 'FEE_DESIGNATION_ACTIVATED'
        : 'FEE_DESIGNATION_DEACTIVATED',
      'FEE_DESIGNATION', code, { active }, ipAddress);

    const updated = database.prepare(`
      SELECT *
      FROM fee_designation_registry
      WHERE code = ?
    `).get(code) as SqliteRow;

    return mapFeeDesignation(updated);
  });
}

export function deleteSqliteFeeDesignation(
  database: DatabaseSync,
  actor: string,
  codeInput: string,
  ipAddress: string | null = null
) {
  const code = text(codeInput, 'Designation code', 64);
  const actorId = text(actor, 'Actor user ID', 256);

  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT *
      FROM fee_designation_registry
      WHERE code = ?
    `).get(code) as SqliteRow | undefined;

    if (!existing) {
      const error = new Error('Fee designation was not found.') as Error & { statusCode?: number };
      error.statusCode = 404;
      throw error;
    }

    const linkedItems = database.prepare(`
      SELECT *
      FROM fee_catalog
      WHERE fee_code = ?
    `).all(code) as SqliteRow[];

    const tables = database.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        AND name <> 'fee_catalog'
    `).all() as SqliteRow[];

    const references: Array<{
      itemId: string;
      itemName: string;
      table: string;
      column: string;
      count: number;
    }> = [];

    for (const item of linkedItems) {
      const itemId = String(item.id);

      for (const tableRow of tables) {
        const tableName = String(tableRow.name);
        const quotedTable = `"${tableName.replace(/"/g, '""')}"`;

        const columns = database.prepare(
          `PRAGMA table_info(${quotedTable})`
        ).all() as SqliteRow[];

        const columnNames = new Set(
          columns.map(column => String(column.name))
        );

        const foreignKeys = database.prepare(
          `PRAGMA foreign_key_list(${quotedTable})`
        ).all() as SqliteRow[];

        const referenceColumns = new Set<string>();

        if (columnNames.has('fee_catalog_item_id')) {
          referenceColumns.add('fee_catalog_item_id');
        }

        for (const foreignKey of foreignKeys) {
          if (String(foreignKey.table) === 'fee_catalog') {
            referenceColumns.add(String(foreignKey.from));
          }
        }

        for (const columnName of referenceColumns) {
          if (!columnNames.has(columnName)) continue;

          const quotedColumn = `"${columnName.replace(/"/g, '""')}"`;
          const result = database.prepare(
            `SELECT COUNT(*) AS total FROM ${quotedTable} WHERE ${quotedColumn} = ?`
          ).get(itemId) as SqliteRow;

          const count = Number(result.total ?? 0);

          if (count > 0) {
            references.push({
              itemId,
              itemName: String(item.name),
              table: tableName,
              column: columnName,
              count,
            });
          }
        }
      }
    }

    if (references.length > 0) {
      const summary = references
        .map(reference =>
          `${reference.itemName} (${reference.itemId}) ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â ${reference.table}: ${reference.count} reference(s)`
        )
        .join('; ');

      const error = new Error(
        `Cannot delete this designation because linked Fee Items have historical or database references: ${summary}.`
      ) as Error & { statusCode?: number };

      error.statusCode = 409;
      throw error;
    }

    for (const item of linkedItems) {
      database.prepare(`
        UPDATE fee_catalog
        SET fee_code = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(String(item.id));

      audit(
        database,
        actorId,
        'FEE_CATALOG_DESIGNATION_CLEARED',
        'FEE_CATALOG',
        String(item.id),
        {
          previousFeeCode: code,
          reason: 'Designation permanently deleted; Fee Item had no database references.',
        },
        ipAddress
      );
    }

    const isSystem = Number(existing.is_system) === 1;

    if (isSystem) {
      database.prepare(`
        INSERT OR REPLACE INTO fee_designation_deletion_tombstones
          (code, deleted_at, deleted_by)
        VALUES (?, CURRENT_TIMESTAMP, ?)
      `).run(code, actorId);
    }

    audit(
      database,
      actorId,
      'FEE_DESIGNATION_PERMANENTLY_DELETED',
      'FEE_DESIGNATION',
      code,
      {
        before: { ...existing },
        systemDesignation: isSystem,
        unassignedFeeItems: linkedItems.length,
      },
      ipAddress
    );

    database.prepare(`
      DELETE FROM fee_designation_registry
      WHERE code = ?
    `).run(code);

    return {
      code,
      deleted: true,
      permanentlyDeleted: true,
      unassignedFeeItems: linkedItems.length,
    };
  });
}
export function updateSqliteFeeDesignationAmount(
  database: DatabaseSync,
  actor: string,
  codeInput: string,
  amount: number,
  ipAddress: string | null = null
) {
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    Math.round(amount * 100) !== amount * 100
  ) {
    throw new Error(
      'Fee designation amount must be positive and have no more than two decimal places.'
    );
  }

  return transaction(database, () => {
    const code = text(codeInput, 'Fee designation code', 100);
    const row = database.prepare(
      'SELECT code, amount FROM fee_designation_registry WHERE code = ?'
    ).get(code) as SqliteRow | undefined;

    if (!row) {
      throw new Error('Fee designation was not found.');
    }

    const previousAmount = row.amount == null
      ? null
      : Number(row.amount);

    database.prepare(`
      UPDATE fee_designation_registry
      SET amount = ?, updated_at = ?
      WHERE code = ?
    `).run(amount, now(), code);

    audit(
      database,
      actor,
      'FEE_DESIGNATION_AMOUNT_UPDATED',
      'FEE_DESIGNATION',
      code,
      { previousAmount, newAmount: amount },
      ipAddress
    );

    const updated = database.prepare(
      'SELECT * FROM fee_designation_registry WHERE code = ?'
    ).get(code) as SqliteRow | undefined;

    if (!updated) {
      throw new Error('Updated fee designation could not be read back.');
    }

    return mapFeeDesignation(updated);
  });
}

export function createSqliteFeeDesignation(
  database: DatabaseSync,
  actor: string,
  codeInput: string,
  displayNameInput: string,
  descriptionInput: string,
  ipAddress: string | null = null
) {
  const code = text(codeInput, 'Designation code', 64);
  const displayName = text(displayNameInput, 'Display name', 150);

  if (!/^[A-Z0-9_]{1,64}$/.test(code)) {
    throw new Error(
      'Designation code must contain uppercase letters, numbers or underscores.'
    );
  }

  if (
    typeof descriptionInput !== 'string' ||
    descriptionInput.length > 1000
  ) {
    throw new Error(
      'Description must be text and cannot exceed 1000 characters.'
    );
  }

  return transaction(database, () => {
    const existing = database.prepare(
      'SELECT code FROM fee_designation_registry WHERE code = ?'
    ).get(code);

    if (existing) {
      const error = new Error(
        'A fee designation with this code already exists.'
      ) as Error & { statusCode?: number };
      error.statusCode = 409;
      throw error;
    }

    const timestamp = now();

    database.prepare(`
      DELETE FROM fee_designation_deletion_tombstones
      WHERE code = ?
    `).run(code);

    database.prepare(`
      INSERT INTO fee_designation_registry
        (code, display_name, description, workflow_type, is_active,
         is_system, amount, created_at, updated_at)
      VALUES (?, ?, ?, NULL, 1, 0, NULL, ?, ?)
    `).run(
      code,
      displayName,
      descriptionInput.trim(),
      timestamp,
      timestamp
    );

    audit(
      database,
      actor,
      'FEE_DESIGNATION_CREATED',
      'FEE_DESIGNATION',
      code,
      {
        code,
        displayName,
        description: descriptionInput.trim(),
        amount: null,
        systemDesignation: false,
      },
      ipAddress
    );

    const created = database.prepare(
      'SELECT * FROM fee_designation_registry WHERE code = ?'
    ).get(code) as SqliteRow;

    return mapFeeDesignation(created);
  });
}



export function listSqliteFeeWorkflowAssignments(database: DatabaseSync) {
  const rows = database.prepare(`
    SELECT
      a.id,
      a.workflow_key,
      a.context_key,
      a.fee_catalog_item_id,
      a.is_active,
      a.created_at,
      a.updated_at,
      o.system_code,
      f.name AS fee_item_name,
      f.amount AS fee_item_amount,
      f.is_active AS fee_item_is_active
    FROM fee_workflow_assignments a
    LEFT JOIN fee_workflow_key_options o
      ON o.workflow_key = a.workflow_key
      AND o.context_key = a.context_key
    LEFT JOIN fee_catalog f ON f.id = a.fee_catalog_item_id
    ORDER BY a.workflow_key ASC, a.context_key ASC
  `).all() as SqliteRow[];

  return rows.map((row) => ({
    id: String(row.id),
    workflowKey: String(row.workflow_key),
    contextKey: String(row.context_key ?? ''),
    systemCode: row.system_code == null ? null : String(row.system_code),
    feeCatalogItemId: row.fee_catalog_item_id == null
      ? null
      : String(row.fee_catalog_item_id),
    isActive: Number(row.is_active) === 1,
    feeItem: row.fee_catalog_item_id == null ? null : {
      id: String(row.fee_catalog_item_id),
      name: String(row.fee_item_name ?? ''),
      amount: Number(row.fee_item_amount),
      isActive: Number(row.fee_item_is_active) === 1,
    },
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }));
}

export function saveSqliteFeeWorkflowAssignment(
  database: DatabaseSync,
  params: {
    workflowKey: string;
    contextKey?: string;
    feeCatalogItemId: string | null;
    isActive?: boolean;
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  const workflowKey = text(params.workflowKey, 'Workflow key', 100);
  const contextKey = params.contextKey?.trim() ?? '';
  if (contextKey.length > 100) {
    throw new Error('Context key cannot exceed 100 characters.');
  }

  const feeCatalogItemId = params.feeCatalogItemId == null
    ? null
    : text(params.feeCatalogItemId, 'Fee Item ID', 100);
  const isActive = params.isActive !== false;

  return transaction(database, () => {
    let feeItem: SqliteRow | undefined;

    if (feeCatalogItemId !== null) {
      feeItem = database.prepare(`
        SELECT id, name, amount, is_active
        FROM fee_catalog
        WHERE id = ?
      `).get(feeCatalogItemId) as SqliteRow | undefined;

      if (!feeItem) {
        throw new Error('The selected Fee Item does not exist.');
      }
      if (Number(feeItem.is_active) !== 1 && isActive) {
        throw new Error('An inactive Fee Item cannot be assigned to an active workflow.');
      }
    }

    const existing = database.prepare(`
      SELECT *
      FROM fee_workflow_assignments
      WHERE workflow_key = ? AND context_key = ?
    `).get(workflowKey, contextKey) as SqliteRow | undefined;

    const timestamp = now();
    const id = existing ? String(existing.id) : crypto.randomUUID();

    if (existing) {
      database.prepare(`
        UPDATE fee_workflow_assignments
        SET fee_catalog_item_id = ?, is_active = ?, updated_at = ?
        WHERE id = ?
      `).run(feeCatalogItemId, isActive ? 1 : 0, timestamp, id);
    } else {
      database.prepare(`
        INSERT INTO fee_workflow_assignments (
          id, workflow_key, context_key, fee_catalog_item_id,
          is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        workflowKey,
        contextKey,
        feeCatalogItemId,
        isActive ? 1 : 0,
        timestamp,
        timestamp
      );
    }

    audit(
      database,
      params.actorUserId,
      existing ? 'FEE_WORKFLOW_ASSIGNMENT_UPDATED' : 'FEE_WORKFLOW_ASSIGNMENT_CREATED',
      'FEE_WORKFLOW_ASSIGNMENT',
      id,
      {
        before: existing ?? null,
        after: {
          workflowKey,
          contextKey,
          feeCatalogItemId,
          feeItemName: feeItem?.name ?? null,
          isActive,
        },
      },
      params.ipAddress ?? null
    );

    return database.prepare(`
      SELECT
        a.id,
        a.workflow_key,
        a.context_key,
        a.fee_catalog_item_id,
        a.is_active,
        a.created_at,
        a.updated_at,
        f.name AS fee_item_name,
        f.amount AS fee_item_amount,
        f.is_active AS fee_item_is_active
      FROM fee_workflow_assignments a
      LEFT JOIN fee_catalog f ON f.id = a.fee_catalog_item_id
      WHERE a.id = ?
    `).get(id) as SqliteRow;
  });
}

export function deleteSqliteFeeWorkflowAssignment(
  database: DatabaseSync,
  assignmentId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT *
      FROM fee_workflow_assignments
      WHERE id = ?
    `).get(text(assignmentId, 'Assignment ID', 100)) as SqliteRow | undefined;

    if (!existing) {
      throw new Error('Workflow assignment was not found.');
    }

    audit(
      database,
      actorUserId,
      'FEE_WORKFLOW_ASSIGNMENT_DELETED',
      'FEE_WORKFLOW_ASSIGNMENT',
      String(existing.id),
      { before: existing },
      ipAddress
    );

    database.prepare(
      'DELETE FROM fee_workflow_assignments WHERE id = ?'
    ).run(String(existing.id));

    return { id: String(existing.id), deleted: true };
  });
}
export function resolveSqliteWorkflowFeeAmount(
  database: DatabaseSync,
  workflowKey: string,
  contextKey = ''
): number | null {
  const row = database.prepare(`
    SELECT f.amount
    FROM fee_workflow_assignments a
    JOIN fee_catalog f ON f.id = a.fee_catalog_item_id
    WHERE a.workflow_key = ?
      AND a.context_key = ?
      AND a.is_active = 1
      AND f.is_active = 1
    LIMIT 1
  `).get(
    text(workflowKey, 'Workflow key', 100),
    contextKey.trim()
  ) as SqliteRow | undefined;

  if (!row) return null;

  const value = Number(row.amount);
  return Number.isFinite(value) && value > 0 ? value : null;
}



export function resolveSqliteSystemWorkflowFeeAmount(
  database: DatabaseSync,
  systemCode: string
): number | null {
  const normalizedCode = text(systemCode, 'System workflow code', 100);

  const row = database.prepare(`
    SELECT f.amount
    FROM fee_workflow_key_options o
    JOIN fee_workflow_assignments a
      ON a.workflow_key = o.workflow_key
      AND a.context_key = o.context_key
    JOIN fee_catalog f
      ON f.id = a.fee_catalog_item_id
    WHERE o.system_code = ?
      AND o.is_active = 1
      AND a.is_active = 1
      AND f.is_active = 1
    LIMIT 1
  `).get(normalizedCode) as SqliteRow | undefined;

  if (!row) return null;

  const value = Number(row.amount);
  return Number.isFinite(value) && value > 0 ? value : null;
}
export function updateSqliteFeeWorkflowAssignment(
  database: DatabaseSync,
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
  const id = text(assignmentId, 'Assignment ID', 100);
  const workflowKey = text(params.workflowKey, 'Workflow key', 100);
  const contextKey = params.contextKey?.trim() ?? '';

  if (contextKey.length > 100) {
    throw new Error('Context key cannot exceed 100 characters.');
  }

  const feeCatalogItemId = params.feeCatalogItemId == null
    ? null
    : text(params.feeCatalogItemId, 'Fee Item ID', 100);
  const isActive = params.isActive !== false;

  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT *
      FROM fee_workflow_assignments
      WHERE id = ?
    `).get(id) as SqliteRow | undefined;

    if (!existing) {
      throw new Error('Workflow assignment not found.');
    }

    let feeItem: SqliteRow | undefined;

    if (feeCatalogItemId !== null) {
      feeItem = database.prepare(`
        SELECT id, name, amount, is_active
        FROM fee_catalog
        WHERE id = ?
      `).get(feeCatalogItemId) as SqliteRow | undefined;

      if (!feeItem) {
        throw new Error('The selected Fee Item does not exist.');
      }

      if (Number(feeItem.is_active) !== 1 && isActive) {
        throw new Error('An inactive Fee Item cannot be assigned to an active workflow.');
      }
    }

    const duplicate = database.prepare(`
      SELECT id
      FROM fee_workflow_assignments
      WHERE workflow_key = ?
        AND context_key = ?
        AND id <> ?
    `).get(workflowKey, contextKey, id);

    if (duplicate) {
      throw new Error('Another assignment already uses this workflow key and context.');
    }

    database.prepare(`
      UPDATE fee_workflow_assignments
      SET workflow_key = ?,
          context_key = ?,
          fee_catalog_item_id = ?,
          is_active = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      workflowKey,
      contextKey,
      feeCatalogItemId,
      isActive ? 1 : 0,
      now(),
      id
    );

    audit(
      database,
      params.actorUserId,
      'FEE_WORKFLOW_ASSIGNMENT_UPDATED',
      'FEE_WORKFLOW_ASSIGNMENT',
      id,
      {
        before: existing,
        after: {
          workflowKey,
          contextKey,
          feeCatalogItemId,
          feeItemName: feeItem?.name ?? null,
          isActive,
        },
      },
      params.ipAddress ?? null
    );

    return listSqliteFeeWorkflowAssignments(database)
      .find((assignment) => assignment.id === id) ?? null;
  });
}


// Workflow Key / Context Key option management

function mapWorkflowKeyOption(row: SqliteRow) {
  return {
    id: String(row.id),
    workflowKey: String(row.workflow_key),
    contextKey: String(row.context_key),
    systemCode: row.system_code == null ? null : String(row.system_code),
    isActive: Number(row.is_active) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listSqliteFeeWorkflowKeyOptions(
  database: DatabaseSync,
  includeInactive = true
) {
  const rows = database.prepare(`
    SELECT id, workflow_key, context_key, system_code, is_active, created_at, updated_at
    FROM fee_workflow_key_options
    ${includeInactive ? '' : 'WHERE is_active = 1'}
    ORDER BY workflow_key, context_key
  `).all() as SqliteRow[];

  return rows.map(mapWorkflowKeyOption);
}

export function createSqliteFeeWorkflowKeyOption(
  database: DatabaseSync,
  params: {
    workflowKey: string;
    contextKey: string;
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  const workflowKey = text(params.workflowKey, 'Workflow Key', 100);
  const contextKey = text(params.contextKey, 'Context Key', 100);
  const id = crypto.randomUUID();
  const timestamp = now();

  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT id FROM fee_workflow_key_options
      WHERE workflow_key = ? AND context_key = ?
    `).get(workflowKey, contextKey);

    if (existing) {
      throw new Error('This Workflow Key and Context Key combination already exists.');
    }

    database.prepare(`
      INSERT INTO fee_workflow_key_options (
        id, workflow_key, context_key, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, ?)
    `).run(id, workflowKey, contextKey, timestamp, timestamp);

    audit(
      database,
      params.actorUserId,
      'FEE_WORKFLOW_KEY_OPTION_CREATED',
      'FEE_WORKFLOW_KEY_OPTION',
      id,
      { workflowKey, contextKey },
      params.ipAddress ?? null
    );

    return listSqliteFeeWorkflowKeyOptions(database)
      .find((option) => option.id === id) ?? null;
  });
}

export function updateSqliteFeeWorkflowKeyOption(
  database: DatabaseSync,
  optionId: string,
  params: {
    workflowKey: string;
    contextKey: string;
    isActive: boolean;
    actorUserId: string;
    ipAddress?: string | null;
  }
) {
  const workflowKey = text(params.workflowKey, 'Workflow Key', 100);
  const contextKey = text(params.contextKey, 'Context Key', 100);

  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT * FROM fee_workflow_key_options WHERE id = ?
    `).get(optionId) as SqliteRow | undefined;

    if (!existing) {
      throw new Error('Workflow Key / Context Key option was not found.');
    }


    const duplicate = database.prepare(`
      SELECT id FROM fee_workflow_key_options
      WHERE workflow_key = ? AND context_key = ? AND id <> ?
    `).get(workflowKey, contextKey, optionId);

    if (duplicate) {
      throw new Error('This Workflow Key and Context Key combination already exists.');
    }

    const oldWorkflowKey = String(existing.workflow_key);
    const oldContextKey = String(existing.context_key);

    if (
      oldWorkflowKey !== workflowKey ||
      oldContextKey !== contextKey
    ) {
      const conflictingAssignment = database.prepare(`
        SELECT id FROM fee_workflow_assignments
        WHERE workflow_key = ? AND context_key = ?
      `).get(workflowKey, contextKey);

      if (conflictingAssignment) {
        throw new Error(
          'Another workflow assignment already uses the new key combination.'
        );
      }

      database.prepare(`
        UPDATE fee_workflow_assignments
        SET workflow_key = ?, context_key = ?, updated_at = ?
        WHERE workflow_key = ? AND context_key = ?
      `).run(
        workflowKey,
        contextKey,
        now(),
        oldWorkflowKey,
        oldContextKey
      );
    }

    database.prepare(`
      UPDATE fee_workflow_key_options
      SET workflow_key = ?, context_key = ?, is_active = ?, updated_at = ?
      WHERE id = ?
    `).run(
      workflowKey,
      contextKey,
      params.isActive ? 1 : 0,
      now(),
      optionId
    );

    audit(
      database,
      params.actorUserId,
      'FEE_WORKFLOW_KEY_OPTION_UPDATED',
      'FEE_WORKFLOW_KEY_OPTION',
      optionId,
      {
        before: existing,
        after: { workflowKey, contextKey, isActive: params.isActive },
      },
      params.ipAddress ?? null
    );

    return listSqliteFeeWorkflowKeyOptions(database)
      .find((option) => option.id === optionId) ?? null;
  });
}

export function deleteSqliteFeeWorkflowKeyOption(
  database: DatabaseSync,
  optionId: string,
  actorUserId: string,
  ipAddress: string | null = null
) {
  return transaction(database, () => {
    const existing = database.prepare(`
      SELECT * FROM fee_workflow_key_options WHERE id = ?
    `).get(optionId) as SqliteRow | undefined;

    if (!existing) {
      throw new Error('Workflow Key / Context Key option was not found.');
    }

    if (existing.system_code) {
      throw new Error(
        'This workflow option is reserved for a system process and cannot be deleted. You may rename it instead.'
      );
    }

    const assignment = database.prepare(`
      SELECT id FROM fee_workflow_assignments
      WHERE workflow_key = ? AND context_key = ?
    `).get(
      String(existing.workflow_key),
      String(existing.context_key)
    );

    if (assignment) {
      throw new Error(
        'This option is still used by a workflow assignment. Reassign or delete that assignment first.'
      );
    }

    database.prepare(`
      DELETE FROM fee_workflow_key_options WHERE id = ?
    `).run(optionId);

    audit(
      database,
      actorUserId,
      'FEE_WORKFLOW_KEY_OPTION_DELETED',
      'FEE_WORKFLOW_KEY_OPTION',
      optionId,
      { deletedOption: existing },
      ipAddress
    );

    return { id: optionId, deleted: true };
  });
}

/**
 * Records a verified Paystack payment against one relational student fee
 * obligation. The caller MUST execute this function inside
 * DatabaseEngine.withSqliteTransaction(); this function does not open
 * or commit a transaction itself.
 */
export function recordSqlitePaystackObligationSettlement(
  database: DatabaseSync,
  params: {
    reference: string;
    studentId: string;
    obligationId: string;
    amount: number;
    verifiedAt: string;
    providerTransactionId: number;
  }
): {
  alreadyProcessed: boolean;
  paymentId: string;
  receiptNumber: string;
  obligationId: string;
  amount: number;
} {
  const reference = text(params.reference, 'Paystack reference');
  const studentId = text(params.studentId, 'Student ID');
  const obligationId = text(params.obligationId, 'Fee obligation ID');
  const paymentAmount = Math.round(Number(params.amount) * 100) / 100;
  const verifiedAt = text(params.verifiedAt, 'Verification timestamp');
  const providerTransactionId = Number(params.providerTransactionId);

  if (
    !reference ||
    !studentId ||
    !obligationId ||
    !verifiedAt ||
    !Number.isFinite(paymentAmount) ||
    paymentAmount <= 0 ||
    !Number.isSafeInteger(providerTransactionId) ||
    providerTransactionId <= 0
  ) {
    throw new Error('[EDOCASTI] Paystack settlement details are incomplete or invalid.');
  }

  const idempotencyKey = `PAYSTACK:${reference}`;

  const existingPayment = database.prepare(`
    SELECT id, receipt_number, student_id, amount, method
    FROM student_payments
    WHERE idempotency_key = ?
  `).get(idempotencyKey) as
    | {
        id: string;
        receipt_number: string;
        student_id: string;
        amount: number;
        method: string;
      }
    | undefined;

  if (existingPayment) {
    if (
      existingPayment.student_id !== studentId ||
      Math.round(Number(existingPayment.amount) * 100) / 100 !== paymentAmount
    ) {
      throw new Error('[EDOCASTI] This Paystack reference is already linked to a different payment.');
    }

    const existingAllocation = database.prepare(`
      SELECT id
      FROM student_payment_allocations
      WHERE payment_id = ? AND obligation_id = ?
    `).get(existingPayment.id, obligationId);

    if (!existingAllocation) {
      throw new Error('[EDOCASTI] Existing Paystack payment has no matching obligation allocation. Manual reconciliation is required.');
    }

    return {
      alreadyProcessed: true,
      paymentId: existingPayment.id,
      receiptNumber: existingPayment.receipt_number,
      obligationId,
      amount: paymentAmount,
    };
  }

  const obligation = database.prepare(`
    SELECT
      id,
      student_id,
      fee_catalog_item_id,
      fee_name_snapshot,
      fee_category_snapshot,
      amount_due,
      amount_paid,
      balance,
      status,
      session
    FROM student_fee_obligations
    WHERE id = ? AND student_id = ?
  `).get(obligationId, studentId) as
    | {
        id: string;
        student_id: string;
        fee_catalog_item_id: string;
        fee_name_snapshot: string;
        fee_category_snapshot: string;
        amount_due: number;
        amount_paid: number;
        balance: number;
        status: string;
        session: string;
      }
    | undefined;

  if (!obligation) {
    throw new Error('[EDOCASTI] The relational fee obligation could not be found for this student.');
  }

  const currentBalance = Math.round(Number(obligation.balance) * 100) / 100;
  const currentPaid = Math.round(Number(obligation.amount_paid) * 100) / 100;
  const amountDue = Math.round(Number(obligation.amount_due) * 100) / 100;

  if (currentBalance <= 0 || currentBalance !== paymentAmount) {
    throw new Error('[EDOCASTI] The outstanding fee balance changed after checkout. Manual reconciliation is required.');
  }

  if (
    !obligation.fee_catalog_item_id ||
    !obligation.fee_name_snapshot ||
    !obligation.fee_category_snapshot
  ) {
    throw new Error('[EDOCASTI] The fee obligation is missing required payment allocation snapshots.');
  }

  const paymentId = crypto.randomUUID();
  const receiptSuffix = crypto.randomUUID()
    .replace(/-/g, '')
    .slice(0, 10)
    .toUpperCase();
  const receiptDate = new Date(verifiedAt);

  if (Number.isNaN(receiptDate.getTime())) {
    throw new Error('[EDOCASTI] The Paystack verification timestamp is invalid.');
  }

  const receiptNumber =
    `EDO-FEE-${receiptDate.toISOString().slice(0, 10).replace(/-/g, '')}-${receiptSuffix}`;

  const updatedPaid = Math.round((currentPaid + paymentAmount) * 100) / 100;
  const updatedBalance = Math.round((currentBalance - paymentAmount) * 100) / 100;
  const updatedStatus = updatedBalance === 0 ? 'PAID' : 'PARTIALLY_PAID';

  database.prepare(`
    INSERT INTO student_payments (
      id,
      receipt_number,
      idempotency_key,
      student_id,
      amount,
      method,
      recorded_by,
      recorded_at,
      notes,
      session
    ) VALUES (?, ?, ?, ?, ?, 'PAYSTACK', 'system:paystack', ?, ?, ?)
  `).run(
    paymentId,
    receiptNumber,
    idempotencyKey,
    studentId,
    paymentAmount,
    verifiedAt,
    `Paystack reference ${reference}; provider transaction ${providerTransactionId}`,
    obligation.session
  );

  const updateResult = database.prepare(`
    UPDATE student_fee_obligations
    SET amount_paid = ?, balance = ?, status = ?
    WHERE id = ? AND student_id = ? AND balance = ?
  `).run(
    updatedPaid,
    updatedBalance,
    updatedStatus,
    obligationId,
    studentId,
    currentBalance
  );

  if (Number(updateResult.changes) !== 1) {
    throw new Error('[EDOCASTI] The fee obligation changed during Paystack settlement.');
  }

  database.prepare(`
    INSERT INTO student_payment_allocations (
      id,
      payment_id,
      obligation_id,
      fee_catalog_item_id,
      fee_name_snapshot,
      fee_category_snapshot,
      amount_allocated
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    paymentId,
    obligationId,
    obligation.fee_catalog_item_id,
    obligation.fee_name_snapshot,
    obligation.fee_category_snapshot,
    paymentAmount
  );

  audit(
    database,
    'system:paystack',
    'PAYSTACK_PAYMENT_SETTLED',
    'STUDENT_PAYMENT',
    paymentId,
    {
      reference,
      providerTransactionId,
      studentId,
      obligationId,
      amount: paymentAmount,
      currency: 'NGN',
      receiptNumber,
    }
  );

  return {
    alreadyProcessed: false,
    paymentId,
    receiptNumber,
    obligationId,
    amount: paymentAmount,
  };
}

/**
 * Records a Paystack-verified legacy Acceptance Fee as a relational
 * student payment. This intentionally creates no obligation or allocation.
 * The caller must provide the surrounding SQLite transaction.
 */
export function recordSqlitePaystackAcceptancePayment(
  database: DatabaseSync,
  params: {
    reference: string;
    studentId: string;
    amount: number;
    verifiedAt: string;
    providerTransactionId: number;
    description?: string;
    session?: string | null;
  }
): {
  alreadyProcessed: boolean;
  paymentId: string;
  receiptNumber: string;
  amount: number;
} {
  const reference = text(params.reference, 'Paystack reference');
  const studentId = text(params.studentId, 'Student ID');
  const paymentAmount = amount(params.amount);
  const verifiedAt = text(params.verifiedAt, 'Verification timestamp');
  const providerTransactionId = Number(params.providerTransactionId);
  const description = text(
    params.description || 'Admission Acceptance Fee',
    'Payment description',
    200
  );
  const session = params.session
    ? text(params.session, 'Session', 50)
    : null;

  if (
    !Number.isSafeInteger(providerTransactionId) ||
    providerTransactionId <= 0
  ) {
    throw new Error('[EDOCASTI] The Paystack provider transaction ID is invalid.');
  }

  const receiptDate = new Date(verifiedAt);
  if (Number.isNaN(receiptDate.getTime())) {
    throw new Error('[EDOCASTI] The Paystack verification timestamp is invalid.');
  }

  const idempotencyKey = `PAYSTACK:${reference}`;

  const existing = database.prepare(`
    SELECT id, receipt_number, student_id, amount, method
    FROM student_payments
    WHERE idempotency_key = ?
  `).get(idempotencyKey) as
    | {
        id: string;
        receipt_number: string;
        student_id: string;
        amount: number;
        method: string;
      }
    | undefined;

  if (existing) {
    const allocation = database.prepare(`
      SELECT id
      FROM student_payment_allocations
      WHERE payment_id = ?
      LIMIT 1
    `).get(existing.id);

    if (
      existing.student_id !== studentId ||
      existing.method !== 'PAYSTACK' ||
      Math.round(Number(existing.amount) * 100) / 100 !== paymentAmount ||
      allocation
    ) {
      throw new Error(
        '[EDOCASTI] The Paystack reference conflicts with an existing relational payment.'
      );
    }

    return {
      alreadyProcessed: true,
      paymentId: existing.id,
      receiptNumber: existing.receipt_number,
      amount: paymentAmount,
    };
  }

  const paymentId = crypto.randomUUID();
  const receiptSuffix = crypto.randomUUID()
    .replace(/-/g, '')
    .slice(0, 10)
    .toUpperCase();
  const receiptNumber =
    `EDO-FEE-${receiptDate.toISOString().slice(0, 10).replace(/-/g, '')}-${receiptSuffix}`;

  database.prepare(`
    INSERT INTO student_payments (
      id,
      receipt_number,
      idempotency_key,
      student_id,
      amount,
      method,
      recorded_by,
      recorded_at,
      notes,
      session
    ) VALUES (?, ?, ?, ?, ?, 'PAYSTACK', 'system:paystack', ?, ?, ?)
  `).run(
    paymentId,
    receiptNumber,
    idempotencyKey,
    studentId,
    paymentAmount,
    verifiedAt,
    `${description}; Paystack reference ${reference}; provider transaction ${providerTransactionId}`,
    session
  );

  audit(
    database,
    'system:paystack',
    'PAYSTACK_ACCEPTANCE_PAYMENT_RECORDED',
    'STUDENT_PAYMENT',
    paymentId,
    {
      reference,
      providerTransactionId,
      studentId,
      amount: paymentAmount,
      currency: 'NGN',
      description,
      receiptNumber,
      allocationCreated: false,
      reconciliationOnly: true,
    }
  );

  return {
    alreadyProcessed: false,
    paymentId,
    receiptNumber,
    amount: paymentAmount,
  };
}
