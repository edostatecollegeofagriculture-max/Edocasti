import math
import os
from typing import Any, Dict, Optional

import jwt
from flask import Blueprint, g, jsonify, request

from backend.auth import JWT_SECRET, require_roles
from backend.db import db
from backend.services.fees import (
    add_fee_schedule_item,
    clone_program_fee_schedule,
    create_fee_catalog_item,
    create_program_fee_schedule,
    delete_fee_catalog_item,
    get_program_fee_schedule,
    get_student_fees_pg,
    get_student_payment_history_pg,
    list_fee_catalog_items,
    list_program_fee_schedules,
    publish_program_fee_schedule,
    record_fee_payment,
    remove_fee_schedule_item,
    set_fee_schedule_active,
    unpublish_program_fee_schedule,
    update_fee_catalog_item,
    update_fee_schedule_item,
)

fees_bp = Blueprint('fees', __name__)

MANAGERS = ('BURSAR',)
VIEW_ROLES = (
    'SUPER_ADMIN',
    'BURSAR',
    'INSTITUTION_ADMIN',
    'RECTOR',
    'REGISTRAR',
    'ADMISSIONS_OFFICER',
    'HOD',
    'LECTURER',
    'EXAM_OFFICER',
)


def _client_ip() -> str:
    return request.headers.get('X-Forwarded-For', request.remote_addr or 'unknown').split(',')[0].strip()


@fees_bp.before_request
def _fees_guard():
    if request.method == 'OPTIONS':
        return None

    auth_header = request.headers.get('Authorization', '')
    token = auth_header[7:] if auth_header.startswith('Bearer ') else ''
    if not token:
        return jsonify({'success': False, 'message': 'Authentication required. No token provided.'}), 401

    try:
        decoded = jwt.decode(token, JWT_SECRET, algorithms=['HS256'])
        user_id = decoded.get('sub')
        user = next((u for u in db.get_state().get('users', []) if u.get('id') == user_id), None)
        if not user:
            return jsonify({'success': False, 'message': 'User record not found.'}), 401
        if not user.get('isActive', True):
            return jsonify({'success': False, 'message': 'User account is deactivated. Contact administrator.'}), 403
        if user.get('isLocked', False):
            return jsonify({'success': False, 'message': 'User account is locked due to security policy.'}), 403
        g.current_user = user
    except Exception:
        return jsonify({'success': False, 'message': 'Invalid or expired token.'}), 401

    if os.environ.get('FEE_MANAGEMENT_ENABLED') != 'true':
        return jsonify({
            'success': False,
            'code': 'FEE_MANAGEMENT_DISABLED',
            'message': 'The fee management system is not currently available.',
        }), 503

    return None


def _handle_fee_error(exc: Exception):
    msg = str(exc) or ''
    if 'Authentication required' in msg:
        return jsonify({'success': False, 'message': 'Authentication is required.'}), 401
    if 'not permitted' in msg or 'only access your own' in msg:
        return jsonify({'success': False, 'message': 'You are not permitted to access this fee record.'}), 403
    if (
        'required' in msg
        or 'must be' in msg
        or 'too long' in msg
        or 'cannot' in msg
        or msg.startswith('Invalid ')
    ):
        return jsonify({'success': False, 'message': msg}), 400
    if 'not found' in msg or 'was not found' in msg:
        return jsonify({'success': False, 'message': msg}), 404
    if 'already' in msg or 'published' in msg or 'active schedule' in msg:
        return jsonify({'success': False, 'message': msg}), 409
    return jsonify({'success': False, 'message': 'The fee operation could not be completed.'}), 500


def _body_object() -> Dict[str, Any]:
    raw = request.get_json(silent=True)
    if not isinstance(raw, dict):
        raise ValueError('A valid request body is required.')
    return raw


def _req_string(val: Any, field: str) -> str:
    if not isinstance(val, str) or not val.strip():
        raise ValueError(f'{field} is required.')
    s = val.strip()
    if len(s) > 256:
        raise ValueError(f'{field} is too long.')
    return s


def _req_amount(val: Any) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError('Amount must be positive and have no more than two decimal places.')
    num = float(val)
    if not math.isfinite(num) or num <= 0 or round(num * 100) != num * 100:
        raise ValueError('Amount must be positive and have no more than two decimal places.')
    return num


def _optional_bool(val: Any, default: bool = False) -> bool:
    if val is None:
        return default
    if val is True or val == 'true':
        return True
    if val is False or val == 'false':
        return False
    raise ValueError('Expected a true or false value.')


def _validate_programme_exists(programme_id: Any) -> str:
    pid = _req_string(programme_id, 'Programme ID')
    if not any(p.get('id') == pid for p in db.get_state().get('programmes', [])):
        raise ValueError('Selected programme was not found.')
    return pid


def _resolve_student_id(requested_student_id: Optional[str] = None) -> str:
    user = g.current_user
    if user.get('role') == 'STUDENT':
        student = next((s for s in db.get_state().get('students', []) if s.get('userId') == user.get('id')), None)
        if not student:
            raise ValueError('Student record was not found.')
        if requested_student_id and requested_student_id != student['id']:
            raise ValueError('You can only access your own fee records.')
        return student['id']
    if user.get('role') not in VIEW_ROLES:
        raise ValueError('You are not permitted to view fee records.')
    return _req_string(requested_student_id, 'Student ID')


@fees_bp.get('/catalog')
@require_roles(*VIEW_ROLES)
def get_fee_catalog():
    try:
        include_inactive = _optional_bool(request.args.get('includeInactive'))
        if include_inactive and g.current_user.get('role') not in VIEW_ROLES:
            return jsonify({'success': False, 'message': 'You cannot view inactive fee items.'}), 403
        items = list_fee_catalog_items(include_inactive)
        return jsonify({'success': True, 'items': items})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.post('/catalog')
@require_roles(*MANAGERS)
def post_fee_catalog():
    try:
        body = _body_object()
        item = create_fee_catalog_item(
            actor_user_id=g.current_user['id'],
            name=_req_string(body.get('name'), 'Fee name'),
            amount=_req_amount(body.get('amount')),
            fee_type=_req_string(body.get('feeType'), 'Fee type'),
            category=_req_string(body.get('category'), 'Fee category'),
            description=body.get('description') if isinstance(body.get('description'), str) else None,
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'item': item}), 201
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.patch('/catalog/<item_id>')
@require_roles(*MANAGERS)
def patch_fee_catalog(item_id: str):
    try:
        body = _body_object()
        cid = _req_string(item_id, 'Fee catalog ID')
        updates: Dict[str, Any] = {}
        for field in ('name', 'amount', 'feeType', 'category', 'isActive', 'description'):
            if field in body:
                updates[field] = body[field]
        if 'amount' in updates:
            updates['amount'] = _req_amount(updates['amount'])
        item = update_fee_catalog_item(g.current_user['id'], cid, updates, _client_ip())
        return jsonify({'success': True, 'item': item})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.delete('/catalog/<item_id>')
@require_roles(*MANAGERS)
def delete_fee_catalog(item_id: str):
    try:
        result = delete_fee_catalog_item(_req_string(item_id, 'Fee catalog ID'), g.current_user['id'], _client_ip())
        return jsonify({'success': True, 'result': result})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.get('/schedules')
@require_roles(*VIEW_ROLES)
def get_fee_schedules():
    try:
        include_inactive = _optional_bool(request.args.get('includeInactive'))
        schedules = list_program_fee_schedules(include_inactive)
        return jsonify({'success': True, 'schedules': schedules})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.get('/schedules/<schedule_id>')
@require_roles(*VIEW_ROLES)
def get_fee_schedule_detail(schedule_id: str):
    try:
        result = get_program_fee_schedule(_req_string(schedule_id, 'Schedule ID'))
        return jsonify({'success': True, **result})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.post('/schedules')
@require_roles(*MANAGERS)
def post_fee_schedule():
    try:
        body = _body_object()
        result = create_program_fee_schedule(
            programme_id=_validate_programme_exists(body.get('programmeId')),
            session=_req_string(body.get('session'), 'Academic session'),
            level=_req_string(body.get('level'), 'Level'),
            actor_user_id=g.current_user['id'],
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, **result}), 201
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.post('/schedules/<schedule_id>/items')
@require_roles(*MANAGERS)
def post_fee_schedule_item(schedule_id: str):
    try:
        body = _body_object()
        raw_override = body.get('amountOverride')
        if 'amountOverride' in body and raw_override is not None:
            amount_override = _req_amount(raw_override)
        else:
            amount_override = None
        priority = int(body['allocationPriority']) if body.get('allocationPriority') is not None else None
        result = add_fee_schedule_item(
            schedule_id=_req_string(schedule_id, 'Schedule ID'),
            fee_catalog_item_id=_req_string(body.get('feeCatalogItemId'), 'Fee catalog item ID'),
            amount_override=amount_override,
            allocation_priority=priority,
            actor_user_id=g.current_user['id'],
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, **result}), 201
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.patch('/schedules/<schedule_id>/items/<item_id>')
@require_roles(*MANAGERS)
def patch_fee_schedule_item(schedule_id: str, item_id: str):
    try:
        body = _body_object()
        updates: Dict[str, Any] = {}
        if 'amountOverride' in body:
            updates['amountOverride'] = None if body['amountOverride'] is None else _req_amount(body['amountOverride'])
        if body.get('allocationPriority') is not None:
            updates['allocationPriority'] = int(body['allocationPriority'])
        result = update_fee_schedule_item(
            schedule_id=_req_string(schedule_id, 'Schedule ID'),
            item_id=_req_string(item_id, 'Schedule item ID'),
            updates=updates,
            actor_user_id=g.current_user['id'],
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, **result})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.delete('/schedules/<schedule_id>/items/<item_id>')
@require_roles(*MANAGERS)
def delete_fee_schedule_item(schedule_id: str, item_id: str):
    try:
        result = remove_fee_schedule_item(
            schedule_id=_req_string(schedule_id, 'Schedule ID'),
            item_id=_req_string(item_id, 'Schedule item ID'),
            actor_user_id=g.current_user['id'],
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, **result})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.post('/schedules/<schedule_id>/clone')
@require_roles(*MANAGERS)
def post_clone_fee_schedule(schedule_id: str):
    try:
        body = _body_object()
        result = clone_program_fee_schedule(
            source_schedule_id=_req_string(schedule_id, 'Source schedule ID'),
            programme_id=None if body.get('programmeId') is None else _validate_programme_exists(body.get('programmeId')),
            session=None if body.get('session') is None else _req_string(body.get('session'), 'Academic session'),
            level=None if body.get('level') is None else _req_string(body.get('level'), 'Level'),
            actor_user_id=g.current_user['id'],
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, **result}), 201
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.post('/schedules/<schedule_id>/publish')
@require_roles(*MANAGERS)
def post_publish_fee_schedule(schedule_id: str):
    try:
        result = publish_program_fee_schedule(
            _req_string(schedule_id, 'Schedule ID'),
            g.current_user['id'],
            _client_ip(),
        )
        return jsonify({'success': True, **result})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.post('/schedules/<schedule_id>/unpublish')
@require_roles(*MANAGERS)
def post_unpublish_fee_schedule(schedule_id: str):
    try:
        result = unpublish_program_fee_schedule(
            _req_string(schedule_id, 'Schedule ID'),
            g.current_user['id'],
            _client_ip(),
        )
        return jsonify({'success': True, **result})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.patch('/schedules/<schedule_id>/active')
@require_roles(*MANAGERS)
def patch_fee_schedule_active(schedule_id: str):
    try:
        body = _body_object()
        if not isinstance(body.get('active'), bool):
            raise ValueError('Active must be true or false.')
        result = set_fee_schedule_active(
            _req_string(schedule_id, 'Schedule ID'),
            body['active'],
            g.current_user['id'],
            _client_ip(),
        )
        return jsonify({'success': True, **result})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.get('/students/me/fees')
def get_my_fees():
    try:
        student_id = _resolve_student_id()
        obligations = get_student_fees_pg(student_id)
        return jsonify({'success': True, 'studentId': student_id, 'obligations': obligations})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.get('/students/<student_id>/fees')
def get_student_fees_route(student_id: str):
    try:
        resolved = _resolve_student_id(_req_string(student_id, 'Student ID'))
        obligations = get_student_fees_pg(resolved)
        return jsonify({'success': True, 'studentId': resolved, 'obligations': obligations})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.post('/payments')
@require_roles(*MANAGERS)
def post_fee_payment():
    try:
        body = _body_object()
        user = g.current_user
        idem = _req_string(
            request.headers.get('Idempotency-Key') or body.get('idempotencyKey'),
            'Idempotency key',
        )
        student_id = _req_string(body.get('studentId'), 'Student ID')
        if not any(s.get('id') == student_id for s in db.get_state().get('students', [])):
            raise ValueError('Student record was not found.')

        alloc_cat: Optional[str] = None
        if 'allocationCategory' in body:
            if body.get('allocationCategory') not in ('COMPULSORY', 'OPTIONAL'):
                raise ValueError('Allocation category must be COMPULSORY or OPTIONAL.')
            alloc_cat = body['allocationCategory']

        fee_cat_id: Optional[str] = None
        if 'feeCatalogItemId' in body:
            fee_cat_id = _req_string(body.get('feeCatalogItemId'), 'Fee catalog item ID')

        if alloc_cat and fee_cat_id:
            raise ValueError('Payment cannot specify both an allocation category and a fee item.')

        payment = record_fee_payment(
            student_id=student_id,
            amount=_req_amount(body.get('amount')),
            method=_req_string(body.get('method'), 'Payment method'),
            recorded_by=user['id'],
            idempotency_key=idem,
            notes=body.get('notes') if isinstance(body.get('notes'), str) else None,
            session=body.get('session') if isinstance(body.get('session'), str) else None,
            ip_address=_client_ip(),
            allocation_category=alloc_cat,
            fee_catalog_item_id=fee_cat_id,
        )
        return jsonify({'success': True, 'payment': payment}), 201
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.get('/students/me/payments')
def get_my_fee_payments():
    try:
        student_id = _resolve_student_id()
        history = get_student_payment_history_pg(student_id)
        return jsonify({'success': True, 'studentId': student_id, **history})
    except Exception as exc:
        return _handle_fee_error(exc)


@fees_bp.get('/students/<student_id>/payments')
def get_student_fee_payments(student_id: str):
    try:
        resolved = _resolve_student_id(_req_string(student_id, 'Student ID'))
        history = get_student_payment_history_pg(resolved)
        return jsonify({'success': True, 'studentId': resolved, **history})
    except Exception as exc:
        return _handle_fee_error(exc)
