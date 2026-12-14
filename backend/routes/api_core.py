import os
import random
import re
import time
from datetime import datetime, timedelta, timezone
from functools import wraps
from typing import Any, Callable, Dict, List, Optional

from flask import Blueprint, g, jsonify, request

from backend.auth import (
    authenticate_token,
    can_manage_staging_demo_data,
    generate_token,
    require_roles,
)
from backend.db import db, hash_password, utc_now_iso, verify_password
from backend.services.acceptance_fee import (
    has_student_paid_acceptance_fee,
    resolve_acceptance_fee_amount,
)
from backend.services.demo_data import (
    empty_database_except_users,
    get_demo_seed_status,
    preserve_edited_demo_student_and_clean,
    reseed_database_defaults_preserving_users,
    seed_demo_academic_data,
    unseed_demo_academic_data,
)
from backend.services.fees import (
    activate_admission_fee_obligations,
    list_retryable_admission_fee_activations,
)

api_bp = Blueprint('api', __name__)


def client_ip() -> str:
    return request.headers.get('X-Forwarded-For', request.remote_addr or 'unknown').split(',')[0].strip()


def _require_exact_super_admin(fn: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(fn)
    def wrapper(*args: Any, **kwargs: Any):
        actor = getattr(g, 'current_user', None)
        if not actor:
            return jsonify({'success': False, 'message': 'Authentication required.'}), 401
        if not can_manage_staging_demo_data(actor.get('role')):
            return jsonify({'success': False, 'message': 'Only the SUPER_ADMIN role may manage staging demo data.'}), 403
        return fn(*args, **kwargs)

    return wrapper


def _is_profile_photo_locked(state: Dict[str, Any], user: Dict[str, Any]) -> bool:
    if not user:
        return False
    user_id = user.get('id')
    if user.get('role') == 'STUDENT':
        return True
    if any(s.get('userId') == user_id for s in state.get('students', [])):
        return True
    if any(
        a.get('userId') == user_id and a.get('status') in ('OFFERED', 'ACCEPTED')
        for a in state.get('applications', [])
    ):
        return True
    return False


def _serialize_auth_user(state: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    return {
        'id': user['id'],
        'email': user['email'],
        'fullName': user['fullName'],
        'role': user['role'],
        'phone': user.get('phone'),
        'photoUrl': user.get('photoUrl'),
        'departmentId': user.get('departmentId'),
        'photoLocked': _is_profile_photo_locked(state, user),
        'createdAt': user.get('createdAt'),
        'lastLogin': user.get('lastLogin'),
    }


# ==================== STAGING DEMO DATA ====================


@api_bp.get('/staging/demo-data/status')
@authenticate_token
@_require_exact_super_admin
def staging_demo_status():
    try:
        return jsonify(get_demo_seed_status())
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc) or 'Demo data controls unavailable.'}), 403


@api_bp.post('/staging/demo-data/seed')
@authenticate_token
@_require_exact_super_admin
def staging_demo_seed():
    try:
        actor = g.current_user
        return jsonify(seed_demo_academic_data({'id': actor['id'], 'email': actor['email']}))
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc) or 'Unable to seed demo data.'}), 409


@api_bp.post('/staging/demo-data/unseed')
@authenticate_token
@_require_exact_super_admin
def staging_demo_unseed():
    try:
        actor = g.current_user
        return jsonify(unseed_demo_academic_data({'id': actor['id'], 'email': actor['email']}))
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc) or 'Unable to unseed demo data.'}), 409


@api_bp.post('/staging/demo-data/preserve-student-cleanup')
@authenticate_token
@_require_exact_super_admin
def staging_demo_preserve_cleanup():
    try:
        actor = g.current_user
        return jsonify(preserve_edited_demo_student_and_clean({'id': actor['id'], 'email': actor['email']}))
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc) or 'Unable to safely clean demo data.'}), 409


@api_bp.post('/staging/demo-data/empty-except-users')
@authenticate_token
@_require_exact_super_admin
def staging_demo_empty_except_users():
    try:
        actor = g.current_user
        return jsonify(empty_database_except_users({'id': actor['id'], 'email': actor['email']}))
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc) or 'Unable to empty database.'}), 400


@api_bp.post('/staging/demo-data/reseed-defaults')
@authenticate_token
@_require_exact_super_admin
def staging_demo_reseed_defaults():
    try:
        actor = g.current_user
        return jsonify(reseed_database_defaults_preserving_users({'id': actor['id'], 'email': actor['email']}))
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc) or 'Unable to reseed default data.'}), 400


# ==================== GLOBAL SEARCH ====================


@api_bp.get('/search')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def global_search():
    q = str(request.args.get('q') or '').strip().lower()
    state = db.get_state()

    matched_students = []
    for s in state.get('students', []):
        u = next((usr for usr in state.get('users', []) if usr.get('id') == s.get('userId')), None)
        prog = next((p for p in state.get('programmes', []) if p.get('id') == s.get('programmeId')), None)
        item = {
            'id': s['id'],
            'matricNumber': s.get('matricNumber', ''),
            'fullName': u.get('fullName', 'Student') if u else 'Student',
            'email': u.get('email', '') if u else '',
            'programmeName': prog.get('name', '') if prog else '',
            'level': s.get('level'),
            'cgpa': s.get('cgpa'),
            'type': 'STUDENT',
        }
        if (
            not q
            or q in item['fullName'].lower()
            or q in item['matricNumber'].lower()
            or q in item['programmeName'].lower()
            or q in item['email'].lower()
        ):
            matched_students.append(item)
            if len(matched_students) >= 6:
                break

    matched_applicants = []
    for a in state.get('applications', []):
        prog = next((p for p in state.get('programmes', []) if p.get('id') == a.get('programmeId')), None)
        item = {
            'id': a['id'],
            'applicationNumber': a.get('applicationNumber', ''),
            'fullName': f"{a.get('firstName', '')} {a.get('lastName', '')}".strip(),
            'email': a.get('email', ''),
            'programmeName': prog.get('name', '') if prog else '',
            'status': a.get('status'),
            'type': 'APPLICANT',
        }
        if (
            not q
            or q in item['fullName'].lower()
            or q in item['applicationNumber'].lower()
            or q in item['programmeName'].lower()
            or q in item['email'].lower()
        ):
            matched_applicants.append(item)
            if len(matched_applicants) >= 6:
                break

    matched_courses = []
    for c in state.get('courses', []):
        if (
            not q
            or q in c.get('code', '').lower()
            or q in c.get('title', '').lower()
            or q in str(c.get('lecturerName') or '').lower()
        ):
            matched_courses.append({
                'id': c['id'],
                'code': c.get('code'),
                'title': c.get('title'),
                'creditUnits': c.get('creditUnits'),
                'level': c.get('level'),
                'semester': c.get('semester'),
                'lecturerName': c.get('lecturerName'),
                'type': 'COURSE',
            })
            if len(matched_courses) >= 6:
                break

    standard_documents = [
        d
        for d in [
            {
                'id': 'doc-admission',
                'title': 'Provisional Offer of Admission Letter',
                'category': 'Admissions Office',
                'slipType': 'ADMISSION_LETTER',
                'description': 'Official letter for accepted candidates with security seal',
                'type': 'DOCUMENT',
            },
            {
                'id': 'doc-reg',
                'title': 'Course Registration & Examination Clearance Slip',
                'category': 'Academic Registry',
                'slipType': 'COURSE_REGISTRATION',
                'description': 'Semester approved course enrollment signed by HOD',
                'type': 'DOCUMENT',
            },
            {
                'id': 'doc-receipt',
                'title': 'Official Bursary Electronic Payment Receipt',
                'category': 'Bursary & Accounts',
                'slipType': 'PAYMENT_RECEIPT',
                'description': 'Verified Remita payment acknowledgment and clearance slip',
                'type': 'DOCUMENT',
            },
            {
                'id': 'doc-result',
                'title': 'Official Statement of Academic Results / Transcript',
                'category': 'Examination Office',
                'slipType': 'RESULT_SLIP',
                'description': 'Senate moderated semester grades and CGPA transcript',
                'type': 'DOCUMENT',
            },
            {
                'id': 'doc-idcard',
                'title': 'Student Identity Card Credential',
                'category': 'Security & Registry',
                'slipType': 'STUDENT_ID',
                'description': 'Digital institutional barcode ID card',
                'type': 'DOCUMENT',
            },
        ]
        if not q or q in d['title'].lower() or q in d['category'].lower() or q in d['description'].lower()
    ]

    portal_sections = [
        s
        for s in [
            {'title': 'Public College Overview', 'tab': 'public', 'subSection': 'overview', 'description': 'About EDOCASTI, departments, mission and campuses'},
            {'title': 'Departments & Academic Programmes', 'tab': 'public', 'subSection': 'programmes', 'description': 'Agricultural, Applied Science and Engineering courses'},
            {'title': 'Online Admission Screening Form', 'tab': 'admissions', 'subSection': 'form', 'description': 'Submit biodata and O-Level WAEC/NECO results'},
            {'title': 'Applicant Screening Register', 'tab': 'admissions', 'subSection': 'screening', 'description': 'Vetting queue for Admissions Committee & Registrar'},
            {'title': 'Student Course Registration', 'tab': 'student', 'subSection': 'courses', 'description': 'Enroll semester credit units and submit to HOD'},
            {'title': 'Semester Published Results', 'tab': 'student', 'subSection': 'results', 'description': 'View CGPA breakdown and Senate approved grades'},
            {'title': 'Bursary Fee Settlement', 'tab': 'student', 'subSection': 'finance', 'description': 'Pay tuition fees online via Remita'},
            {'title': 'Continuous Assessment Grade Entry', 'tab': 'lecturer', 'subSection': 'scores', 'description': 'Lecturer marks input for CA (40) and Exam (60)'},
            {'title': 'Practical Farm & Lab Attendance', 'tab': 'lecturer', 'subSection': 'attendance', 'description': 'Register attendees for demonstration farms & workshops'},
            {'title': 'Executive Management Analytics', 'tab': 'admin', 'subSection': 'analytics', 'description': 'Institutional KPIs, revenue and departmental charts'},
            {'title': 'Institutional Settings & Session', 'tab': 'admin', 'subSection': 'settings', 'description': 'Configure academic session, semester and registration windows'},
            {'title': 'User Roles & Access Control (RBAC)', 'tab': 'admin', 'subSection': 'users', 'description': 'Manage accounts, lockouts and role provisioning'},
            {'title': 'Security & Governance Audit Trail', 'tab': 'admin', 'subSection': 'audit', 'description': 'Tamper-resistant activity logs of all critical actions'},
            {'title': 'Content Management Module (CMS)', 'tab': 'admin', 'subSection': 'cms', 'description': 'Publish news articles, manage bulletins and hero slideshow'},
            {'title': 'College News & Press Releases', 'tab': 'public', 'subSection': 'news', 'description': 'Official announcements, agriculture research news and campus notices'},
        ]
        if not q or q in s['title'].lower() or q in s['description'].lower() or q in s['tab'].lower()
    ]

    return jsonify({
        'success': True,
        'query': q,
        'results': {
            'students': matched_students,
            'applicants': matched_applicants,
            'courses': matched_courses,
            'documents': standard_documents,
            'sections': portal_sections,
        },
    })


# ==================== AUTHENTICATION ====================


@api_bp.post('/auth/login')
def auth_login():
    body = request.get_json(silent=True) or {}
    email = body.get('email')
    password = body.get('password')
    if not email or not password:
        return jsonify({'success': False, 'message': 'Email and password are required.'}), 400

    state = db.get_state()
    req_email = str(email).lower().strip()
    user = None
    for u in state.get('users', []):
        u_email = str(u.get('email', '')).lower().strip()
        if u_email == req_email or (
            u_email.replace('@edocasti.edu.ng', '@edocas.edu.ng')
            == req_email.replace('@edocasti.edu.ng', '@edocas.edu.ng')
        ):
            user = u
            break

    ip = client_ip()
    if not user:
        db.log_audit(action='LOGIN_FAILED', resource='AUTH', details={'email': email, 'reason': 'User not found'}, ip_address=ip)
        return jsonify({'success': False, 'message': 'Invalid email or password.'}), 401

    if user.get('isLocked'):
        db.log_audit(
            user_id=user['id'],
            user_email=user['email'],
            action='LOGIN_BLOCKED_LOCKED',
            resource='AUTH',
            details={'email': email},
            ip_address=ip,
        )
        return jsonify({'success': False, 'message': 'Account is locked. Please contact the ICT Administrator.'}), 403

    if not user.get('isActive', True):
        return jsonify({'success': False, 'message': 'Account is deactivated.'}), 403

    if not verify_password(str(password), str(user.get('passwordHash', ''))):
        user['failedLoginAttempts'] = int(user.get('failedLoginAttempts', 0)) + 1
        if user['failedLoginAttempts'] >= 5:
            user['isLocked'] = True
        db.save_state()
        db.log_audit(
            user_id=user['id'],
            user_email=user['email'],
            action='LOGIN_FAILED_PASSWORD',
            resource='AUTH',
            details={'email': email, 'attempts': user['failedLoginAttempts']},
            ip_address=ip,
        )
        return jsonify({
            'success': False,
            'message': 'Account locked after 5 failed attempts.' if user.get('isLocked') else 'Invalid email or password.',
        }), 401

    user['failedLoginAttempts'] = 0
    user['lastLogin'] = utc_now_iso()
    db.save_state()
    token = generate_token(user)
    db.log_audit(
        user_id=user['id'],
        user_email=user['email'],
        action='LOGIN_SUCCESS',
        resource='AUTH',
        details={'role': user['role']},
        ip_address=ip,
    )

    return jsonify({
        'success': True,
        'token': token,
        'user': _serialize_auth_user(state, user),
    })


@api_bp.post('/auth/register-applicant')
def auth_register_applicant():
    body = request.get_json(silent=True) or {}
    email = body.get('email')
    password = body.get('password')
    full_name = body.get('fullName')
    phone = body.get('phone')
    photo_url = body.get('photoUrl')
    if not email or not password or not full_name:
        return jsonify({'success': False, 'message': 'Email, password, and full name are required.'}), 400

    state = db.get_state()
    clean_email = str(email).lower().strip()
    if any(str(u.get('email', '')).lower() == clean_email for u in state.get('users', [])):
        return jsonify({'success': False, 'message': 'An account with this email address already exists.'}), 409

    new_user = {
        'id': f'usr-app-{int(time.time() * 1000)}',
        'email': clean_email,
        'passwordHash': hash_password(str(password)),
        'fullName': str(full_name).strip(),
        'phone': phone or '',
        'photoUrl': photo_url or '',
        'role': 'APPLICANT',
        'isActive': True,
        'isLocked': False,
        'failedLoginAttempts': 0,
        'createdAt': utc_now_iso(),
    }
    state.setdefault('users', []).append(new_user)
    db.save_state()
    db.log_audit(
        user_id=new_user['id'],
        user_email=new_user['email'],
        action='APPLICANT_ACCOUNT_CREATED',
        resource='USER',
        details={'fullName': new_user['fullName']},
        ip_address=client_ip(),
    )
    token = generate_token(new_user)
    return jsonify({
        'success': True,
        'token': token,
        'user': _serialize_auth_user(state, new_user),
    }), 201


@api_bp.get('/auth/me')
@authenticate_token
def auth_me():
    user = g.current_user
    state = db.get_state()
    return jsonify({
        'success': True,
        'user': _serialize_auth_user(state, user),
    })


@api_bp.put('/auth/profile')
@authenticate_token
def auth_update_profile():
    state = db.get_state()
    user = next((u for u in state.get('users', []) if u.get('id') == g.current_user['id']), None)
    if not user:
        return jsonify({'success': False, 'message': 'User not found.'}), 404

    body = request.get_json(silent=True) or {}
    std = next((s for s in state.get('students', []) if s.get('userId') == user['id']), None)
    app = next((a for a in state.get('applications', []) if a.get('userId') == user['id']), None)

    if 'photoUrl' in body and body['photoUrl'] is not None:
        photo_url = str(body['photoUrl'])
        existing_photos = {
            str(user.get('photoUrl') or ''),
            str((std or {}).get('photoUrl') or ''),
            str((app or {}).get('photoUrl') or ''),
        }
        if _is_profile_photo_locked(state, user) and (
            photo_url not in existing_photos or photo_url != str(user.get('photoUrl') or '')
        ):
            return jsonify({
                'success': False,
                'message': 'Profile picture cannot be modified after admission has been offered.',
            }), 403

    if 'fullName' in body and body['fullName'] is not None:
        user['fullName'] = str(body['fullName']).strip()
    if 'phone' in body and body['phone'] is not None:
        user['phone'] = body['phone']
    if 'photoUrl' in body and body['photoUrl'] is not None and not _is_profile_photo_locked(state, user):
        photo_url = body['photoUrl']
        user['photoUrl'] = photo_url
        if std:
            std['photoUrl'] = photo_url
        if app:
            app['photoUrl'] = photo_url

    db.save_state()
    return jsonify({
        'success': True,
        'user': _serialize_auth_user(state, user),
    })


@api_bp.post('/auth/change-password')
@authenticate_token
def auth_change_password():
    body = request.get_json(silent=True) or {}
    current_password = body.get('currentPassword', '')
    new_password = body.get('newPassword', '')
    user = g.current_user
    if not verify_password(str(current_password), str(user.get('passwordHash', ''))):
        return jsonify({'success': False, 'message': 'Incorrect current password.'}), 400
    if not new_password or len(str(new_password)) < 6:
        return jsonify({'success': False, 'message': 'New password must be at least 6 characters.'}), 400

    user['passwordHash'] = hash_password(str(new_password))
    db.save_state()
    db.log_audit(
        user_id=user['id'],
        user_email=user['email'],
        action='PASSWORD_CHANGED',
        resource='AUTH',
        details={},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'message': 'Password updated successfully.'})


# ==================== INSTITUTION SETTINGS ====================


@api_bp.get('/settings')
def get_settings():
    return jsonify({'success': True, 'settings': db.get_state().get('settings', {})})


@api_bp.put('/settings')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def update_settings():
    body = request.get_json(silent=True) or {}
    state = db.get_state()
    updated = {**state.get('settings', {}), **body, 'id': 'default'}
    state['settings'] = updated
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='SETTINGS_UPDATED',
        resource='INSTITUTION_PROFILE',
        details={'updatedFields': list(body.keys())},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'settings': state['settings']})


# ==================== USER MANAGEMENT ====================


@api_bp.get('/users')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def list_users():
    role = request.args.get('role')
    search = request.args.get('search')
    users = [
        {
            'id': u['id'],
            'email': u['email'],
            'fullName': u['fullName'],
            'role': u['role'],
            'phone': u.get('phone'),
            'photoUrl': u.get('photoUrl'),
            'departmentId': u.get('departmentId'),
            'isActive': u.get('isActive', True),
            'isLocked': u.get('isLocked', False),
            'createdAt': u.get('createdAt'),
            'lastLogin': u.get('lastLogin'),
        }
        for u in db.get_state().get('users', [])
    ]
    if role:
        users = [u for u in users if u['role'] == role]
    if search:
        q = str(search).lower()
        users = [u for u in users if q in u['fullName'].lower() or q in u['email'].lower()]
    return jsonify({'success': True, 'users': users})


@api_bp.post('/users')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def create_user():
    body = request.get_json(silent=True) or {}
    email = body.get('email')
    password = body.get('password')
    full_name = body.get('fullName')
    role = body.get('role')
    if not email or not password or not full_name or not role:
        return jsonify({'success': False, 'message': 'All required fields must be provided.'}), 400

    state = db.get_state()
    clean_email = str(email).lower().strip()
    if any(str(u.get('email', '')).lower() == clean_email for u in state.get('users', [])):
        return jsonify({'success': False, 'message': 'User with this email already exists.'}), 409

    new_user = {
        'id': f'usr-{int(time.time() * 1000)}',
        'email': clean_email,
        'passwordHash': hash_password(str(password)),
        'fullName': str(full_name).strip(),
        'role': role,
        'phone': body.get('phone') or '',
        'departmentId': body.get('departmentId'),
        'isActive': True,
        'isLocked': False,
        'failedLoginAttempts': 0,
        'createdAt': utc_now_iso(),
    }
    state.setdefault('users', []).append(new_user)
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='USER_CREATED',
        resource='USER',
        details={'newUserId': new_user['id'], 'role': new_user['role'], 'email': new_user['email']},
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'user': {
            'id': new_user['id'],
            'email': new_user['email'],
            'fullName': new_user['fullName'],
            'role': new_user['role'],
        },
    }), 201


@api_bp.patch('/users/<user_id>/status')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def patch_user_status(user_id: str):
    body = request.get_json(silent=True) or {}
    user = next((u for u in db.get_state().get('users', []) if u.get('id') == user_id), None)
    if not user:
        return jsonify({'success': False, 'message': 'User not found.'}), 404

    if isinstance(body.get('isActive'), bool):
        user['isActive'] = body['isActive']
    if isinstance(body.get('isLocked'), bool):
        user['isLocked'] = body['isLocked']
        if not body['isLocked']:
            user['failedLoginAttempts'] = 0

    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='USER_STATUS_UPDATED',
        resource='USER',
        details={'targetUserId': user['id'], 'isActive': user.get('isActive'), 'isLocked': user.get('isLocked')},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'message': 'User status updated successfully.'})


@api_bp.put('/users/<user_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def update_user(user_id: str):
    user = next((u for u in db.get_state().get('users', []) if u.get('id') == user_id), None)
    if not user:
        return jsonify({'success': False, 'message': 'User not found.'}), 404

    body = request.get_json(silent=True) or {}
    if body.get('fullName') is not None:
        user['fullName'] = str(body['fullName']).strip()
    if body.get('email') is not None:
        user['email'] = str(body['email']).lower().strip()
    if body.get('role') is not None:
        user['role'] = body['role']
    if body.get('phone') is not None:
        user['phone'] = body['phone']
    if body.get('photoUrl') is not None:
        user['photoUrl'] = body['photoUrl']
    if 'departmentId' in body:
        user['departmentId'] = body['departmentId']
    if isinstance(body.get('isActive'), bool):
        user['isActive'] = body['isActive']
    if isinstance(body.get('isLocked'), bool):
        user['isLocked'] = body['isLocked']

    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='USER_UPDATED',
        resource='USER',
        details={'targetUserId': user['id'], 'fullName': user['fullName'], 'role': user['role']},
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'user': {
            'id': user['id'],
            'email': user['email'],
            'fullName': user['fullName'],
            'role': user['role'],
            'phone': user.get('phone'),
            'photoUrl': user.get('photoUrl'),
            'departmentId': user.get('departmentId'),
            'isActive': user.get('isActive'),
            'isLocked': user.get('isLocked'),
        },
    })


@api_bp.post('/users/<user_id>/impersonate')
@authenticate_token
@_require_exact_super_admin
def impersonate_user(user_id: str):
    actor = g.current_user
    state = db.get_state()
    target = next((u for u in state.get('users', []) if u.get('id') == user_id), None)
    if not target:
        return jsonify({'success': False, 'message': 'Target user not found.'}), 404
    if not target.get('isActive', True):
        return jsonify({'success': False, 'message': 'Cannot act as a deactivated user account.'}), 400
    if target.get('isLocked', False):
        return jsonify({'success': False, 'message': 'Cannot act as a locked user account. Unlock the account first.'}), 400

    token = generate_token(target, impersonated_by=actor['id'])
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='USER_IMPERSONATION_STARTED',
        resource='USER',
        details={
            'targetUserId': target['id'],
            'targetEmail': target['email'],
            'targetRole': target['role'],
            'impersonatedBy': actor['email'],
        },
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'token': token,
        'user': _serialize_auth_user(state, target),
    })


@api_bp.delete('/users/<user_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_user(user_id: str):
    if user_id == g.current_user['id']:
        return jsonify({'success': False, 'message': 'You cannot delete your own currently active account.'}), 400
    users = db.get_state().get('users', [])
    idx = next((i for i, u in enumerate(users) if u.get('id') == user_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'User not found.'}), 404
    removed = users.pop(idx)
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='USER_DELETED',
        resource='USER',
        details={'targetUserId': user_id, 'email': removed.get('email')},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'message': 'User account deleted.'})


# ==================== ACADEMICS ====================


@api_bp.get('/academics/departments')
def get_departments():
    return jsonify({'success': True, 'departments': db.get_state().get('departments', [])})


@api_bp.get('/academics/programmes')
def get_programmes():
    return jsonify({'success': True, 'programmes': db.get_state().get('programmes', [])})


@api_bp.get('/academics/courses')
def get_courses():
    dept_id = request.args.get('departmentId')
    prog_id = request.args.get('programmeId')
    level = request.args.get('level')
    semester = request.args.get('semester')
    courses = db.get_state().get('courses', [])
    if dept_id:
        courses = [c for c in courses if c.get('departmentId') == dept_id]
    if prog_id:
        courses = [c for c in courses if c.get('programmeId') == prog_id]
    if level:
        courses = [c for c in courses if c.get('level') == level]
    if semester:
        courses = [c for c in courses if c.get('semester') == semester]
    return jsonify({'success': True, 'courses': courses})


@api_bp.get('/academics/my-courses')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'LECTURER')
def get_my_courses():
    all_courses = db.get_state().get('courses', [])
    if g.current_user.get('role') in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'):
        return jsonify({'success': True, 'courses': all_courses})
    courses = [c for c in all_courses if c.get('lecturerId') == g.current_user['id']]
    return jsonify({'success': True, 'courses': courses})


@api_bp.get('/academics/lecturers')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'HOD')
def get_lecturers():
    state = db.get_state()
    lecturers = [u for u in state.get('users', []) if u.get('role') == 'LECTURER' and u.get('isActive', True)]
    if g.current_user.get('role') == 'HOD':
        dept_id = g.current_user.get('departmentId')
        if dept_id:
            lecturers.sort(key=lambda l: (0 if l.get('departmentId') == dept_id else 1, str(l.get('fullName', '')).lower()))
    return jsonify({
        'success': True,
        'lecturers': [
            {
                'id': l['id'],
                'fullName': l['fullName'],
                'email': l.get('email'),
                'role': l['role'],
                'departmentId': l.get('departmentId'),
            }
            for l in lecturers
        ],
    })


@api_bp.post('/academics/courses')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'HOD')
def create_course():
    body = request.get_json(silent=True) or {}
    dept_id = body.get('departmentId')
    prog_id = body.get('programmeId')
    code = body.get('code')
    title = body.get('title')
    credit_units = body.get('creditUnits')
    if not dept_id or not prog_id or not code or not title or not credit_units:
        return jsonify({
            'success': False,
            'message': 'Department, programme, course code, title, and credit units are required.',
        }), 400

    state = db.get_state()
    if not any(d.get('id') == dept_id for d in state.get('departments', [])):
        return jsonify({'success': False, 'message': 'Selected department does not exist.'}), 400
    prog = next((p for p in state.get('programmes', []) if p.get('id') == prog_id), None)
    if not prog:
        return jsonify({'success': False, 'message': 'Selected programme does not exist.'}), 400
    if prog.get('departmentId') != dept_id:
        return jsonify({'success': False, 'message': 'Selected programme does not belong to the selected department.'}), 400

    actor = g.current_user
    req_lecturer_id = body.get('lecturerId')
    lecturer_id = None
    lecturer_name = 'Unassigned (Pending HOD Allocation)'
    if req_lecturer_id and actor.get('role') in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'):
        lecturer_user = next(
            (u for u in state.get('users', []) if u.get('id') == req_lecturer_id and u.get('role') == 'LECTURER' and u.get('isActive', True)),
            None,
        )
        if not lecturer_user:
            return jsonify({'success': False, 'message': 'Select an active lecturer account.'}), 400
        lecturer_id = lecturer_user['id']
        lecturer_name = lecturer_user['fullName']

    clean_slug = re.sub(r'[^a-z0-9]', '', str(code).lower())
    new_course = {
        'id': f'crs-{clean_slug}-{str(int(time.time() * 1000))[-3:]}',
        'departmentId': dept_id,
        'programmeId': prog_id,
        'code': str(code).upper().strip(),
        'title': str(title).strip(),
        'creditUnits': int(credit_units),
        'level': body.get('level') or 'ND I',
        'semester': body.get('semester') or 'First Semester',
        'lecturerId': lecturer_id,
        'lecturerName': lecturer_name,
        'isCompulsory': bool(body['isCompulsory']) if body.get('isCompulsory') is not None else True,
    }
    state.setdefault('courses', []).append(new_course)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='COURSE_CREATED',
        resource='COURSE',
        details={'code': new_course['code'], 'title': new_course['title'], 'departmentId': dept_id, 'programmeId': prog_id},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'course': new_course}), 201


@api_bp.put('/academics/courses/<course_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'HOD')
def update_course(course_id: str):
    state = db.get_state()
    course = next((c for c in state.get('courses', []) if c.get('id') == course_id), None)
    if not course:
        return jsonify({'success': False, 'message': 'Course not found.'}), 404

    body = request.get_json(silent=True) or {}
    next_dept_id = str(body['departmentId']).strip() if body.get('departmentId') is not None else course.get('departmentId')
    next_prog_id = str(body['programmeId']).strip() if body.get('programmeId') is not None else (course.get('programmeId') or '')

    if not next_dept_id or not next_prog_id:
        return jsonify({'success': False, 'message': 'Course must be linked to both a department and a programme.'}), 400
    if not any(d.get('id') == next_dept_id for d in state.get('departments', [])):
        return jsonify({'success': False, 'message': 'Selected department does not exist.'}), 400
    prog = next((p for p in state.get('programmes', []) if p.get('id') == next_prog_id), None)
    if not prog:
        return jsonify({'success': False, 'message': 'Selected programme does not exist.'}), 400
    if prog.get('departmentId') != next_dept_id:
        return jsonify({'success': False, 'message': 'Selected programme does not belong to the selected department.'}), 400

    actor = g.current_user
    if 'lecturerId' in body:
        req_lecturer_id = body.get('lecturerId') or None
        if actor.get('role') in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'):
            if req_lecturer_id:
                lecturer_user = next(
                    (u for u in state.get('users', []) if u.get('id') == req_lecturer_id and u.get('role') == 'LECTURER' and u.get('isActive', True)),
                    None,
                )
                if not lecturer_user:
                    return jsonify({'success': False, 'message': 'Select an active lecturer account.'}), 400
                course['lecturerId'] = lecturer_user['id']
                course['lecturerName'] = lecturer_user['fullName']
            else:
                course['lecturerId'] = None
                course['lecturerName'] = 'Unassigned (Pending HOD Allocation)'
        elif req_lecturer_id != (course.get('lecturerId') or None):
            return jsonify({'success': False, 'message': 'Only the HOD or Super Admin can assign courses to lecturers.'}), 403

    course['departmentId'] = next_dept_id
    course['programmeId'] = next_prog_id
    if body.get('code') is not None:
        course['code'] = str(body['code']).upper().strip()
    if body.get('title') is not None:
        course['title'] = str(body['title']).strip()
    if body.get('creditUnits') is not None:
        course['creditUnits'] = int(body['creditUnits'])
    if body.get('level') is not None:
        course['level'] = body['level']
    if body.get('semester') is not None:
        course['semester'] = body['semester']
    if isinstance(body.get('isCompulsory'), bool):
        course['isCompulsory'] = body['isCompulsory']

    db.save_state()
    return jsonify({'success': True, 'course': course})


@api_bp.patch('/academics/courses/<course_id>/assign-lecturer')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD')
def assign_course_lecturer(course_id: str):
    body = request.get_json(silent=True) or {}
    lecturer_id = body.get('lecturerId')
    state = db.get_state()
    course = next((c for c in state.get('courses', []) if c.get('id') == course_id), None)
    if not course:
        return jsonify({'success': False, 'message': 'Course not found.'}), 404

    actor = g.current_user
    if actor.get('role') == 'HOD':
        actor_dept = actor.get('departmentId')
        dept_exists = bool(actor_dept and any(d.get('id') == actor_dept for d in state.get('departments', [])))
        if dept_exists and course.get('departmentId') != actor_dept:
            return jsonify({'success': False, 'message': 'You can only assign courses within your department.'}), 403

    lecturer_user = (
        next(
            (u for u in state.get('users', []) if u.get('id') == lecturer_id and u.get('role') == 'LECTURER' and u.get('isActive', True)),
            None,
        )
        if lecturer_id
        else None
    )
    if lecturer_id and not lecturer_user:
        return jsonify({'success': False, 'message': 'Select an active lecturer account.'}), 400

    course['lecturerId'] = lecturer_user['id'] if lecturer_user else None
    course['lecturerName'] = lecturer_user['fullName'] if lecturer_user else 'Unassigned (Pending HOD Allocation)'
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='COURSE_LECTURER_ASSIGNED',
        resource='COURSE',
        details={'courseId': course['id'], 'code': course['code'], 'lecturerName': course['lecturerName']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'course': course})


@api_bp.delete('/academics/courses/<course_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR')
def delete_course(course_id: str):
    courses = db.get_state().get('courses', [])
    idx = next((i for i, c in enumerate(courses) if c.get('id') == course_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Course not found.'}), 404
    courses.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Course deleted.'})


@api_bp.post('/academics/departments')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR')
def create_department():
    body = request.get_json(silent=True) or {}
    code = body.get('code')
    name = body.get('name')
    if not code or not name:
        return jsonify({'success': False, 'message': 'Department code and name are required.'}), 400
    new_dept: Dict[str, Any] = {
        'id': f'dept-{int(time.time() * 1000)}',
        'code': str(code).upper().strip(),
        'name': str(name).strip(),
    }
    if body.get('description') is not None:
        new_dept['description'] = str(body['description']).strip()
    db.get_state().setdefault('departments', []).append(new_dept)
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='DEPARTMENT_CREATED',
        resource='DEPARTMENT',
        details={'code': new_dept['code'], 'name': new_dept['name']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'department': new_dept}), 201


@api_bp.put('/academics/departments/<dept_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR')
def update_department(dept_id: str):
    dept = next((d for d in db.get_state().get('departments', []) if d.get('id') == dept_id), None)
    if not dept:
        return jsonify({'success': False, 'message': 'Department not found.'}), 404
    body = request.get_json(silent=True) or {}
    if body.get('code') is not None:
        dept['code'] = str(body['code']).upper().strip()
    if body.get('name') is not None:
        dept['name'] = str(body['name']).strip()
    if body.get('description') is not None:
        dept['description'] = str(body['description']).strip()
    db.save_state()
    return jsonify({'success': True, 'department': dept})


@api_bp.delete('/academics/departments/<dept_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR')
def delete_department(dept_id: str):
    depts = db.get_state().get('departments', [])
    idx = next((i for i, d in enumerate(depts) if d.get('id') == dept_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Department not found.'}), 404
    depts.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Department deleted.'})


def _is_valid_programme_academic_structure(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    stages = value.get('stages')
    if not isinstance(stages, list) or len(stages) == 0:
        return False
    for st in stages:
        if (
            not isinstance(st, dict)
            or not isinstance(st.get('code'), str)
            or not isinstance(st.get('label'), str)
            or not isinstance(st.get('yearIndex'), int)
            or isinstance(st.get('yearIndex'), bool)
            or not isinstance(st.get('periods'), list)
            or len(st['periods']) == 0
        ):
            return False
        for pr in st['periods']:
            if not isinstance(pr, dict) or not isinstance(pr.get('code'), str) or not isinstance(pr.get('label'), str):
                return False
    return True


@api_bp.post('/academics/programmes')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR')
def create_programme():
    body = request.get_json(silent=True) or {}
    dept_id = body.get('departmentId')
    code = body.get('code')
    name = body.get('name')
    if not dept_id or not code or not name:
        return jsonify({'success': False, 'message': 'Department, code, and name are required.'}), 400

    state = db.get_state()
    if not any(d.get('id') == dept_id for d in state.get('departments', [])):
        return jsonify({'success': False, 'message': 'Selected department does not exist.'}), 400
    academic_structure = body.get('academicStructure')
    if 'academicStructure' in body and academic_structure is not None and not _is_valid_programme_academic_structure(academic_structure):
        return jsonify({'success': False, 'message': 'Invalid academic structure.'}), 400

    semester_val = body.get('semester')
    if semester_val not in ('First Semester', 'Second Semester'):
        semester_val = 'First Semester'

    new_prog: Dict[str, Any] = {
        'id': f'prog-{int(time.time() * 1000)}',
        'departmentId': dept_id,
        'code': str(code).upper().strip(),
        'name': str(name).strip(),
        'qualification': body.get('qualification') or 'ND',
        'semester': semester_val,
        'durationYears': int(body.get('durationYears') or 2),
        'description': str(body.get('description') or '').strip(),
        'requirements': body['requirements'] if isinstance(body.get('requirements'), list) else [],
    }
    if academic_structure is not None:
        new_prog['academicStructure'] = academic_structure

    state.setdefault('programmes', []).append(new_prog)
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='PROGRAMME_CREATED',
        resource='PROGRAMME',
        details={'code': new_prog['code'], 'name': new_prog['name'], 'departmentId': dept_id},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'programme': new_prog}), 201


@api_bp.put('/academics/programmes/<prog_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR')
def update_programme(prog_id: str):
    state = db.get_state()
    prog = next((p for p in state.get('programmes', []) if p.get('id') == prog_id), None)
    if not prog:
        return jsonify({'success': False, 'message': 'Programme not found.'}), 404

    body = request.get_json(silent=True) or {}
    if 'academicStructure' in body and body['academicStructure'] is not None and not _is_valid_programme_academic_structure(body['academicStructure']):
        return jsonify({'success': False, 'message': 'Invalid academic structure.'}), 400

    if body.get('departmentId') is not None:
        if not any(d.get('id') == body['departmentId'] for d in state.get('departments', [])):
            return jsonify({'success': False, 'message': 'Selected department does not exist.'}), 400
        prog['departmentId'] = body['departmentId']
    if body.get('code') is not None:
        prog['code'] = str(body['code']).upper().strip()
    if body.get('name') is not None:
        prog['name'] = str(body['name']).strip()
    if body.get('qualification') is not None:
        prog['qualification'] = body['qualification']
    if body.get('semester') in ('First Semester', 'Second Semester'):
        prog['semester'] = body['semester']
    if body.get('durationYears') is not None:
        prog['durationYears'] = int(body['durationYears'])
    if body.get('description') is not None:
        prog['description'] = str(body['description']).strip()
    if isinstance(body.get('requirements'), list):
        prog['requirements'] = body['requirements']
    if body.get('academicStructure') is not None:
        prog['academicStructure'] = body['academicStructure']

    db.save_state()
    return jsonify({'success': True, 'programme': prog})


@api_bp.delete('/academics/programmes/<prog_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR')
def delete_programme(prog_id: str):
    progs = db.get_state().get('programmes', [])
    idx = next((i for i, p in enumerate(progs) if p.get('id') == prog_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Programme not found.'}), 404
    progs.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Programme deleted.'})


# ==================== ADMISSIONS ====================


def _calculate_admission_fee_total(state: Dict[str, Any], programme_id: str, level: str, session: str) -> Optional[float]:
    applicable = []
    for fee in state.get('feeSchedules', []):
        try:
            amt = float(fee.get('amount'))
        except Exception:
            continue
        if (
            fee.get('session') == session
            and (not fee.get('level') or fee.get('level') == 'All' or fee.get('level') == level)
            and (not fee.get('programmeId') or fee.get('programmeId') == programme_id)
            and amt >= 0
        ):
            applicable.append(fee)

    prog_cats = {
        str(fee.get('category') or '').strip().lower()
        for fee in applicable
        if fee.get('programmeId') == programme_id
    }
    to_charge = [
        fee
        for fee in applicable
        if bool(fee.get('programmeId')) or str(fee.get('category') or '').strip().lower() not in prog_cats
    ]
    if not to_charge:
        return None
    total = sum(float(f['amount']) for f in to_charge)
    return total if total > 0 else None


def _is_fee_management_enabled() -> bool:
    return os.environ.get('FEE_MANAGEMENT_ENABLED') == 'true'


def _migrate_applicant_to_student(
    state: Dict[str, Any],
    app: Dict[str, Any],
    applicant_user: Dict[str, Any],
    create_legacy_invoice: bool = True,
) -> Dict[str, Any]:
    prog = next((p for p in state.get('programmes', []) if p.get('id') == app.get('programmeId')), None)
    dept = next((d for d in state.get('departments', []) if d.get('id') == (prog.get('departmentId') if prog else None)), None)

    existing_student = next((s for s in state.get('students', []) if s.get('userId') == applicant_user['id']), None)
    if existing_student:
        if not existing_student.get('photoUrl') and (app.get('photoUrl') or applicant_user.get('photoUrl')):
            existing_student['photoUrl'] = app.get('photoUrl') or applicant_user.get('photoUrl')
        applicant_user['role'] = 'STUDENT'
        return existing_student

    admission_session = str(app.get('session') or '').strip()
    if not admission_session:
        raise ValueError('The application admission session is missing.')

    qual = prog.get('qualification', 'ND') if prog else 'ND'
    admission_level = f'{qual} I'
    matric = f"EDOCASTI/{qual}/{admission_session[:4]}/{str(len(state.get('students', [])) + 101).zfill(4)}"

    now_ms = int(time.time() * 1000)
    student_record = {
        'id': f'std-{now_ms}',
        'matricNumber': matric,
        'userId': applicant_user['id'],
        'photoUrl': app.get('photoUrl') or applicant_user.get('photoUrl') or '',
        'programmeId': app['programmeId'],
        'departmentId': dept['id'] if dept else 'dept-agric',
        'level': admission_level,
        'sessionAdmitted': admission_session,
        'academicStatus': 'Good Standing',
        'progressionStage': 'ND_I',
        'progressionStatus': 'ACTIVE',
        'extensionYear': 0,
        'gender': app.get('gender'),
        'dob': app.get('dob'),
        'emergencyContact': app.get('phone'),
        'nextOfKin': 'Parent/Guardian',
        'cgpa': 0.0,
        'totalCreditsEarned': 0,
        'acceptanceFeePaid': False,
        'acceptanceFeeAmount': resolve_acceptance_fee_amount(state),
    }
    state.setdefault('students', []).append(student_record)
    applicant_user['role'] = 'STUDENT'
    if not applicant_user.get('photoUrl') and app.get('photoUrl'):
        applicant_user['photoUrl'] = app['photoUrl']

    if create_legacy_invoice:
        legacy_total = _calculate_admission_fee_total(state, app['programmeId'], admission_level, admission_session)
        if legacy_total is None:
            raise ValueError('No applicable legacy fee schedule exists for this admission.')
        inv = {
            'id': f'inv-{now_ms}',
            'invoiceNumber': f"INV/{admission_session[:4]}/{random.randint(10000, 99999)}",
            'studentId': student_record['id'],
            'session': admission_session,
            'title': f"{student_record['level']} Academic Session Consolidated Fees",
            'amount': legacy_total,
            'amountPaid': 0,
            'status': 'UNPAID',
            'dueDate': (datetime.now(timezone.utc) + timedelta(days=30)).strftime('%Y-%m-%d'),
            'createdAt': utc_now_iso(),
        }
        state.setdefault('invoices', []).append(inv)

    return student_record


def _attempt_admission_fee_activation(app: Dict[str, Any], student: Dict[str, Any], actor_user_id: str, ip_address: str) -> bool:
    if not app.get('feeActivationRequiredAt'):
        return True
    try:
        prog = next((p for p in db.get_state().get('programmes', []) if p.get('id') == app.get('programmeId')), None)
        level = student.get('level') or f"{prog.get('qualification', 'ND') if prog else 'ND'} I"
        activate_admission_fee_obligations(
            application_id=app['id'],
            student_id=student['id'],
            programme_id=app['programmeId'],
            session=app['session'],
            level=level,
            activated_by=actor_user_id,
            ip_address=ip_address or 'unknown',
        )
        return True
    except Exception:
        return False


@api_bp.get('/admissions')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER')
def get_admissions():
    status = request.args.get('status')
    prog_id = request.args.get('programmeId')
    session = request.args.get('session')
    apps = db.get_state().get('applications', [])
    if status:
        apps = [a for a in apps if a.get('status') == status]
    if prog_id:
        apps = [a for a in apps if a.get('programmeId') == prog_id]
    if session:
        apps = [a for a in apps if a.get('session') == session]
    return jsonify({'success': True, 'applications': apps})


@api_bp.get('/admissions/my-application')
@authenticate_token
def get_my_application():
    app = next((a for a in db.get_state().get('applications', []) if a.get('userId') == g.current_user['id']), None)
    if not app:
        return jsonify({'success': False, 'message': 'No application record found for this user.'}), 404
    return jsonify({'success': True, 'application': app})


@api_bp.post('/admissions/apply')
@authenticate_token
def apply_for_admission():
    user = g.current_user
    state = db.get_state()
    apps = state.setdefault('applications', [])
    existing = next((a for a in apps if a.get('userId') == user['id']), None)
    body = request.get_json(silent=True) or {}

    if existing and existing.get('status') in ('OFFERED', 'ACCEPTED'):
        return jsonify({
            'success': False,
            'message': 'Your admission application and profile picture are locked because admission has been offered.',
        }), 403

    photo_url = body.get('photoUrl')
    if (
        photo_url is not None
        and _is_profile_photo_locked(state, user)
        and str(photo_url) != str(user.get('photoUrl') or '')
    ):
        return jsonify({
            'success': False,
            'message': 'Profile picture cannot be modified after admission has been offered.',
        }), 403

    resolved_photo = photo_url or (existing.get('photoUrl') if existing else '') or user.get('photoUrl') or ''
    if photo_url and not _is_profile_photo_locked(state, user):
        usr = next((u for u in state.get('users', []) if u.get('id') == user['id']), None)
        if usr:
            usr['photoUrl'] = photo_url

    current_session = state.get('settings', {}).get('currentSession', '2025/2026')
    app_number = (
        existing.get('applicationNumber')
        if existing
        else f"EDOCASTI/{current_session[:4]}/APP-{str(len(apps) + 100).zfill(5)}"
    )
    name_parts = str(user.get('fullName', 'Applicant')).split(' ')
    app_data = {
        'id': existing['id'] if existing else f'app-{int(time.time() * 1000)}',
        'applicationNumber': app_number,
        'userId': user['id'],
        'programmeId': body.get('programmeId') or (existing.get('programmeId') if existing else None) or 'prog-nd-agric',
        'session': current_session,
        'firstName': body.get('firstName') or name_parts[0],
        'lastName': body.get('lastName') or (name_parts[1] if len(name_parts) > 1 else ''),
        'otherNames': body.get('otherNames') or '',
        'gender': body.get('gender') or 'Male',
        'dob': body.get('dob') or '2005-01-01',
        'phone': body.get('phone') or user.get('phone') or '',
        'email': user['email'],
        'photoUrl': resolved_photo,
        'stateOfOrigin': body.get('stateOfOrigin') or 'Edo State',
        'lga': body.get('lga') or 'Oredo',
        'residentialAddress': body.get('residentialAddress') or 'Benin City, Edo State',
        'oLevelResults': body.get('oLevelResults') or [
            {'subject': 'English Language', 'grade': 'C4', 'examNumber': '5002991', 'examType': 'WAEC'},
            {'subject': 'Mathematics', 'grade': 'B3', 'examNumber': '5002991', 'examType': 'WAEC'},
            {'subject': 'Agricultural Science / Biology', 'grade': 'A1', 'examNumber': '5002991', 'examType': 'WAEC'},
            {'subject': 'Chemistry', 'grade': 'B3', 'examNumber': '5002991', 'examType': 'WAEC'},
            {'subject': 'Physics / Economics', 'grade': 'C5', 'examNumber': '5002991', 'examType': 'WAEC'},
        ],
        'status': 'SUBMITTED',
        'submittedAt': utc_now_iso(),
        'screeningNotes': 'Application submitted and awaiting credential screening.',
    }

    if existing:
        idx = next(i for i, a in enumerate(apps) if a.get('id') == existing['id'])
        apps[idx] = app_data
    else:
        apps.append(app_data)

    db.save_state()
    db.log_audit(
        user_id=user['id'],
        user_email=user['email'],
        action='ADMISSION_APPLICATION_SUBMITTED',
        resource='APPLICATION',
        details={'applicationNumber': app_number, 'programmeId': app_data['programmeId']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'application': app_data})


@api_bp.put('/admissions/<app_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'ADMISSIONS_OFFICER')
def update_admission(app_id: str):
    app = next((a for a in db.get_state().get('applications', []) if a.get('id') == app_id), None)
    if not app:
        return jsonify({'success': False, 'message': 'Application not found.'}), 404
    body = request.get_json(silent=True) or {}
    saved_id = app['id']
    app.update(body)
    app['id'] = saved_id
    db.save_state()
    return jsonify({'success': True, 'application': app})


@api_bp.delete('/admissions/<app_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_admission(app_id: str):
    apps = db.get_state().get('applications', [])
    idx = next((i for i, a in enumerate(apps) if a.get('id') == app_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Application not found.'}), 404
    apps.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Application deleted.'})


@api_bp.patch('/admissions/<app_id>/decision')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER')
def decide_admission(app_id: str):
    body = request.get_json(silent=True) or {}
    status = body.get('status')
    screening_notes = body.get('screeningNotes')
    app = next((a for a in db.get_state().get('applications', []) if a.get('id') == app_id), None)
    if not app:
        return jsonify({'success': False, 'message': 'Application not found.'}), 404

    actor = g.current_user
    app['status'] = status
    if screening_notes:
        app['screeningNotes'] = screening_notes
    app['reviewedBy'] = f"{actor['fullName']} ({actor['role']})"
    app['decisionAt'] = utc_now_iso()
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='ADMISSION_DECISION_RECORDED',
        resource='APPLICATION',
        details={'applicationId': app_id, 'status': status, 'decisionBy': app['reviewedBy']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'application': app})


@api_bp.post('/admissions/<app_id>/accept-offer')
@authenticate_token
def accept_admission_offer(app_id: str):
    user = g.current_user
    state = db.get_state()
    app = next((a for a in state.get('applications', []) if a.get('id') == app_id and a.get('userId') == user['id']), None)
    if not app:
        return jsonify({'success': False, 'message': 'Application not found or unauthorized.'}), 404
    if app.get('status') != 'OFFERED':
        return jsonify({'success': False, 'message': 'Only offered applications can be accepted.'}), 400
    if not str(app.get('session') or '').strip():
        return jsonify({'success': False, 'message': 'The application admission session is missing. Contact the admissions office.'}), 400

    fee_enabled = _is_fee_management_enabled()
    programme = next((p for p in state.get('programmes', []) if p.get('id') == app.get('programmeId')), None)
    admission_level = f"{programme.get('qualification', 'ND') if programme else 'ND'} I"
    existing_student = any(s.get('userId') == user['id'] for s in state.get('students', []))

    if not fee_enabled:
        total = _calculate_admission_fee_total(state, app['programmeId'], admission_level, app['session'])
        if total is None:
            prog_code = programme.get('code', 'this programme') if programme else 'this programme'
            return jsonify({
                'success': False,
                'message': f"No applicable legacy fee schedule is configured for {prog_code} ({admission_level}) for {app['session']}.",
            }), 400

    applicant_user = next((u for u in state.get('users', []) if u.get('id') == user['id']), user)
    try:
        app['status'] = 'ACCEPTED'
        student_record = _migrate_applicant_to_student(state, app, applicant_user, not fee_enabled)
        if fee_enabled and not existing_student:
            app['feeActivationRequiredAt'] = utc_now_iso()
        db.save_state()
        new_token = generate_token(applicant_user, impersonated_by=getattr(g, 'impersonated_by', None))

        audit_logged = True
        ip = client_ip()
        try:
            db.log_audit(
                user_id=applicant_user['id'],
                user_email=applicant_user['email'],
                action='ADMISSION_OFFER_ACCEPTED',
                resource='APPLICATION',
                details={
                    'matricNumber': student_record['matricNumber'],
                    'studentId': student_record['id'],
                    'feeActivationRequired': bool(app.get('feeActivationRequiredAt')),
                },
                ip_address=ip,
            )
        except Exception:
            audit_logged = False

        activation_ok = _attempt_admission_fee_activation(app, student_record, applicant_user['id'], ip)
        activation_pending = bool(app.get('feeActivationRequiredAt')) and not activation_ok
        msg = (
            'Admission accepted. Fee activation is pending and can be retried by an authorised administrator.'
            if activation_pending
            else (
                'Admission accepted, but its audit entry could not be saved. Please notify an administrator.'
                if not audit_logged
                else 'Admission offer accepted successfully! Account migrated to Student.'
            )
        )
        return jsonify({
            'success': True,
            'feeActivationPending': activation_pending,
            'message': msg,
            'auditWarning': not audit_logged,
            'student': student_record,
            'token': new_token,
            'user': _serialize_auth_user(state, applicant_user),
        }), (202 if activation_pending else 200)
    except Exception:
        return jsonify({
            'success': False,
            'message': 'Admission processing could not be completed. Please contact the admissions office.',
        }), 500


@api_bp.post('/admissions/<app_id>/migrate-student')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER')
def migrate_admission_student(app_id: str):
    state = db.get_state()
    app = next((a for a in state.get('applications', []) if a.get('id') == app_id), None)
    if not app:
        return jsonify({'success': False, 'message': 'Application not found.'}), 404

    applicant_user = next((u for u in state.get('users', []) if u.get('id') == app.get('userId')), None)
    if not applicant_user:
        return jsonify({'success': False, 'message': 'Linked applicant user account not found.'}), 404
    if app.get('status') not in ('OFFERED', 'ACCEPTED'):
        return jsonify({'success': False, 'message': 'Only offered or already accepted applications can be migrated.'}), 409
    if not str(app.get('session') or '').strip():
        return jsonify({'success': False, 'message': 'The application admission session is missing.'}), 400

    fee_enabled = _is_fee_management_enabled()
    programme = next((p for p in state.get('programmes', []) if p.get('id') == app.get('programmeId')), None)
    admission_level = f"{programme.get('qualification', 'ND') if programme else 'ND'} I"
    existing_student = any(s.get('userId') == applicant_user['id'] for s in state.get('students', []))

    if not fee_enabled:
        total = _calculate_admission_fee_total(state, app['programmeId'], admission_level, app['session'])
        if total is None:
            prog_code = programme.get('code', 'this programme') if programme else 'this programme'
            return jsonify({
                'success': False,
                'message': f"No applicable legacy fee schedule is configured for {prog_code} ({admission_level}) for {app['session']}.",
            }), 400

    actor = g.current_user
    ip = client_ip()
    try:
        app['status'] = 'ACCEPTED'
        student_record = _migrate_applicant_to_student(state, app, applicant_user, not fee_enabled)
        if fee_enabled and not existing_student:
            app['feeActivationRequiredAt'] = utc_now_iso()
        db.save_state()

        audit_logged = True
        try:
            db.log_audit(
                user_id=actor['id'],
                user_email=actor['email'],
                action='APPLICANT_MIGRATED_TO_STUDENT',
                resource='STUDENT',
                details={
                    'studentId': student_record['id'],
                    'matricNumber': student_record['matricNumber'],
                    'feeActivationRequired': bool(app.get('feeActivationRequiredAt')),
                },
                ip_address=ip,
            )
        except Exception:
            audit_logged = False

        activation_ok = _attempt_admission_fee_activation(app, student_record, actor['id'], ip)
        activation_pending = bool(app.get('feeActivationRequiredAt')) and not activation_ok
        msg = (
            'Student migration completed. Fee activation is pending and can be retried by an authorised administrator.'
            if activation_pending
            else (
                'Student migration completed, but its audit entry could not be saved. Please notify an administrator.'
                if not audit_logged
                else 'Applicant migrated successfully.'
            )
        )
        return jsonify({
            'success': True,
            'feeActivationPending': activation_pending,
            'message': msg,
            'auditWarning': not audit_logged,
            'student': student_record,
            'application': app,
        }), (202 if activation_pending else 200)
    except Exception:
        return jsonify({
            'success': False,
            'message': 'Student migration could not be completed. Please try again or contact support.',
        }), 500


@api_bp.get('/admissions/fee-activation-retries')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER')
def get_admission_fee_activation_retries():
    if not _is_fee_management_enabled():
        return jsonify({'success': False, 'message': 'The new fee management system is not enabled.'}), 503
    try:
        raw_limit = request.args.get('limit', '50')
        limit = int(raw_limit) if str(raw_limit).isdigit() else 50
        items = list_retryable_admission_fee_activations(limit)
        return jsonify({'success': True, 'items': items})
    except Exception:
        return jsonify({'success': False, 'message': 'Admission fee activation records could not be loaded.'}), 500


@api_bp.post('/admissions/<app_id>/retry-fee-activation')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'ADMISSIONS_OFFICER')
def retry_admission_fee_activation(app_id: str):
    if not _is_fee_management_enabled():
        return jsonify({'success': False, 'message': 'The new fee management system is not enabled.'}), 503
    state = db.get_state()
    app = next((a for a in state.get('applications', []) if a.get('id') == app_id), None)
    if not app:
        return jsonify({'success': False, 'message': 'Application not found.'}), 404
    if app.get('status') != 'ACCEPTED' or not app.get('feeActivationRequiredAt'):
        return jsonify({'success': False, 'message': 'This application is not marked for new fee activation.'}), 409

    student = next((s for s in state.get('students', []) if s.get('userId') == app.get('userId')), None)
    if not student or student.get('programmeId') != app.get('programmeId'):
        return jsonify({'success': False, 'message': 'The accepted application does not have a matching student record.'}), 409

    succeeded = _attempt_admission_fee_activation(app, student, g.current_user['id'], client_ip())
    if not succeeded:
        return jsonify({'success': False, 'message': 'Fee activation is still pending. Check the fee database and retry later.'}), 503
    return jsonify({
        'success': True,
        'feeActivationPending': False,
        'message': 'Admission fee obligations activated successfully.',
        'applicationId': app['id'],
        'studentId': student['id'],
    })


# ==================== STUDENTS ====================


@api_bp.get('/students')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'BURSAR', 'LECTURER')
def get_students():
    dept_id = request.args.get('departmentId')
    prog_id = request.args.get('programmeId')
    level = request.args.get('level')
    search = request.args.get('search')

    state = db.get_state()
    students = []
    for std in state.get('students', []):
        usr = next((u for u in state.get('users', []) if u.get('id') == std.get('userId')), None)
        app = next((a for a in state.get('applications', []) if a.get('userId') == std.get('userId')), None)
        prog = next((p for p in state.get('programmes', []) if p.get('id') == std.get('programmeId')), None)
        dept = next((d for d in state.get('departments', []) if d.get('id') == std.get('departmentId')), None)
        students.append({
            **std,
            'fullName': usr.get('fullName', 'Unknown Student') if usr else 'Unknown Student',
            'email': usr.get('email', '') if usr else '',
            'phone': usr.get('phone', '') if usr else '',
            'photoUrl': std.get('photoUrl') or (usr.get('photoUrl') if usr else '') or (app.get('photoUrl') if app else '') or '',
            'programmeName': prog.get('name', '') if prog else '',
            'departmentName': dept.get('name', '') if dept else '',
            'acceptanceFeePaid': has_student_paid_acceptance_fee(state, std),
            'acceptanceFeeAmount': std.get('acceptanceFeeAmount') or resolve_acceptance_fee_amount(state, std),
        })

    if dept_id:
        students = [s for s in students if s.get('departmentId') == dept_id]
    if prog_id:
        students = [s for s in students if s.get('programmeId') == prog_id]
    if level:
        students = [s for s in students if s.get('level') == level]
    if search:
        q = str(search).lower()
        students = [
            s
            for s in students
            if q in s['fullName'].lower() or q in str(s.get('matricNumber', '')).lower()
        ]

    role = g.current_user.get('role')
    if role == 'LECTURER':
        assigned_course_ids = {c['id'] for c in state.get('courses', []) if c.get('lecturerId') == g.current_user['id']}
        enrolled_student_ids = {
            r['studentId']
            for r in state.get('registrations', [])
            if r.get('status') == 'APPROVED_BY_HOD' and any(cid in assigned_course_ids for cid in r.get('courseIds', []))
        }
        students = [s for s in students if s['id'] in enrolled_student_ids]

    if role == 'EXAM_OFFICER':
        actor_dept = g.current_user.get('departmentId')
        students = [s for s in students if s.get('departmentId') == actor_dept] if actor_dept else []

    if role in ('HOD', 'EXAM_OFFICER', 'LECTURER', 'BURSAR'):
        students = [
            {
                **s,
                'email': '',
                'phone': '',
                'photoUrl': '',
                'gender': '',
                'dob': '',
                'emergencyContact': '',
                'nextOfKin': '',
            }
            for s in students
        ]

    return jsonify({'success': True, 'students': students})


@api_bp.post('/students')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def create_student():
    body = request.get_json(silent=True) or {}
    full_name = body.get('fullName')
    email = body.get('email')
    programme_id = body.get('programmeId')
    if not full_name or not email or not programme_id:
        return jsonify({'success': False, 'message': 'Full name, email, and programme are required.'}), 400

    state = db.get_state()
    clean_email = str(email).lower().strip()
    user = next((u for u in state.get('users', []) if str(u.get('email', '')).lower() == clean_email), None)
    now_ms = int(time.time() * 1000)
    if not user:
        user = {
            'id': f'usr-std-{now_ms}',
            'email': clean_email,
            'passwordHash': hash_password(str(body.get('password') or 'Password123!')),
            'fullName': str(full_name).strip(),
            'role': 'STUDENT',
            'phone': body.get('phone') or '',
            'photoUrl': body.get('photoUrl') or '',
            'isActive': True,
            'isLocked': False,
            'failedLoginAttempts': 0,
            'createdAt': utc_now_iso(),
        }
        state.setdefault('users', []).append(user)
    else:
        user['role'] = 'STUDENT'
        if body.get('photoUrl'):
            user['photoUrl'] = body['photoUrl']

    prog = next((p for p in state.get('programmes', []) if p.get('id') == programme_id), None)
    dept = next((d for d in state.get('departments', []) if d.get('id') == (prog.get('departmentId') if prog else None)), None)
    qual = prog.get('qualification', 'ND') if prog else 'ND'
    current_session = state.get('settings', {}).get('currentSession', '2025/2026')
    matric = f"EDOCASTI/{qual}/{current_session[:4]}/{str(len(state.get('students', [])) + 101).zfill(4)}"

    student = {
        'id': f'std-{now_ms}',
        'matricNumber': matric,
        'userId': user['id'],
        'photoUrl': body.get('photoUrl') or user.get('photoUrl') or '',
        'programmeId': programme_id,
        'departmentId': dept['id'] if dept else 'dept-agric',
        'level': body.get('level') or f'{qual} I',
        'sessionAdmitted': current_session,
        'academicStatus': 'Good Standing',
        'progressionStage': 'ND_I',
        'progressionStatus': 'ACTIVE',
        'extensionYear': 0,
        'gender': body.get('gender') or 'Male',
        'dob': body.get('dob') or '2004-01-01',
        'emergencyContact': body.get('phone') or '',
        'nextOfKin': 'Parent/Guardian',
        'cgpa': 0,
        'totalCreditsEarned': 0,
    }
    state.setdefault('students', []).append(student)
    db.save_state()
    return jsonify({'success': True, 'student': student}), 201


@api_bp.put('/students/<student_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def update_student(student_id: str):
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == student_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student not found.'}), 404

    body = request.get_json(silent=True) or {}
    if body.get('matricNumber') is not None:
        student['matricNumber'] = str(body['matricNumber']).strip()
    if body.get('level') is not None:
        student['level'] = body['level']
    if body.get('academicStatus') is not None:
        student['academicStatus'] = body['academicStatus']
    if body.get('cgpa') is not None:
        student['cgpa'] = float(body['cgpa'])
    if body.get('totalCreditsEarned') is not None:
        student['totalCreditsEarned'] = float(body['totalCreditsEarned'])
    if body.get('emergencyContact') is not None:
        student['emergencyContact'] = body['emergencyContact']
    if body.get('nextOfKin') is not None:
        student['nextOfKin'] = body['nextOfKin']
    if body.get('photoUrl') is not None:
        student['photoUrl'] = body['photoUrl']
    if body.get('programmeId') is not None:
        student['programmeId'] = body['programmeId']
    if body.get('departmentId') is not None:
        student['departmentId'] = body['departmentId']

    usr = next((u for u in state.get('users', []) if u.get('id') == student.get('userId')), None)
    if usr:
        if body.get('fullName') is not None:
            usr['fullName'] = str(body['fullName']).strip()
        if body.get('phone') is not None:
            usr['phone'] = body['phone']
        if body.get('photoUrl') is not None:
            usr['photoUrl'] = body['photoUrl']

    db.save_state()
    return jsonify({'success': True, 'student': student})


@api_bp.delete('/students/<student_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_student(student_id: str):
    students = db.get_state().get('students', [])
    idx = next((i for i, s in enumerate(students) if s.get('id') == student_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Student not found.'}), 404
    students.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Student record deleted.'})


@api_bp.get('/students/me')
@authenticate_token
def get_my_student_profile():
    user = g.current_user
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('userId') == user['id']), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student profile not found.'}), 404

    prog = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    dept = next((d for d in state.get('departments', []) if d.get('id') == student.get('departmentId')), None)
    app = next((a for a in state.get('applications', []) if a.get('userId') == user['id']), None)

    acceptance_paid = has_student_paid_acceptance_fee(state, student)
    acceptance_amount = student.get('acceptanceFeeAmount') or resolve_acceptance_fee_amount(state, student)

    return jsonify({
        'success': True,
        'student': {
            **student,
            'fullName': user['fullName'],
            'email': user['email'],
            'phone': user.get('phone'),
            'photoUrl': student.get('photoUrl') or user.get('photoUrl') or (app.get('photoUrl') if app else '') or '',
            'programmeName': prog.get('name') if prog else None,
            'departmentName': dept.get('name') if dept else None,
            'acceptanceFeePaid': acceptance_paid,
            'acceptanceFeeAmount': acceptance_amount,
        },
    })


@api_bp.get('/students/me/id-card')
@authenticate_token
def get_my_id_card():
    user = g.current_user
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('userId') == user['id']), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student profile not found.'}), 404

    acceptance_paid = has_student_paid_acceptance_fee(state, student)
    acceptance_amount = student.get('acceptanceFeeAmount') or resolve_acceptance_fee_amount(state, student)
    if not acceptance_paid:
        return jsonify({
            'success': False,
            'code': 'ACCEPTANCE_FEE_REQUIRED',
            'acceptanceFeeAmount': acceptance_amount,
            'message': 'Please complete your Admission Acceptance Fee payment before accessing your Student ID Card.',
        }), 403

    prog = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    dept = next((d for d in state.get('departments', []) if d.get('id') == student.get('departmentId')), None)
    app = next((a for a in state.get('applications', []) if a.get('userId') == user['id']), None)

    return jsonify({
        'success': True,
        'student': {
            **student,
            'fullName': user['fullName'],
            'email': user['email'],
            'phone': user.get('phone'),
            'photoUrl': student.get('photoUrl') or user.get('photoUrl') or (app.get('photoUrl') if app else '') or '',
            'programmeName': prog.get('name') if prog else None,
            'departmentName': dept.get('name') if dept else None,
            'acceptanceFeePaid': True,
            'acceptanceFeeAmount': acceptance_amount,
        },
    })
