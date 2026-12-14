import os
import secrets
from datetime import datetime, timedelta, timezone
from functools import wraps
from typing import Any, Callable, Dict, Iterable, Optional

import jwt
from flask import g, jsonify, request

from backend.db import db


def _get_jwt_secret() -> str:
    secret = os.environ.get('JWT_SECRET', '')
    if secret and len(secret) >= 32:
        return secret
    print('[EDOCASTI Flask] JWT_SECRET not set — using ephemeral process secret.')
    return secrets.token_hex(32)


JWT_SECRET = _get_jwt_secret()

INSTITUTION_WIDE_ROLES = {
    'SUPER_ADMIN',
    'INSTITUTION_ADMIN',
    'REGISTRAR',
    'RECTOR',
}


def has_required_academic_role(actor: Optional[Dict[str, Any]], allowed_roles: Iterable[str]) -> bool:
    if not actor:
        return False
    role = actor.get('role')
    return role == 'SUPER_ADMIN' or role == 'RECTOR' or role in set(allowed_roles)


def can_read_student_academic_record(actor: Optional[Dict[str, Any]], student: Dict[str, Any]) -> bool:
    if not actor:
        return False
    role = actor.get('role')
    if role in INSTITUTION_WIDE_ROLES:
        return True
    if role in ('HOD', 'EXAM_OFFICER'):
        return bool(actor.get('departmentId') and actor.get('departmentId') == student.get('departmentId'))
    if role == 'STUDENT':
        return actor.get('id') == student.get('userId')
    return False


def can_submit_own_student_exception(actor: Optional[Dict[str, Any]], student: Dict[str, Any]) -> bool:
    if not actor:
        return False
    if actor.get('role') == 'STUDENT':
        return actor.get('id') == student.get('userId')
    return actor.get('role') in INSTITUTION_WIDE_ROLES


def can_approve_extension_year_three_management_pass(actor: Optional[Dict[str, Any]]) -> bool:
    return bool(actor and actor.get('role') in ('RECTOR', 'SUPER_ADMIN'))


def can_hod_approve_result(
    actor: Optional[Dict[str, Any]],
    course: Optional[Dict[str, Any]],
    result: Optional[Dict[str, Any]],
) -> bool:
    if not actor or not result or result.get('status') != 'SUBMITTED':
        return False
    if actor.get('role') in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'):
        return True
    return bool(
        actor.get('role') == 'HOD'
        and actor.get('departmentId')
        and course
        and course.get('departmentId') == actor.get('departmentId')
    )


def can_exam_officer_moderate_result(
    actor: Optional[Dict[str, Any]],
    _course: Optional[Dict[str, Any]],
    result: Optional[Dict[str, Any]],
) -> bool:
    if not actor or not result or result.get('status') != 'HOD_APPROVED':
        return False
    return actor.get('role') in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'EXAM_OFFICER')


def is_hod_approved_for_publication(result: Optional[Dict[str, Any]]) -> bool:
    return bool(result and result.get('status') == 'HOD_APPROVED')


def can_manage_staging_demo_data(role: Optional[str]) -> bool:
    return role == 'SUPER_ADMIN'


def generate_token(user: Dict[str, Any], impersonated_by: Optional[str] = None) -> str:
    now = datetime.now(timezone.utc)
    payload: Dict[str, Any] = {
        'sub': user['id'],
        'email': user['email'],
        'role': user['role'],
        'fullName': user['fullName'],
        'iat': int(now.timestamp()),
        'exp': int((now + timedelta(hours=8)).timestamp()),
    }
    if impersonated_by:
        payload['impersonatedBy'] = impersonated_by
    token = jwt.encode(payload, JWT_SECRET, algorithm='HS256')
    if isinstance(token, bytes):
        return token.decode('utf-8')
    return token


def authenticate_token(fn: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(fn)
    def wrapper(*args: Any, **kwargs: Any):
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
            g.impersonated_by = decoded.get('impersonatedBy')
        except Exception:
            return jsonify({'success': False, 'message': 'Invalid or expired token.'}), 401

        return fn(*args, **kwargs)

    return wrapper


def require_roles(*allowed_roles: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    def decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
        @wraps(fn)
        def wrapper(*args: Any, **kwargs: Any):
            user = getattr(g, 'current_user', None)
            if not user:
                return jsonify({'success': False, 'message': 'Authentication required.'}), 401
            if not has_required_academic_role(user, allowed_roles):
                return jsonify({
                    'success': False,
                    'message': f"Forbidden. Role '{user.get('role')}' lacks permission for this action.",
                }), 403
            return fn(*args, **kwargs)

        return wrapper

    return decorator
