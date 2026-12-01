import json
import math
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from psycopg2.extras import RealDictCursor

from backend.neon import get_pg_connection


def _req_text(value: Any, field: str, max_len: int = 150) -> str:
    if not isinstance(value, str):
        raise ValueError(f'{field} must be text.')
    res = value.strip()
    if not res:
        raise ValueError(f'{field} is required.')
    if len(res) > max_len:
        raise ValueError(f'{field} cannot exceed {max_len} characters.')
    return res


def _validate_amount(value: Any, field: str = 'Fee amount') -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f'{field} must be a positive number.')
    val = float(value)
    if not math.isfinite(val) or val <= 0:
        raise ValueError(f'{field} must be a positive number.')
    rounded = round(val * 100) / 100
    if abs(val - rounded) > 1e-7:
        raise ValueError(f'{field} cannot have more than two decimal places.')
    return rounded


def _money(value: Any) -> float:
    val = float(value)
    if not math.isfinite(val):
        raise ValueError('Invalid monetary value returned by the database.')
    return round(val * 100) / 100


def _iso(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is None:
            val = val.replace(tzinfo=timezone.utc)
        return val.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
    return str(val)


def write_fee_audit_log(
    cur: Any,
    actor_user_id: str,
    action: str,
    resource_type: str,
    resource_id: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    ip_address: Optional[str] = None,
) -> None:
    actor = (actor_user_id or '').strip()
    act = (action or '').strip()
    res_type = (resource_type or '').strip()
    if not actor or not act or not res_type:
        raise ValueError('Fee audit requires an actor user ID, action and resource type.')
    if len(act) > 100 or len(res_type) > 100:
        raise ValueError('Fee audit action or resource type is too long.')
    res_id = (resource_id or '').strip() or None
    ip_addr = (ip_address or '').strip() or None
    det = details if details is not None else {}
    if not isinstance(det, dict):
        raise ValueError('Fee audit details must be a JSON object.')
    cur.execute(
        """
        INSERT INTO fee_audit_logs (
          id, actor_user_id, action, resource_type, resource_id, details, ip_address
        )
        VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s)
        """,
        (str(uuid.uuid4()), actor, act, res_type, res_id, json.dumps(det), ip_addr),
    )


# ==================== FEE CATALOG ====================


def _map_catalog_row(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        'id': row['id'],
        'name': row['name'],
        'amount': float(row['amount']),
        'feeType': row['fee_type'],
        'category': row['category'],
        'isActive': bool(row['is_active']),
        'description': row['description'],
        'createdAt': _iso(row['created_at']),
        'updatedAt': _iso(row['updated_at']),
    }


def list_fee_catalog_items(include_inactive: bool = False) -> List[Dict[str, Any]]:
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, name, amount, fee_type, category, is_active,
                       description, created_at, updated_at
                  FROM fee_catalog
                 WHERE (%s::boolean OR is_active = TRUE)
                 ORDER BY created_at DESC, name ASC
                """,
                (include_inactive,),
            )
            return [_map_catalog_row(dict(r)) for r in cur.fetchall()]


def create_fee_catalog_item(
    actor_user_id: str,
    name: str,
    amount: Any,
    fee_type: str,
    category: str,
    description: Optional[str] = None,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID', 256)
    clean_name = _req_text(name, 'Fee name')
    clean_amount = _validate_amount(amount)
    if fee_type not in ('ONE_TIME', 'PER_SESSION'):
        raise ValueError('Invalid fee type.')
    if category not in ('COMPULSORY', 'OPTIONAL'):
        raise ValueError('Invalid fee category.')
    clean_desc = ''
    if description is not None:
        if not isinstance(description, str) or len(description) > 5000:
            raise ValueError('Description cannot exceed 5000 characters.')
        clean_desc = description.strip()

    item_id = str(uuid.uuid4())
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    INSERT INTO fee_catalog (
                      id, name, amount, fee_type, category, is_active,
                      description, created_at, updated_at
                    )
                    VALUES (%s, %s, %s, %s, %s, TRUE, %s, NOW(), NOW())
                    RETURNING id, name, amount, fee_type, category, is_active,
                              description, created_at, updated_at
                    """,
                    (item_id, clean_name, clean_amount, fee_type, category, clean_desc),
                )
                item = _map_catalog_row(dict(cur.fetchone()))
                write_fee_audit_log(
                    cur,
                    actor,
                    'FEE_CATALOG_CREATED',
                    'FEE_CATALOG_ITEM',
                    item_id,
                    {'name': clean_name, 'amount': clean_amount, 'feeType': fee_type, 'category': category},
                    ip_address,
                )
            conn.commit()
            return item
        except Exception:
            conn.rollback()
            raise


def update_fee_catalog_item(
    actor_user_id: str,
    item_id: str,
    updates: Dict[str, Any],
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID', 256)
    cid = _req_text(item_id, 'Fee catalog ID', 256)

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, name, amount, fee_type, category, is_active,
                           description, created_at, updated_at
                      FROM fee_catalog
                     WHERE id = %s FOR UPDATE
                    """,
                    (cid,),
                )
                row = cur.fetchone()
                if not row:
                    raise ValueError('Fee catalog item was not found.')
                existing = _map_catalog_row(dict(row))

                name = existing['name'] if 'name' not in updates else _req_text(updates['name'], 'Fee name')
                amount = existing['amount'] if 'amount' not in updates else _validate_amount(updates['amount'])
                fee_type = existing['feeType'] if 'feeType' not in updates else updates['feeType']
                if fee_type not in ('ONE_TIME', 'PER_SESSION'):
                    raise ValueError('Invalid fee type.')
                category = existing['category'] if 'category' not in updates else updates['category']
                if category not in ('COMPULSORY', 'OPTIONAL'):
                    raise ValueError('Invalid fee category.')
                is_active = existing['isActive'] if 'isActive' not in updates else updates['isActive']
                if not isinstance(is_active, bool):
                    raise ValueError('Active status must be true or false.')
                description = existing['description']
                if 'description' in updates:
                    desc_val = updates['description']
                    if desc_val is None:
                        description = ''
                    elif not isinstance(desc_val, str) or len(desc_val) > 5000:
                        raise ValueError('Description cannot exceed 5000 characters.')
                    else:
                        description = desc_val.strip()

                cur.execute(
                    """
                    UPDATE fee_catalog
                       SET name = %s, amount = %s, fee_type = %s,
                           category = %s, is_active = %s,
                           description = %s, updated_at = NOW()
                     WHERE id = %s
                     RETURNING id, name, amount, fee_type, category, is_active,
                               description, created_at, updated_at
                    """,
                    (name, amount, fee_type, category, is_active, description, cid),
                )
                item = _map_catalog_row(dict(cur.fetchone()))
                changed = [k for k in ('name', 'amount', 'feeType', 'category', 'isActive', 'description') if k in updates]
                write_fee_audit_log(
                    cur,
                    actor,
                    'FEE_CATALOG_UPDATED',
                    'FEE_CATALOG_ITEM',
                    cid,
                    {'changedFields': changed},
                    ip_address,
                )
            conn.commit()
            return item
        except Exception:
            conn.rollback()
            raise


def delete_fee_catalog_item(item_id: str, actor_user_id: str, ip_address: Optional[str] = None) -> Dict[str, Any]:
    cid = _req_text(item_id, 'Fee catalog ID', 256)
    actor = _req_text(actor_user_id, 'Actor user ID', 256)

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT id FROM fee_catalog WHERE id = %s FOR UPDATE', (cid,))
                if not cur.fetchone():
                    raise ValueError('Fee catalog item was not found.')
                cur.execute(
                    """
                    SELECT (
                      EXISTS (SELECT 1 FROM program_fee_schedule_items WHERE fee_catalog_item_id = %s)
                      OR EXISTS (SELECT 1 FROM student_fee_obligations WHERE fee_catalog_item_id = %s)
                    ) AS is_used
                    """,
                    (cid, cid),
                )
                is_used = bool(cur.fetchone()['is_used'])
                if is_used:
                    cur.execute('UPDATE fee_catalog SET is_active = FALSE, updated_at = NOW() WHERE id = %s', (cid,))
                    write_fee_audit_log(
                        cur,
                        actor,
                        'FEE_CATALOG_DEACTIVATED',
                        'FEE_CATALOG_ITEM',
                        cid,
                        {'reason': 'Item is referenced by a schedule or student obligation.'},
                        ip_address,
                    )
                    conn.commit()
                    return {'id': cid, 'deleted': False, 'deactivated': True}

                cur.execute('DELETE FROM fee_catalog WHERE id = %s', (cid,))
                write_fee_audit_log(
                    cur,
                    actor,
                    'FEE_CATALOG_DELETED',
                    'FEE_CATALOG_ITEM',
                    cid,
                    {'reason': 'Item had no schedule or student obligation references.'},
                    ip_address,
                )
            conn.commit()
            return {'id': cid, 'deleted': True, 'deactivated': False}
        except Exception:
            conn.rollback()
            raise


# ==================== PROGRAMME FEE SCHEDULES ====================


def _map_schedule_summary(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        'id': str(row['id']),
        'programmeId': str(row['programme_id']),
        'session': str(row['session']),
        'level': str(row['level']),
        'status': str(row['status']),
        'isActive': bool(row['is_active']),
        'createdAt': _iso(row['created_at']),
        'publishedAt': _iso(row.get('published_at')),
        'createdBy': str(row['created_by']),
        'itemCount': int(row['item_count']),
        'totalAmount': float(row['total_amount']),
    }


def _map_schedule_item(row: Dict[str, Any]) -> Dict[str, Any]:
    base_amount = float(row['base_amount_snapshot'])
    override = None if row['amount_override'] is None else float(row['amount_override'])
    return {
        'id': str(row['id']),
        'scheduleId': str(row['schedule_id']),
        'feeCatalogItemId': str(row['fee_catalog_item_id']),
        'baseAmountSnapshot': base_amount,
        'amountOverride': override,
        'effectiveAmount': override if override is not None else base_amount,
        'feeNameSnapshot': str(row['fee_name_snapshot']),
        'feeCategorySnapshot': row['fee_category_snapshot'],
        'feeTypeSnapshot': row['fee_type_snapshot'],
        'allocationPriority': int(row['allocation_priority']),
    }


def _validate_priority(val: Any) -> int:
    priority = 100 if val is None else val
    if isinstance(priority, bool) or not isinstance(priority, int) or priority < 0 or priority > 2147483647:
        raise ValueError('Allocation priority must be a non-negative whole number.')
    return priority


def _lock_draft_schedule(cur: Any, schedule_id: str) -> Dict[str, Any]:
    sid = _req_text(schedule_id, 'Schedule ID')
    cur.execute('SELECT id, status, is_active FROM program_fee_schedule WHERE id = %s FOR UPDATE', (sid,))
    schedule = cur.fetchone()
    if not schedule:
        raise ValueError('Fee schedule was not found.')
    if schedule['status'] != 'DRAFT':
        raise ValueError('Published schedules cannot be edited. Unpublish the schedule first.')
    return dict(schedule)


def list_program_fee_schedules(include_inactive: bool = False) -> List[Dict[str, Any]]:
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT s.id, s.programme_id, s.session, s.level, s.status,
                       s.is_active, s.created_at, s.published_at, s.created_by,
                       COUNT(si.id)::integer AS item_count,
                       COALESCE(SUM(COALESCE(si.amount_override, si.base_amount_snapshot)), 0)::numeric(12,2) AS total_amount
                  FROM program_fee_schedule s
                  LEFT JOIN program_fee_schedule_items si ON si.schedule_id = s.id
                 WHERE (%s::boolean = TRUE OR s.is_active = TRUE)
                 GROUP BY s.id
                 ORDER BY s.created_at DESC
                """,
                (include_inactive,),
            )
            return [_map_schedule_summary(dict(r)) for r in cur.fetchall()]


def get_program_fee_schedule(schedule_id: str) -> Dict[str, Any]:
    sid = _req_text(schedule_id, 'Schedule ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT s.id, s.programme_id, s.session, s.level, s.status,
                       s.is_active, s.created_at, s.published_at, s.created_by,
                       COUNT(si.id)::integer AS item_count,
                       COALESCE(SUM(COALESCE(si.amount_override, si.base_amount_snapshot)), 0)::numeric(12,2) AS total_amount
                  FROM program_fee_schedule s
                  LEFT JOIN program_fee_schedule_items si ON si.schedule_id = s.id
                 WHERE s.id = %s
                 GROUP BY s.id
                """,
                (sid,),
            )
            sched_row = cur.fetchone()
            if not sched_row:
                raise ValueError('Fee schedule was not found.')
            cur.execute(
                """
                SELECT * FROM program_fee_schedule_items
                 WHERE schedule_id = %s
                 ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END,
                          allocation_priority ASC, fee_name_snapshot ASC
                """,
                (sid,),
            )
            return {
                'schedule': _map_schedule_summary(dict(sched_row)),
                'items': [_map_schedule_item(dict(r)) for r in cur.fetchall()],
            }


def create_program_fee_schedule(
    programme_id: str,
    session: str,
    level: str,
    actor_user_id: str,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    pid = _req_text(programme_id, 'Programme ID')
    sess = _req_text(session, 'Academic session')
    lvl = _req_text(level, 'Level')
    sid = str(uuid.uuid4())

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                try:
                    cur.execute(
                        """
                        INSERT INTO program_fee_schedule (
                          id, programme_id, session, level, status, is_active, created_at, created_by
                        )
                        VALUES (%s, %s, %s, %s, 'DRAFT', TRUE, NOW(), %s)
                        """,
                        (sid, pid, sess, lvl, actor),
                    )
                except Exception as exc:
                    if getattr(exc, 'pgcode', None) == '23505':
                        raise ValueError('An active schedule already exists for this programme, session and level. Deactivate it before creating another.') from exc
                    raise
                write_fee_audit_log(
                    cur, actor, 'FEE_SCHEDULE_CREATED', 'PROGRAM_FEE_SCHEDULE', sid,
                    {'programmeId': pid, 'session': sess, 'level': lvl}, ip_address,
                )
            conn.commit()
            return {'id': sid}
        except Exception:
            conn.rollback()
            raise


def add_fee_schedule_item(
    schedule_id: str,
    fee_catalog_item_id: str,
    amount_override: Any,
    allocation_priority: Any,
    actor_user_id: str,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    sid = _req_text(schedule_id, 'Schedule ID')
    cat_id = _req_text(fee_catalog_item_id, 'Fee catalog item ID')
    override = None if amount_override is None else _validate_amount(amount_override, 'Amount override')
    priority = _validate_priority(allocation_priority)
    item_id = str(uuid.uuid4())

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                _lock_draft_schedule(cur, sid)
                cur.execute(
                    'SELECT id, name, amount, fee_type, category FROM fee_catalog WHERE id = %s AND is_active = TRUE FOR SHARE',
                    (cat_id,),
                )
                catalog = cur.fetchone()
                if not catalog:
                    raise ValueError('Active fee catalog item was not found.')
                base_amount = float(catalog['amount'])
                effective_amount = override if override is not None else base_amount
                cur.execute(
                    """
                    INSERT INTO program_fee_schedule_items (
                      id, schedule_id, fee_catalog_item_id, amount_override, base_amount_snapshot,
                      fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        item_id, sid, cat_id, override, base_amount,
                        catalog['name'], catalog['category'], catalog['fee_type'], priority,
                    ),
                )
                write_fee_audit_log(
                    cur, actor, 'FEE_SCHEDULE_ITEM_ADDED', 'PROGRAM_FEE_SCHEDULE', sid,
                    {
                        'scheduleItemId': item_id,
                        'feeCatalogItemId': cat_id,
                        'baseAmountSnapshot': base_amount,
                        'amountOverride': override,
                        'effectiveAmount': effective_amount,
                        'allocationPriority': priority,
                    },
                    ip_address,
                )
            conn.commit()
            return {'id': item_id, 'effectiveAmount': effective_amount}
        except Exception:
            conn.rollback()
            raise


def update_fee_schedule_item(
    schedule_id: str,
    item_id: str,
    updates: Dict[str, Any],
    actor_user_id: str,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    sid = _req_text(schedule_id, 'Schedule ID')
    iid = _req_text(item_id, 'Schedule item ID')
    has_override = 'amountOverride' in updates
    has_priority = updates.get('allocationPriority') is not None
    req_override = None
    if has_override:
        req_override = None if updates['amountOverride'] is None else _validate_amount(updates['amountOverride'], 'Amount override')
    req_priority = _validate_priority(int(updates['allocationPriority'])) if has_priority else None

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                _lock_draft_schedule(cur, sid)
                cur.execute(
                    """
                    SELECT id, base_amount_snapshot, amount_override, allocation_priority
                      FROM program_fee_schedule_items
                     WHERE id = %s AND schedule_id = %s FOR UPDATE
                    """,
                    (iid, sid),
                )
                existing = cur.fetchone()
                if not existing:
                    raise ValueError('Schedule item was not found.')

                amount_override = req_override if has_override else (None if existing['amount_override'] is None else float(existing['amount_override']))
                priority = req_priority if has_priority else int(existing['allocation_priority'])
                cur.execute(
                    'UPDATE program_fee_schedule_items SET amount_override = %s, allocation_priority = %s WHERE id = %s AND schedule_id = %s',
                    (amount_override, priority, iid, sid),
                )
                effective_amount = amount_override if amount_override is not None else float(existing['base_amount_snapshot'])
                write_fee_audit_log(
                    cur, actor, 'FEE_SCHEDULE_ITEM_UPDATED', 'PROGRAM_FEE_SCHEDULE', sid,
                    {
                        'scheduleItemId': iid,
                        'amountOverride': amount_override,
                        'allocationPriority': priority,
                        'effectiveAmount': effective_amount,
                        'changedAmountOverride': has_override,
                        'changedAllocationPriority': has_priority,
                    },
                    ip_address,
                )
            conn.commit()
            return {'id': iid, 'effectiveAmount': effective_amount}
        except Exception:
            conn.rollback()
            raise


def remove_fee_schedule_item(
    schedule_id: str,
    item_id: str,
    actor_user_id: str,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    sid = _req_text(schedule_id, 'Schedule ID')
    iid = _req_text(item_id, 'Schedule item ID')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                _lock_draft_schedule(cur, sid)
                cur.execute(
                    'DELETE FROM program_fee_schedule_items WHERE id = %s AND schedule_id = %s RETURNING id, fee_catalog_item_id',
                    (iid, sid),
                )
                deleted = cur.fetchone()
                if not deleted:
                    raise ValueError('Schedule item was not found.')
                write_fee_audit_log(
                    cur, actor, 'FEE_SCHEDULE_ITEM_REMOVED', 'PROGRAM_FEE_SCHEDULE', sid,
                    {'scheduleItemId': iid, 'feeCatalogItemId': deleted['fee_catalog_item_id']},
                    ip_address,
                )
            conn.commit()
            return {'id': iid, 'removed': True}
        except Exception:
            conn.rollback()
            raise


def clone_program_fee_schedule(
    source_schedule_id: str,
    programme_id: Optional[str],
    session: Optional[str],
    level: Optional[str],
    actor_user_id: str,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    src_id = _req_text(source_schedule_id, 'Source schedule ID')
    new_id = str(uuid.uuid4())

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT id, programme_id, session, level FROM program_fee_schedule WHERE id = %s FOR SHARE', (src_id,))
                src = cur.fetchone()
                if not src:
                    raise ValueError('Source fee schedule was not found.')

                pid = _req_text(programme_id, 'Programme ID') if programme_id else str(src['programme_id'])
                sess = _req_text(session, 'Academic session') if session else str(src['session'])
                lvl = _req_text(level, 'Level') if level else str(src['level'])

                cur.execute(
                    """
                    INSERT INTO program_fee_schedule (
                      id, programme_id, session, level, status, is_active, created_at, created_by
                    )
                    VALUES (%s, %s, %s, %s, 'DRAFT', FALSE, NOW(), %s)
                    """,
                    (new_id, pid, sess, lvl, actor),
                )
                cur.execute(
                    """
                    INSERT INTO program_fee_schedule_items (
                      id, schedule_id, fee_catalog_item_id, amount_override, base_amount_snapshot,
                      fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
                    )
                    SELECT gen_random_uuid()::text, %s, fee_catalog_item_id, amount_override, base_amount_snapshot,
                           fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
                      FROM program_fee_schedule_items
                     WHERE schedule_id = %s
                    """,
                    (new_id, src_id),
                )
                write_fee_audit_log(
                    cur, actor, 'FEE_SCHEDULE_CLONED', 'PROGRAM_FEE_SCHEDULE', new_id,
                    {'sourceScheduleId': src_id, 'programmeId': pid, 'session': sess, 'level': lvl, 'isActive': False},
                    ip_address,
                )
            conn.commit()
            return {'id': new_id, 'isActive': False}
        except Exception:
            conn.rollback()
            raise


def publish_program_fee_schedule(schedule_id: str, actor_user_id: str, ip_address: Optional[str] = None) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    sid = _req_text(schedule_id, 'Schedule ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT id, status, is_active FROM program_fee_schedule WHERE id = %s FOR UPDATE', (sid,))
                row = cur.fetchone()
                if not row:
                    raise ValueError('Fee schedule was not found.')
                if not row['is_active']:
                    raise ValueError('Activate the schedule before publishing it.')
                if row['status'] == 'PUBLISHED':
                    raise ValueError('This fee schedule is already published.')
                cur.execute('SELECT COUNT(*)::integer AS item_count FROM program_fee_schedule_items WHERE schedule_id = %s', (sid,))
                if int(cur.fetchone()['item_count']) < 1:
                    raise ValueError('Add at least one fee item before publishing the schedule.')
                cur.execute("UPDATE program_fee_schedule SET status = 'PUBLISHED', published_at = NOW() WHERE id = %s", (sid,))
                write_fee_audit_log(
                    cur, actor, 'FEE_SCHEDULE_PUBLISHED', 'PROGRAM_FEE_SCHEDULE', sid, {'status': 'PUBLISHED'}, ip_address
                )
            conn.commit()
            return {'id': sid, 'status': 'PUBLISHED'}
        except Exception:
            conn.rollback()
            raise


def unpublish_program_fee_schedule(schedule_id: str, actor_user_id: str, ip_address: Optional[str] = None) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    sid = _req_text(schedule_id, 'Schedule ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT id, status FROM program_fee_schedule WHERE id = %s FOR UPDATE', (sid,))
                row = cur.fetchone()
                if not row:
                    raise ValueError('Fee schedule was not found.')
                if row['status'] != 'PUBLISHED':
                    raise ValueError('Only published schedules can be unpublished.')
                cur.execute("UPDATE program_fee_schedule SET status = 'DRAFT', published_at = NULL WHERE id = %s", (sid,))
                write_fee_audit_log(
                    cur, actor, 'FEE_SCHEDULE_UNPUBLISHED', 'PROGRAM_FEE_SCHEDULE', sid, {'status': 'DRAFT'}, ip_address
                )
            conn.commit()
            return {'id': sid, 'status': 'DRAFT'}
        except Exception:
            conn.rollback()
            raise


def set_fee_schedule_active(schedule_id: str, active: bool, actor_user_id: str, ip_address: Optional[str] = None) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    sid = _req_text(schedule_id, 'Schedule ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT id, status, is_active FROM program_fee_schedule WHERE id = %s FOR UPDATE', (sid,))
                row = cur.fetchone()
                if not row:
                    raise ValueError('Fee schedule was not found.')
                if bool(row['is_active']) == active:
                    raise ValueError('This schedule is already active.' if active else 'This schedule is already inactive.')
                if active and row['status'] != 'DRAFT':
                    raise ValueError('An inactive schedule must be a draft before it can be activated.')
                if not active:
                    cur.execute(
                        "UPDATE program_fee_schedule SET is_active = FALSE, status = 'DRAFT', published_at = NULL WHERE id = %s",
                        (sid,),
                    )
                else:
                    try:
                        cur.execute('UPDATE program_fee_schedule SET is_active = TRUE WHERE id = %s', (sid,))
                    except Exception as exc:
                        if getattr(exc, 'pgcode', None) == '23505':
                            raise ValueError('Another active schedule already exists for this programme, session and level. Deactivate it first.') from exc
                        raise
                write_fee_audit_log(
                    cur,
                    actor,
                    'FEE_SCHEDULE_ACTIVATED' if active else 'FEE_SCHEDULE_DEACTIVATED',
                    'PROGRAM_FEE_SCHEDULE',
                    sid,
                    {'isActive': active, 'status': 'DRAFT'},
                    ip_address,
                )
            conn.commit()
            return {'id': sid, 'isActive': active}
        except Exception:
            conn.rollback()
            raise


# ==================== STUDENT OBLIGATIONS & PAYMENTS ====================


def get_student_fees_pg(student_id: str) -> List[Dict[str, Any]]:
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, student_id, programme_id, session, level, fee_catalog_item_id,
                       fee_name_snapshot, fee_type_snapshot, fee_category_snapshot,
                       allocation_priority_snapshot, amount_due, amount_paid, balance,
                       status, due_date, source, generated_at
                  FROM student_fee_obligations
                 WHERE student_id = %s
                 ORDER BY session DESC, allocation_priority_snapshot ASC, generated_at ASC, id ASC
                """,
                (student_id,),
            )
            return [dict(r) for r in cur.fetchall()]


def get_student_payment_history_pg(student_id: str) -> Dict[str, List[Dict[str, Any]]]:
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT p.id, p.receipt_number, p.student_id, p.amount, p.method,
                       p.recorded_by, p.recorded_at, p.notes, p.session,
                       p.allocation_category, p.fee_catalog_item_id
                  FROM student_payments p
                 WHERE p.student_id = %s
                 ORDER BY p.recorded_at DESC, p.id DESC
                """,
                (student_id,),
            )
            payments = [dict(r) for r in cur.fetchall()]
            cur.execute(
                """
                SELECT a.id, a.payment_id, a.obligation_id, a.fee_catalog_item_id,
                       a.fee_name_snapshot, a.fee_category_snapshot, a.amount_allocated
                  FROM student_payment_allocations a
                  INNER JOIN student_payments p ON p.id = a.payment_id
                 WHERE p.student_id = %s
                 ORDER BY p.recorded_at DESC, a.id ASC
                """,
                (student_id,),
            )
            allocations = [dict(r) for r in cur.fetchall()]
            return {'payments': payments, 'allocations': allocations}


def _make_receipt_number() -> str:
    day = datetime.now(timezone.utc).strftime('%Y%m%d')
    suffix = uuid.uuid4().hex[:10].upper()
    return f'EDO-FEE-{day}-{suffix}'


def record_fee_payment(
    student_id: str,
    amount: Any,
    method: str,
    recorded_by: str,
    idempotency_key: str,
    notes: Optional[str] = None,
    session: Optional[str] = None,
    ip_address: Optional[str] = None,
    allocation_category: Optional[str] = None,
    fee_catalog_item_id: Optional[str] = None,
) -> Dict[str, Any]:
    sid = (student_id or '').strip()
    rec_by = (recorded_by or '').strip()
    meth = (method or '').strip()
    idem = (idempotency_key or '').strip()
    clean_amount = _validate_amount(amount, 'Payment amount')

    if not sid or not rec_by or not meth or not idem:
        raise ValueError('Student, payment method, recording user and idempotency key are required.')
    if len(idem) > 200:
        raise ValueError('Idempotency key is too long.')
    alloc_cat = allocation_category
    if alloc_cat is not None and alloc_cat not in ('COMPULSORY', 'OPTIONAL'):
        raise ValueError('Payment category must be COMPULSORY or OPTIONAL.')
    fee_cat_id = (fee_catalog_item_id or '').strip() or None
    if fee_cat_id and len(fee_cat_id) > 256:
        raise ValueError('Fee item ID is too long.')
    if alloc_cat and fee_cat_id:
        raise ValueError('Select either a payment category or an individual fee item, not both.')

    clean_notes = notes.strip() if isinstance(notes, str) and notes.strip() else None
    clean_session = session.strip() if isinstance(session, str) and session.strip() else None

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, receipt_number, student_id, amount, method, recorded_by,
                           recorded_at, notes, session, allocation_category, fee_catalog_item_id
                      FROM student_payments
                     WHERE idempotency_key = %s
                    """,
                    (idem,),
                )
                existing = cur.fetchone()
                if existing:
                    same = (
                        existing['student_id'] == sid
                        and _money(existing['amount']) == clean_amount
                        and existing['method'] == meth
                        and existing['recorded_by'] == rec_by
                        and (existing['notes'] or None) == clean_notes
                        and (existing['session'] or None) == clean_session
                        and (existing['allocation_category'] or None) == alloc_cat
                        and (existing['fee_catalog_item_id'] or None) == fee_cat_id
                    )
                    if not same:
                        raise ValueError('This idempotency key has already been used for a different payment request.')
                    cur.execute(
                        """
                        SELECT obligation_id, fee_catalog_item_id, fee_name_snapshot,
                               fee_category_snapshot, amount_allocated
                          FROM student_payment_allocations
                         WHERE payment_id = %s
                         ORDER BY id
                        """,
                        (existing['id'],),
                    )
                    alloc_rows = cur.fetchall()
                    conn.commit()
                    return {
                        'id': existing['id'],
                        'receiptNumber': existing['receipt_number'],
                        'studentId': existing['student_id'],
                        'amount': _money(existing['amount']),
                        'method': existing['method'],
                        'recordedBy': existing['recorded_by'],
                        'recordedAt': _iso(existing['recorded_at']),
                        'allocations': [
                            {
                                'obligationId': r['obligation_id'],
                                'feeCatalogItemId': r['fee_catalog_item_id'],
                                'feeName': r['fee_name_snapshot'],
                                'category': r['fee_category_snapshot'],
                                'amountAllocated': _money(r['amount_allocated']),
                            }
                            for r in alloc_rows
                        ],
                    }

                cur.execute(
                    """
                    SELECT id, fee_catalog_item_id, fee_name_snapshot, fee_category_snapshot,
                           allocation_priority_snapshot, amount_due, amount_paid, balance, due_date, generated_at
                      FROM student_fee_obligations
                     WHERE student_id = %s AND balance > 0
                       AND (%s::text IS NULL OR fee_category_snapshot = %s)
                       AND (%s::text IS NULL OR fee_catalog_item_id = %s)
                     ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END ASC,
                              allocation_priority_snapshot ASC, due_date ASC NULLS LAST,
                              generated_at ASC, id ASC
                     FOR UPDATE
                    """,
                    (sid, alloc_cat, alloc_cat, fee_cat_id, fee_cat_id),
                )
                obligations = cur.fetchall()
                total_outstanding = round(sum(_money(r['balance']) for r in obligations), 2)
                if clean_amount > total_outstanding:
                    raise ValueError(f"Payment exceeds the student's outstanding balance of {total_outstanding:.2f}.")
                if total_outstanding <= 0:
                    raise ValueError('This student has no outstanding fee obligations.')

                payment_id = str(uuid.uuid4())
                receipt_number = _make_receipt_number()
                recorded_at = datetime.now(timezone.utc)
                cur.execute(
                    """
                    INSERT INTO student_payments (
                      id, receipt_number, idempotency_key, student_id, amount, method,
                      recorded_by, recorded_at, notes, session, allocation_category, fee_catalog_item_id
                    )
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    RETURNING id
                    """,
                    (
                        payment_id, receipt_number, idem, sid, clean_amount, meth, rec_by,
                        recorded_at.isoformat(), clean_notes, clean_session, alloc_cat, fee_cat_id,
                    ),
                )
                if cur.rowcount != 1:
                    raise ValueError('Payment record could not be created.')

                remaining = clean_amount
                allocations: List[Dict[str, Any]] = []
                for ob in obligations:
                    if remaining <= 0:
                        break
                    balance = _money(ob['balance'])
                    allocated = round(min(balance, remaining) * 100) / 100
                    if allocated <= 0:
                        continue
                    new_paid = round((_money(ob['amount_paid']) + allocated) * 100) / 100
                    new_balance = round((balance - allocated) * 100) / 100
                    status = 'PAID' if new_balance == 0 else ('PARTIALLY_PAID' if new_paid > 0 else 'UNPAID')

                    cur.execute(
                        'UPDATE student_fee_obligations SET amount_paid = %s, balance = %s, status = %s WHERE id = %s',
                        (new_paid, new_balance, status, ob['id']),
                    )
                    cur.execute(
                        """
                        INSERT INTO student_payment_allocations (
                          id, payment_id, obligation_id, fee_catalog_item_id,
                          fee_name_snapshot, fee_category_snapshot, amount_allocated
                        )
                        VALUES (%s,%s,%s,%s,%s,%s,%s)
                        """,
                        (
                            str(uuid.uuid4()), payment_id, ob['id'], ob['fee_catalog_item_id'],
                            ob['fee_name_snapshot'], ob['fee_category_snapshot'], allocated,
                        ),
                    )
                    allocations.append({
                        'obligationId': ob['id'],
                        'feeCatalogItemId': ob['fee_catalog_item_id'],
                        'feeName': ob['fee_name_snapshot'],
                        'category': ob['fee_category_snapshot'],
                        'amountAllocated': allocated,
                    })
                    remaining = round((remaining - allocated) * 100) / 100

                if remaining != 0:
                    raise ValueError('Payment allocation did not balance. Transaction cancelled.')

                write_fee_audit_log(
                    cur, rec_by, 'PAYMENT_RECORDED', 'STUDENT_PAYMENT', payment_id,
                    {
                        'receiptNumber': receipt_number,
                        'amount': clean_amount,
                        'method': meth,
                        'allocationCategory': alloc_cat,
                        'feeCatalogItemId': fee_cat_id,
                        'allocationCount': len(allocations),
                        'allocations': [
                            {
                                'obligationId': a['obligationId'],
                                'feeCatalogItemId': a['feeCatalogItemId'],
                                'amountAllocated': a['amountAllocated'],
                                'category': a['category'],
                            }
                            for a in allocations
                        ],
                    },
                    ip_address,
                )
            conn.commit()
            return {
                'id': payment_id,
                'receiptNumber': receipt_number,
                'studentId': sid,
                'amount': clean_amount,
                'method': meth,
                'recordedBy': rec_by,
                'recordedAt': _iso(recorded_at),
                'allocations': allocations,
            }
        except Exception as exc:
            conn.rollback()
            if getattr(exc, 'pgcode', None) == '23505':
                raise ValueError('This payment request may already have been processed. Check its idempotency key before retrying.') from exc
            raise


def generate_student_fee_obligations(
    student_id: str,
    programme_id: str,
    session: str,
    level: str,
    source: str,
    actor_user_id: str,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    actor = _req_text(actor_user_id, 'Actor user ID')
    sid = _req_text(student_id, 'Student ID')
    pid = _req_text(programme_id, 'Programme ID')
    sess = _req_text(session, 'Academic session')
    lvl = _req_text(level, 'Student level')
    if source not in ('ADMISSION', 'NEW_SESSION'):
        raise ValueError('Invalid obligation generation source.')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id FROM program_fee_schedule
                     WHERE programme_id = %s AND session = %s AND level = %s
                       AND status = 'PUBLISHED' AND is_active = TRUE
                     FOR SHARE
                    """,
                    (pid, sess, lvl),
                )
                sched = cur.fetchone()
                if not sched:
                    raise ValueError('No active published fee schedule exists for this programme, session and level.')
                fee_cond = '' if source == 'ADMISSION' else "AND item.fee_type_snapshot = 'PER_SESSION'"
                cur.execute(
                    f"""
                    SELECT COUNT(*)::integer AS candidate_count
                      FROM program_fee_schedule_items AS item
                     WHERE item.schedule_id = %s {fee_cond}
                    """,
                    (sched['id'],),
                )
                candidate_count = int(cur.fetchone()['candidate_count'])
                if candidate_count < 1:
                    raise ValueError(
                        'The published schedule has no fee items.'
                        if source == 'ADMISSION'
                        else 'The published schedule has no per-session fee items for this session.'
                    )

                cur.execute(
                    f"""
                    INSERT INTO student_fee_obligations (
                      id, student_id, programme_id, session, level, fee_catalog_item_id,
                      fee_name_snapshot, fee_category_snapshot, fee_type_snapshot,
                      allocation_priority_snapshot, amount_due, amount_paid, balance,
                      status, due_date, source, generated_at
                    )
                    SELECT gen_random_uuid()::text, %s, %s, %s, %s, item.fee_catalog_item_id,
                           item.fee_name_snapshot, item.fee_category_snapshot, item.fee_type_snapshot,
                           item.allocation_priority, COALESCE(item.amount_override, item.base_amount_snapshot),
                           0, COALESCE(item.amount_override, item.base_amount_snapshot),
                           'UNPAID', NULL, %s, NOW()
                      FROM program_fee_schedule_items AS item
                     WHERE item.schedule_id = %s {fee_cond}
                     ON CONFLICT DO NOTHING
                     RETURNING id, amount_due
                    """,
                    (sid, pid, sess, lvl, source, sched['id']),
                )
                inserted = cur.fetchall()
                obligation_ids = [r['id'] for r in inserted]
                total_amount = round(sum(float(r['amount_due']) for r in inserted), 2)
                generated_count = len(inserted)
                skipped_count = candidate_count - generated_count

                if generated_count > 0:
                    write_fee_audit_log(
                        cur, actor, 'STUDENT_FEE_OBLIGATIONS_GENERATED', 'STUDENT', sid,
                        {
                            'scheduleId': sched['id'],
                            'programmeId': pid,
                            'session': sess,
                            'level': lvl,
                            'source': source,
                            'generatedCount': generated_count,
                            'skippedCount': skipped_count,
                            'totalAmount': total_amount,
                        },
                        ip_address,
                    )
            conn.commit()
            return {
                'studentId': sid,
                'scheduleId': sched['id'],
                'session': sess,
                'source': source,
                'generatedCount': generated_count,
                'skippedCount': skipped_count,
                'totalAmount': total_amount,
                'obligationIds': obligation_ids,
            }
        except Exception:
            conn.rollback()
            raise


def activate_admission_fee_obligations(
    application_id: str,
    student_id: str,
    programme_id: str,
    session: str,
    level: str,
    activated_by: str,
    ip_address: Optional[str] = None,
) -> Dict[str, Any]:
    app_id = _req_text(application_id, 'Application ID', 200)
    sid = _req_text(student_id, 'Student ID', 200)
    pid = _req_text(programme_id, 'Programme ID', 200)
    sess = _req_text(session, 'Academic session', 200)
    lvl = _req_text(level, 'Student level', 200)
    actor = _req_text(activated_by, 'Activating user ID', 200)
    ip_addr = (ip_address or '').strip() or None

    with get_pg_connection() as lock_conn:
        if lock_conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        lock_acquired = False
        try:
            with lock_conn.cursor() as lcur:
                lcur.execute('SELECT pg_advisory_lock(hashtextextended(%s, 0))', (app_id,))
                lock_acquired = True
            lock_conn.commit()

            already_completed = False
            with get_pg_connection() as conn:
                if conn is None:
                    raise RuntimeError('PostgreSQL is not configured.')
                try:
                    with conn.cursor(cursor_factory=RealDictCursor) as cur:
                        cur.execute(
                            """
                            INSERT INTO admission_fee_activation_ledger (
                              application_id, student_id, programme_id, academic_session, level, status, activated_by
                            )
                            VALUES (%s,%s,%s,%s,%s,'PENDING',%s)
                            ON CONFLICT (application_id) DO NOTHING
                            """,
                            (app_id, sid, pid, sess, lvl, actor),
                        )
                        cur.execute(
                            """
                            SELECT application_id, student_id, programme_id, academic_session, level, status
                              FROM admission_fee_activation_ledger
                             WHERE application_id = %s FOR UPDATE
                            """,
                            (app_id,),
                        )
                        row = cur.fetchone()
                        if not row:
                            raise RuntimeError('Admission activation ledger record could not be loaded.')
                        if (
                            row['student_id'] != sid
                            or row['programme_id'] != pid
                            or row['academic_session'] != sess
                            or row['level'] != lvl
                        ):
                            raise ValueError('Admission activation details do not match the existing ledger record.')
                        if row['status'] == 'COMPLETED':
                            already_completed = True
                        else:
                            cur.execute(
                                """
                                UPDATE admission_fee_activation_ledger
                                   SET status = 'PENDING', attempts = attempts + 1, last_error = NULL, updated_at = NOW()
                                 WHERE application_id = %s
                                """,
                                (app_id,),
                            )
                            write_fee_audit_log(
                                cur, actor, 'ADMISSION_FEE_ACTIVATION_STARTED', 'ADMISSION_FEE_ACTIVATION', app_id,
                                {'studentId': sid, 'programmeId': pid, 'session': sess, 'level': lvl},
                                ip_addr,
                            )
                    conn.commit()
                except Exception:
                    conn.rollback()
                    raise

            if already_completed:
                return {
                    'applicationId': app_id,
                    'studentId': sid,
                    'status': 'COMPLETED',
                    'alreadyCompleted': True,
                    'obligations': None,
                }

            try:
                obligations = generate_student_fee_obligations(sid, pid, sess, lvl, 'ADMISSION', actor, ip_addr)
            except Exception as exc:
                with get_pg_connection() as fconn:
                    if fconn is not None:
                        try:
                            with fconn.cursor() as fcur:
                                fcur.execute(
                                    """
                                    UPDATE admission_fee_activation_ledger
                                       SET status = 'FAILED', last_error = %s, completed_at = NULL, updated_at = NOW()
                                     WHERE application_id = %s
                                    """,
                                    ('FEE_OBLIGATION_GENERATION_FAILED', app_id),
                                )
                                write_fee_audit_log(
                                    fcur, actor, 'ADMISSION_FEE_ACTIVATION_FAILED', 'ADMISSION_FEE_ACTIVATION', app_id,
                                    {'studentId': sid, 'errorCode': 'FEE_OBLIGATION_GENERATION_FAILED'},
                                    ip_addr,
                                )
                            fconn.commit()
                        except Exception:
                            fconn.rollback()
                raise RuntimeError('Fee obligation generation failed. The admission activation is recorded for retry.') from exc

            with get_pg_connection() as cconn:
                if cconn is not None:
                    try:
                        with cconn.cursor() as ccur:
                            ccur.execute(
                                """
                                UPDATE admission_fee_activation_ledger
                                   SET status = 'COMPLETED', last_error = NULL, completed_at = NOW(), updated_at = NOW()
                                 WHERE application_id = %s AND status = 'PENDING'
                                """,
                                (app_id,),
                            )
                            if ccur.rowcount != 1:
                                raise RuntimeError('Admission activation could not be marked as completed.')
                            write_fee_audit_log(
                                ccur, actor, 'ADMISSION_FEE_ACTIVATION_COMPLETED', 'ADMISSION_FEE_ACTIVATION', app_id,
                                {
                                    'studentId': sid,
                                    'programmeId': pid,
                                    'session': sess,
                                    'level': lvl,
                                    'generatedCount': obligations['generatedCount'],
                                    'skippedCount': obligations['skippedCount'],
                                    'totalAmount': obligations['totalAmount'],
                                },
                                ip_addr,
                            )
                        cconn.commit()
                    except Exception:
                        cconn.rollback()
                        raise

            return {
                'applicationId': app_id,
                'studentId': sid,
                'status': 'COMPLETED',
                'alreadyCompleted': False,
                'obligations': obligations,
            }
        finally:
            if lock_acquired:
                try:
                    with lock_conn.cursor() as ucur:
                        ucur.execute('SELECT pg_advisory_unlock(hashtextextended(%s, 0))', (app_id,))
                    lock_conn.commit()
                except Exception:
                    pass


def list_retryable_admission_fee_activations(limit: int = 50) -> List[Dict[str, Any]]:
    safe_limit = min(max(int(limit), 1), 200) if isinstance(limit, int) or str(limit).isdigit() else 50
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT application_id AS "applicationId", student_id AS "studentId",
                       programme_id AS "programmeId", academic_session AS "academicSession",
                       level, status, attempts, last_error AS "lastError", activated_at AS "activatedAt"
                  FROM admission_fee_activation_ledger
                 WHERE status IN ('PENDING', 'FAILED')
                 ORDER BY created_at ASC
                 LIMIT %s
                """,
                (safe_limit,),
            )
            rows = []
            for r in cur.fetchall():
                d = dict(r)
                d['attempts'] = int(d['attempts'])
                d['activatedAt'] = _iso(d.get('activatedAt'))
                rows.append(d)
            return rows
